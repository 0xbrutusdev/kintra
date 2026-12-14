/**
 * Expiry sweep. The chain reports an AUTHORIZED / OFFICIAL_PARTNERSHIP relationship whose grant
 * has lapsed as EXPIRED but emits no event for the passage of time, so this worker moves the
 * READ MODEL to EXPIRED, appends a history row (source 'expiry-sweep', deterministic time =
 * the grant's expiry) and emits a realtime event. Labels are already correct before the sweep
 * runs because `official` is always derived from live chain authorization state at read time.
 */
import { eq, inArray } from 'drizzle-orm';
import { channels } from '@kintra/shared';
import type { AppContext } from '../context';
import { schema } from '../db/client';

export async function sweepExpired(ctx: AppContext): Promise<number> {
  const c = schema.coins;
  const candidates = await ctx.db.select().from(c).where(inArray(c.relationshipStatus, ['AUTHORIZED', 'OFFICIAL_PARTNERSHIP']));
  const nowSec = Math.floor(ctx.clock() / 1000);
  let n = 0;
  for (const coin of candidates) {
    if (!coin.relationshipAuthorizationId) continue;
    const a = await ctx.chain.getAuthorization(coin.relationshipAuthorizationId);
    if (!a || a.revokedAt !== null || a.expiresAt === null || a.expiresAt > nowSec) continue;
    const at = new Date(a.expiresAt * 1000);
    await ctx.db.transaction(async (tx) => {
      await tx.update(c).set({ relationshipStatus: 'EXPIRED', relationshipSince: at }).where(eq(c.mint, coin.mint));
      await tx.insert(schema.relationshipEvents).values({
        mint: coin.mint, humanKey: coin.humanId, at, slot: 0, signature: a.createdSignature, previous: coin.relationshipStatus, status: 'EXPIRED',
        authorizationId: a.authorizationId, setBy: a.grantor, source: 'expiry-sweep',
      });
      await tx.update(schema.ecosystemEdges).set({ authorizationStatus: 'EXPIRED' }).where(eq(schema.ecosystemEdges.id, `coin:${coin.mint}`));
    });
    n++;
    ctx.log.info({ mint: coin.mint, authorizationId: a.authorizationId }, 'relationship expired');
    if (!ctx.seeding) {
      const payload = { mint: coin.mint, humanSlug: coin.humanId, status: 'EXPIRED', previous: coin.relationshipStatus };
      for (const ch of [channels.coin(coin.mint), channels.human(coin.humanId), channels.ecosystem(coin.humanId)]) ctx.gateway.publish('relationship', ch, payload, { time: at });
    }
  }
  if (n) ctx.world.invalidate();
  return n;
}
