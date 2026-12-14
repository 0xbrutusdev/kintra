/**
 * Realtime gateway contract (spec 05 §7). WebSocket endpoint: `/ws`.
 *
 * Client -> server:  { op: 'subscribe' | 'unsubscribe', channels: string[], cursor?: number }
 *                    { op: 'ping' }
 * Server -> client:  WsEvent | { op: 'pong', slot } | { op: 'subscribed', channels, cursor }
 *
 * Channels: `markets:{poolAddress}` · `coins:{mint}` · `humans:{humanId}` ·
 *           `ecosystems:{humanId}` · `trades` · `attention` · `launches` · `status`
 *
 * Every event carries a monotonically increasing `cursor`; a client that reconnects sends its
 * last cursor and the server replays what it missed (bounded buffer) before going live.
 */
import { z } from 'zod';
import { zCoinSummary, zLeaderboardRow, zMarketSnapshot, zTrade, zActivityItem } from './dto';
import { SCHEMA_VERSION } from './constants';

export const WS_PATH = '/ws';

export const channels = {
  market: (pool: string) => `markets:${pool}`,
  coin: (mint: string) => `coins:${mint}`,
  human: (humanId: string) => `humans:${humanId}`,
  ecosystem: (humanId: string) => `ecosystems:${humanId}`,
  trades: 'trades',
  attention: 'attention',
  launches: 'launches',
  status: 'status',
} as const;

const envelope = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({
    eventId: z.string(),
    type: z.literal(type),
    channel: z.string(),
    /** ISO event time */
    time: z.string(),
    slot: z.number().int().nullable(),
    signature: z.string().nullable(),
    schemaVersion: z.literal(SCHEMA_VERSION),
    cursor: z.number().int(),
    payload,
  });

export const zWsEvent = z.discriminatedUnion('type', [
  envelope('trade', zTrade),
  envelope('market', zMarketSnapshot),
  envelope('launch', zCoinSummary),
  envelope('graduation', z.object({ mint: z.string(), pool: z.string(), symbol: z.string() })),
  envelope('relationship', z.object({ mint: z.string(), humanSlug: z.string(), status: z.string(), previous: z.string().nullable() })),
  envelope('identity', z.object({ humanSlug: z.string(), identityStatus: z.string() })),
  envelope('activity', zActivityItem),
  envelope('attention', z.object({ modelVersion: z.string(), rows: z.array(zLeaderboardRow) })),
  envelope('status', z.object({ slot: z.number().int(), indexerLag: z.number().int(), stale: z.boolean() })),
]);
export type WsEvent = z.infer<typeof zWsEvent>;
export type WsEventType = WsEvent['type'];
export type WsEventOf<T extends WsEventType> = Extract<WsEvent, { type: T }>;

export const zWsClientMessage = z.discriminatedUnion('op', [
  z.object({ op: z.literal('subscribe'), channels: z.array(z.string()).max(50), cursor: z.number().int().optional() }),
  z.object({ op: z.literal('unsubscribe'), channels: z.array(z.string()).max(50) }),
  z.object({ op: z.literal('ping') }),
]);
export type WsClientMessage = z.infer<typeof zWsClientMessage>;
