/**
 * The application context: every service receives it and reaches the chain ONLY through
 * `ctx.chain` (a `ChainAdapter`), so a devnet RPC / Meteora adapter can replace the simulator.
 */
import type { Logger } from 'pino';
import type { ChainAdapter, ConfirmedTransaction } from '@kintra/shared';
import type { AppConfig } from './config';
import type { Db, DbHandle } from './db/client';
import type { Indexer } from './indexer/indexer';
import type { WorldService } from './services/world';
import type { Gateway } from './ws/gateway';
import type { QuoteService } from './services/quotes';
import type { AttentionService } from './attention/service';
import type { RewardService } from './services/rewards';
import type { Metrics } from './metrics';

/**
 * Optional capabilities an adapter may offer beyond `ChainAdapter`. The simulator has both;
 * an RPC adapter may have neither (the indexer then relies on polling alone).
 */
export interface IndexableChain extends ChainAdapter {
  readonly headSeq?: number;
  onTransaction?(cb: (tx: ConfirmedTransaction) => void): () => void;
}

export interface AppContext {
  config: AppConfig;
  db: Db;
  dbHandle: DbHandle;
  chain: IndexableChain;
  log: Logger;
  /** unix ms. Wall clock in production; tests may override. */
  clock: () => number;
  startedAt: number;
  metrics: Metrics;
  indexer: Indexer;
  world: WorldService;
  gateway: Gateway;
  quotes: QuoteService;
  attention: AttentionService;
  rewards: RewardService;
  /** true while the localnet activity simulator is producing trades */
  simulatedActivity: boolean;
  /** suppresses realtime publication while seeding thousands of historical transactions */
  seeding: boolean;
}
