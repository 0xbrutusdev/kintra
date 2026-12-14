/** Background workers. Each is idempotent and safe to restart. */
import { channels } from '@kintra/shared';
import type { AppContext } from '../context';
import { pruneEphemeral } from '../http/app';
import { sweepExpired } from '../services/expiry';
import { STALE_LAG_THRESHOLD } from '../services/world';

export const WORKER_INTERVALS = { attentionMs: 30_000, expiryMs: 10_000, reconcileMs: 30_000, statusMs: 2_000, pruneMs: 3_600_000 };

export function startWorkers(ctx: AppContext): () => void {
  const timers: NodeJS.Timeout[] = [];
  const every = (ms: number, name: string, fn: () => Promise<unknown>) => {
    let busy = false;
    timers.push(setInterval(async () => {
      if (busy || ctx.seeding) return;
      busy = true;
      try { await fn(); } catch (e) { ctx.log.error({ worker: name, err: e instanceof Error ? e.message : String(e) }, 'worker failed'); } finally { busy = false; }
    }, ms));
  };
  ctx.indexer.start();
  ctx.gateway.start();
  every(WORKER_INTERVALS.attentionMs, 'attention', () => ctx.attention.runSnapshot());
  every(WORKER_INTERVALS.expiryMs, 'expiry-sweep', () => sweepExpired(ctx));
  every(WORKER_INTERVALS.reconcileMs, 'reward-reconciliation', () => ctx.rewards.reconcileAll());
  every(WORKER_INTERVALS.pruneMs, 'prune', () => pruneEphemeral(ctx));
  every(WORKER_INTERVALS.statusMs, 'status', async () => {
    if (ctx.gateway.clientCount === 0) return;
    const lag = ctx.indexer.lag();
    ctx.gateway.publish('status', channels.status, { slot: await ctx.chain.getSlot(), indexerLag: lag, stale: lag > STALE_LAG_THRESHOLD });
  });
  return () => { for (const t of timers) clearInterval(t); };
}
