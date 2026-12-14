/**
 * Boot sequence shared by `main.ts` and the seed script: config -> database (migrations) ->
 * chain (restore snapshot) -> consistency check -> seed on first boot.
 */
import type { SimChain } from '@kintra/chain-sim';
import { loadConfig, ConfigError, type AppConfig } from './config';
import type { AppContext } from './context';
import { createLocalChain, loadLocalChain, persistLocalChain } from './chain/local';
import { openDb, wipeAll } from './db/client';
import { createContext } from './http/app';
import { createLogger } from './logger';
import { isSeeded, seed } from './seed/seed';
import { sweepExpired } from './services/expiry';

export interface Booted { ctx: AppContext; chain: SimChain; persist: { flush(): void; stop(): void }; config: AppConfig }

export async function boot(opts: { forceSeed?: boolean } = {}): Promise<Booted> {
  const config = loadConfig();
  const log = createLogger(config.logLevel);
  if (!config.isLocalnet) {
    // Fail fast: this build ships only the simulated adapter, which is impossible to enable off localnet.
    throw new ConfigError(`no ChainAdapter is available for cluster "${config.cluster}" in this build; a devnet RPC/Meteora adapter must be provided (the simulator is localnet-only)`);
  }
  log.info({ cluster: config.cluster, operator: config.operator.publicKey, db: config.databaseUrl ? 'node-postgres' : 'pglite', dataDir: config.dataDir }, 'booting');
  const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });
  if (db.recoveredFrom) log.warn({ abandoned: db.recoveredFrom }, 'embedded database was unreadable (likely a hard kill); left it in place and started a fresh one — off-chain records (claims, drafts, reports) from it are not restored; the old directory can be deleted');
  let { chain, restored } = loadLocalChain(config, log);
  let ctx = await createContext({ chain, config, db, logger: log });
  const seeded = await isSeeded(ctx);

  const fresh = async () => {
    log.warn('starting from a clean chain and database');
    chain = createLocalChain(config);
    await wipeAll(db.db);
    ctx = await createContext({ chain, config, db, logger: log });
    await seed(ctx, chain);
  };

  if (opts.forceSeed || !restored || !seeded) {
    // no chain snapshot, or no profile data: the two stores cannot be reconciled -> rebuild both
    if (restored || seeded || ctx.indexer.cursor > 0) log.warn({ restored, seeded }, 'chain snapshot and database are inconsistent');
    await fresh();
  } else if (ctx.indexer.cursor > chain.headSeq) {
    // the database is ahead of the persisted ledger (e.g. killed before the snapshot was flushed):
    // the ledger is the source of truth, so rebuild every read model by replaying it
    log.warn({ cursor: ctx.indexer.cursor, headSeq: chain.headSeq }, 'read models are ahead of the ledger; rebuilding by replay');
    ctx.seeding = true;
    await ctx.indexer.rebuild();
    await sweepExpired(ctx);
    ctx.seeding = false;
  } else {
    ctx.seeding = true; // catch-up after downtime is not "live"
    await ctx.indexer.catchUp();
    ctx.seeding = false;
  }
  const persist = persistLocalChain(chain, config.dataDir, log);
  persist.flush();
  return { ctx, chain, persist, config };
}
