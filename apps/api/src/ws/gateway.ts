/**
 * Realtime gateway (packages/shared/src/ws.ts). Per-channel fan-out, a monotonically
 * increasing cursor, a bounded replay buffer for reconnects, connection limits, heartbeat,
 * and validation of every client message.
 */
import type { WebSocket } from 'ws';
import { SCHEMA_VERSION, randomId, zWsClientMessage, type WsEvent, type WsEventOf, type WsEventType } from '@kintra/shared';
import type { AppContext } from '../context';
import { iso } from '../util';

export const WS_LIMITS = {
  maxClients: 500,
  maxClientsPerIp: 30,
  maxChannelsPerClient: 100,
  maxMessageBytes: 8 * 1024,
  maxMessagesPerWindow: 60,
  windowMs: 10_000,
  replayBuffer: 2_000,
  heartbeatMs: 30_000,
  maxBufferedBytes: 1_000_000,
};

const CHANNEL_RE = /^(trades|attention|launches|status|(markets|coins|humans|ecosystems):[A-Za-z0-9-]{2,64})$/;

interface Client {
  ws: WebSocket;
  ip: string;
  channels: Set<string>;
  alive: boolean;
  msgCount: number;
  windowStart: number;
}

export class Gateway {
  private clients = new Set<Client>();
  private perIp = new Map<string, number>();
  private buffer: WsEvent[] = [];
  private cursor = 0;
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(private ctx: AppContext) {}

  get clientCount(): number { return this.clients.size; }
  get currentCursor(): number { return this.cursor; }

  start(): void {
    this.heartbeat = setInterval(() => {
      for (const c of this.clients) {
        if (!c.alive) { c.ws.terminate(); continue; }
        c.alive = false;
        try { c.ws.ping(); } catch { /* closed */ }
      }
    }, WS_LIMITS.heartbeatMs);
    this.heartbeat.unref?.();
  }

  stop(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const c of this.clients) c.ws.close(1001, 'server shutting down');
    this.clients.clear();
  }

  /** Publish one event on one channel. Returns the cursor assigned to it. */
  publish<T extends WsEventType>(type: T, channel: string, payload: WsEventOf<T>['payload'], src: { slot?: number | null; signature?: string | null; time?: Date | number } = {}): number {
    const event = {
      eventId: randomId('evt_'), type, channel, time: iso(src.time ?? this.ctx.clock()), slot: src.slot ?? null, signature: src.signature ?? null,
      schemaVersion: SCHEMA_VERSION, cursor: ++this.cursor, payload,
    } as unknown as WsEvent;
    this.buffer.push(event);
    if (this.buffer.length > WS_LIMITS.replayBuffer) this.buffer.splice(0, this.buffer.length - WS_LIMITS.replayBuffer);
    this.ctx.metrics.eventsPublished++;
    let json: string | null = null;
    for (const c of this.clients) {
      if (!c.channels.has(channel)) continue;
      json ??= JSON.stringify(event);
      this.send(c, json);
    }
    return event.cursor;
  }

  private send(c: Client, json: string): void {
    if (c.ws.readyState !== 1) return;
    if (c.ws.bufferedAmount > WS_LIMITS.maxBufferedBytes) { c.ws.close(1013, 'slow consumer'); return; }
    c.ws.send(json);
  }

  /** Attach a new socket. Returns false when a connection limit rejected it. */
  accept(ws: WebSocket, ip: string): boolean {
    if (this.clients.size >= WS_LIMITS.maxClients || (this.perIp.get(ip) ?? 0) >= WS_LIMITS.maxClientsPerIp) {
      ws.close(1013, 'connection limit reached');
      return false;
    }
    const c: Client = { ws, ip, channels: new Set(), alive: true, msgCount: 0, windowStart: Date.now() };
    this.clients.add(c);
    this.perIp.set(ip, (this.perIp.get(ip) ?? 0) + 1);
    ws.on('pong', () => { c.alive = true; });
    ws.on('close', () => {
      if (!this.clients.delete(c)) return;
      const n = (this.perIp.get(ip) ?? 1) - 1;
      if (n <= 0) this.perIp.delete(ip); else this.perIp.set(ip, n);
    });
    ws.on('error', () => ws.terminate());
    ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => this.onMessage(c, raw, isBinary));
    return true;
  }

  private onMessage(c: Client, raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean): void {
    c.alive = true;
    const now = Date.now();
    if (now - c.windowStart > WS_LIMITS.windowMs) { c.windowStart = now; c.msgCount = 0; }
    if (++c.msgCount > WS_LIMITS.maxMessagesPerWindow) { c.ws.close(1008, 'rate limit'); return; }
    const buf = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as ArrayBuffer);
    const fail = (message: string) => this.send(c, JSON.stringify({ op: 'error', code: 'VALIDATION_FAILED', message }));
    if (isBinary || buf.length > WS_LIMITS.maxMessageBytes) return fail('message must be JSON text under 8 KiB');
    let parsed;
    try { parsed = zWsClientMessage.safeParse(JSON.parse(buf.toString('utf8'))); } catch { return fail('invalid JSON'); }
    if (!parsed.success) return fail('invalid message');
    const m = parsed.data;
    if (m.op === 'ping') {
      this.send(c, JSON.stringify({ op: 'pong', slot: this.ctx.indexer.lastSlot ?? 0 }));
    } else if (m.op === 'unsubscribe') {
      for (const ch of m.channels) c.channels.delete(ch);
      this.send(c, JSON.stringify({ op: 'unsubscribed', channels: m.channels }));
    } else {
      const valid = m.channels.filter((ch) => CHANNEL_RE.test(ch));
      if (valid.length !== m.channels.length) fail('one or more channels are not valid');
      if (c.channels.size + valid.length > WS_LIMITS.maxChannelsPerClient) return fail('too many channels');
      // replay what the client missed on these channels (bounded), then go live
      if (m.cursor !== undefined && m.cursor < this.cursor) {
        for (const e of this.buffer) if (e.cursor > m.cursor && valid.includes(e.channel) && !c.channels.has(e.channel)) this.send(c, JSON.stringify(e));
      }
      for (const ch of valid) c.channels.add(ch);
      this.send(c, JSON.stringify({ op: 'subscribed', channels: valid, cursor: this.cursor }));
    }
  }
}
