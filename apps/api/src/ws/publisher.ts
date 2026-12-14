/** Turns indexer batches into realtime events (per-channel fan-out). */
import { channels, type ActivityItem } from '@kintra/shared';
import type { AppContext } from '../context';
import { tradeRowToDto, type BatchResult } from '../indexer/indexer';
import { iso } from '../util';

const MAX_LIVE_BATCH = 100;

export function attachPublisher(ctx: AppContext): () => void {
  return ctx.indexer.onBatch(async (r: BatchResult) => {
    ctx.world.invalidate();
    if (ctx.seeding || r.toSeq - r.fromSeq > MAX_LIVE_BATCH) return; // historical catch-up is not "live"
    const g = ctx.gateway;
    const world = await ctx.world.get();

    for (const t of r.trades) {
      const dto = tradeRowToDto(t.row, t.legs, ctx.indexer.symbolOf(t.row.mint));
      const src = { slot: dto.slot, signature: dto.signature, time: t.row.blockTime };
      g.publish('trade', channels.trades, dto, src);
      // coins:{mint} carries trades for community coins AND human tokens, including the human-token leg of a routed coin trade
      const mints = new Set([dto.mint]);
      for (const l of t.legs) { const b = ctx.indexer.pool(l.pool)?.baseMint; if (b) mints.add(b); }
      for (const m of mints) g.publish('trade', channels.coin(m), dto, src);
      if (t.row.humanKey) g.publish('trade', channels.ecosystem(t.row.humanKey), dto, src);
    }

    // market snapshots: touched pools, plus every coin quoted in a touched human token
    // (its effective SOL price moved even though its own pool did not trade)
    const pools = new Set(r.pools);
    for (const a of r.pools) {
      const p = ctx.indexer.pool(a);
      if (p?.kind === 'HUMAN') for (const c of world.coinsByHuman.get(p.humanKey) ?? []) pools.add(c.market.poolAddress);
    }
    for (const a of pools) {
      const snap = world.marketsByPool.get(a);
      if (!snap) continue;
      const src = { slot: snap.updatedSlot };
      g.publish('market', channels.market(a), snap, src);
      g.publish('market', channels.coin(snap.baseMint), snap, src);
    }

    for (const mint of r.launches) {
      const coin = world.coins.get(mint);
      if (!coin) continue;
      const src = { slot: coin.market.updatedSlot, signature: coin.createdSignature, time: new Date(coin.createdAt) };
      for (const ch of [channels.launches, channels.human(coin.human.id), channels.ecosystem(coin.human.id)]) g.publish('launch', ch, coin, src);
    }
    for (const x of r.graduations) {
      const payload = { mint: x.mint, pool: x.pool, symbol: ctx.indexer.symbolOf(x.mint) };
      const human = ctx.indexer.token(x.mint)?.humanKey;
      for (const ch of [channels.coin(x.mint), channels.market(x.pool), ...(human ? [channels.ecosystem(human)] : [])]) g.publish('graduation', ch, payload, { slot: x.slot, signature: x.signature, time: x.at });
    }
    for (const x of r.relationships) {
      const payload = { mint: x.mint, humanSlug: x.humanSlug, status: x.status, previous: x.previous };
      for (const ch of [channels.coin(x.mint), channels.human(x.humanSlug), channels.ecosystem(x.humanSlug)]) g.publish('relationship', ch, payload, { slot: x.slot, signature: x.signature, time: x.at });
    }
    for (const x of r.identities) {
      g.publish('identity', channels.human(x.humanSlug), { humanSlug: x.humanSlug, identityStatus: x.identityStatus }, { slot: x.slot, signature: x.signature, time: x.at });
    }
    for (const a of r.activities) {
      if (!a.humanSlug) continue;
      const item: ActivityItem = { id: a.id, type: a.type as ActivityItem['type'], at: iso(a.at), slot: a.slot ?? null, signature: a.signature ?? null, title: a.title, detail: a.detail, mint: a.mint ?? null, humanSlug: a.humanSlug, wallet: a.wallet ?? null };
      const src = { slot: item.slot, signature: item.signature, time: a.at };
      g.publish('activity', channels.ecosystem(a.humanSlug), item, src);
      if (a.type !== 'TRADE') g.publish('activity', channels.human(a.humanSlug), item, src);
    }
  });
}
