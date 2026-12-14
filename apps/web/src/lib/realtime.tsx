/**
 * Realtime gateway client (shared/ws.ts protocol): one shared socket, ref-counted channel
 * subscriptions, auto-reconnect with cursor replay, and an explicit connection state so the
 * UI can say "delayed" instead of pretending cached data is live (spec 08 §6).
 *
 *   useChannel(channels.coin(mint), (e) => { if (e.type === 'trade') ... });
 *   const { state } = useRealtime();   // 'live' | 'connecting' | 'offline'
 */
'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { zWsEvent, type WsEvent } from '@kintra/shared';

type Handler = (e: WsEvent) => void;
export type RealtimeState = 'live' | 'connecting' | 'offline';

class RealtimeClient {
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<Handler>>();
  private cursor: number | undefined;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  state: RealtimeState = 'connecting';
  slot: number | null = null;
  private listeners = new Set<() => void>();

  constructor(private url: string) {}

  onState(cb: () => void) { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }
  private setState(s: RealtimeState) { if (this.state !== s) { this.state = s; this.listeners.forEach((l) => l()); } }

  connect() {
    if (this.closed || this.ws) return;
    this.setState('connecting');
    let ws: WebSocket;
    try { ws = new WebSocket(this.url); } catch { this.scheduleReconnect(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.setState('live');
      const chans = [...this.handlers.keys()];
      if (chans.length) this.send({ op: 'subscribe', channels: chans, cursor: this.cursor });
      this.heartbeat = setInterval(() => this.send({ op: 'ping' }), 15_000);
    };
    ws.onmessage = (m) => {
      let raw: any;
      try { raw = JSON.parse(String(m.data)); } catch { return; }
      if (raw?.op === 'pong') { if (typeof raw.slot === 'number') this.slot = raw.slot; return; }
      if (raw?.op) return;
      const parsed = zWsEvent.safeParse(raw);
      if (!parsed.success) return; // never act on malformed events
      const e = parsed.data;
      if (this.cursor === undefined || e.cursor > this.cursor) this.cursor = e.cursor;
      if (e.slot !== null) this.slot = e.slot;
      this.handlers.get(e.channel)?.forEach((h) => h(e));
    };
    ws.onclose = () => { this.cleanupSocket(); this.scheduleReconnect(); };
    ws.onerror = () => { ws.close(); };
  }

  private cleanupSocket() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.ws = null;
  }
  private scheduleReconnect() {
    if (this.closed) return;
    this.setState('offline');
    const delay = Math.min(15_000, 500 * 2 ** this.retry++) + Math.random() * 300;
    this.timer = setTimeout(() => this.connect(), delay);
  }
  private send(msg: unknown) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg)); }

  subscribe(channel: string, h: Handler): () => void {
    let set = this.handlers.get(channel);
    if (!set) { set = new Set(); this.handlers.set(channel, set); this.send({ op: 'subscribe', channels: [channel] }); }
    set.add(h);
    return () => {
      const s = this.handlers.get(channel);
      if (!s) return;
      s.delete(h);
      if (s.size === 0) { this.handlers.delete(channel); this.send({ op: 'unsubscribe', channels: [channel] }); }
    };
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
    this.cleanupSocket();
  }
}

const Ctx = createContext<RealtimeClient | null>(null);

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<RealtimeClient | null>(null);
  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_WS_URL ?? `ws://${window.location.hostname}:4000/ws`;
    const c = new RealtimeClient(url);
    c.connect();
    setClient(c);
    return () => c.close();
  }, []);
  return <Ctx.Provider value={client}>{children}</Ctx.Provider>;
}

export function useRealtime(): { state: RealtimeState; slot: number | null } {
  const client = useContext(Ctx);
  const [, force] = useState(0);
  useEffect(() => client?.onState(() => force((n) => n + 1)), [client]);
  return { state: client?.state ?? 'connecting', slot: client?.slot ?? null };
}

/** Subscribe to one channel (or several) for the lifetime of the component. Handler may change freely. */
export function useChannel(channel: string | string[] | null | undefined, handler: Handler) {
  const client = useContext(Ctx);
  const ref = useRef(handler);
  ref.current = handler;
  const key = Array.isArray(channel) ? channel.join('|') : channel ?? '';
  useEffect(() => {
    if (!client || !key) return;
    const offs = key.split('|').map((c) => client.subscribe(c, (e) => ref.current(e)));
    return () => offs.forEach((off) => off());
  }, [client, key]);
}
