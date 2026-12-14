/**
 * Indexer: consumes the ledger through `ChainAdapter.getTransactionsAfter(cursor)` and builds
 * every read model (spec 03 §2, 06 §4).
 *
 * Guarantees
 *  - Idempotent: each batch runs in ONE database transaction that (1) persists the identity of
 *    every event (`indexed_events`, unique signature + index) BEFORE any side effect, (2) applies
 *    side effects only for identities that were new, (3) advances the cursor. A crash rolls all
 *    three back together; a replay from cursor 0 over existing identities is a no-op.
 *  - Nothing is dropped: an unknown or malformed event is written to `quarantined_events`.
 *  - Parser version is recorded on every identity row and on the cursor.
 *  - Lag (ledger head − cursor) is exposed for `/status` and for `stale` flags.
 */
import { eq, inArray, sql } from 'drizzle-orm';
import {
  FEE_SPLITS, GRADUATED_FEE_BPS, NATIVE_MINT, SOL_DECIMALS, X18, composePriceX18, formatUnits, humanVaultAddress, spotPriceX18,
  type ChainEvent, type ConfirmedTransaction, type MarketKind, type Trade,
} from '@kintra/shared';
import type { AppContext } from '../context';
import { rows, schema, truncate, type Tx } from '../db/client';
import { READ_MODEL_TABLES } from '../db/schema';
import { canonicalJson, iso, jsonSafe, sha256Hex, sleep } from '../util';
import { accumulateCandles, type CandleAgg } from './candles';

export const PARSER_VERSION = 'kintra-indexer-1.0.0';
const BATCH = 250;
const POLL_MS = 250;

export interface PoolState {
  address: string;
  kind: MarketKind;
  baseMint: string;
  quoteMint: string;
  humanKey: string;
  creator: string;
  status: 'BONDING' | 'GRADUATED';
  paused: boolean;
  baseReserve: bigint;
  quoteReserve: bigint;
  virtualQuoteReserve: bigint;
  graduationThreshold: bigint;
  feeBps: number;
  bondingFeeBps: number;
  feeConfigVersion: number;
  graduatedSlot: number | null;
  createdSlot: number;
  updatedSlot: number;
  updatedAt: Date;
}

export interface TokenInfo {
  mint: string;
  name: string;
  symbol: string;
  decimals: number;
  kind: MarketKind;
  humanKey: string;
  creator: string;
}

type TradeRow = typeof schema.trades.$inferInsert;
type LegRow = typeof schema.tradeLegs.$inferInsert;
type ActivityRow = typeof schema.activity.$inferInsert;
type LedgerRow = typeof schema.rewardLedger.$inferInsert;

export interface IndexedTrade { row: TradeRow; legs: LegRow[] }

export interface BatchResult {
  fromSeq: number;
  toSeq: number;
  trades: IndexedTrade[];
  pools: Set<string>;
  launches: string[];
  graduations: { pool: string; mint: string; signature: string; slot: number; at: Date }[];
  relationships: { mint: string; humanSlug: string; status: string; previous: string | null; signature: string; slot: number; at: Date }[];
  identities: { humanSlug: string; identityStatus: string; signature: string; slot: number; at: Date }[];
  activities: ActivityRow[];
}

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function tradeRowToDto(row: TradeRow, legs: LegRow[], symbol: string): Trade {
  return {
    signature: row.signature,
    slot: row.slot,
    blockTime: iso(row.blockTime),
    wallet: row.wallet,
    side: row.side as 'buy' | 'sell',
    mint: row.mint,
    symbol,
    inputMint: row.inputMint,
    outputMint: row.outputMint,
    inputAmount: String(row.inputAmount),
    outputAmount: String(row.outputAmount),
    lamportsAmount: String(row.lamportsAmount),
    effectivePriceLamportsX18: String(row.effectivePriceLamportsX18),
    legs: [...legs].sort((a, b) => a.legIndex - b.legIndex).map((l) => ({
      legIndex: l.legIndex, pool: l.pool, side: l.side as 'buy' | 'sell', inputMint: l.inputMint, outputMint: l.outputMint,
      amountIn: String(l.amountIn), amountOut: String(l.amountOut), fee: String(l.fee), feeMint: l.feeMint, priceImpactBps: l.priceImpactBps,
    })),
    status: row.status as 'CONFIRMED' | 'FAILED',
    errorCode: row.errorCode ?? null,
  };
}

async function insertChunked<T>(items: T[], size: number, fn: (chunk: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += size) await fn(items.slice(i, i + size));
}

export class Indexer {
  cursor = 0;
  lastSlot: number | null = null;
  lastProcessedAt: Date | null = null;
  private pools = new Map<string, PoolState>();
  private poolsByMint = new Map<string, PoolState>();
  private tokens = new Map<string, TokenInfo>();
  private chainLock: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private listeners = new Set<(r: BatchResult) => void | Promise<void>>();
  private knownHead = 0;
  private running = false;

  constructor(private ctx: AppContext) {}

  // ---------- state access ----------

  token(mint: string): TokenInfo | undefined { return this.tokens.get(mint); }
  pool(address: string): PoolState | undefined { return this.pools.get(address); }
  poolByMint(mint: string): PoolState | undefined { return this.poolsByMint.get(mint); }
  allPools(): PoolState[] { return [...this.pools.values()]; }
  allTokens(): TokenInfo[] { return [...this.tokens.values()]; }
  symbolOf(mint: string): string { return mint === NATIVE_MINT ? 'SOL' : this.tokens.get(mint)?.symbol ?? 'UNKNOWN'; }
  decimalsOf(mint: string): number { return mint === NATIVE_MINT ? SOL_DECIMALS : this.tokens.get(mint)?.decimals ?? 0; }

  headSeq(): number {
    const h = this.ctx.chain.headSeq;
    return Math.max(typeof h === 'number' ? h : this.knownHead, this.cursor);
  }
  lag(): number { return Math.max(0, this.headSeq() - this.cursor); }
  onBatch(cb: (r: BatchResult) => void | Promise<void>): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  // ---------- lifecycle ----------

  async init(): Promise<void> {
    const { db } = this.ctx;
    const [c] = await db.select().from(schema.indexerCursor).where(eq(schema.indexerCursor.id, 1));
    this.cursor = c?.cursor ?? 0;
    this.lastSlot = c?.lastSlot ?? null;
    this.lastProcessedAt = c?.lastProcessedAt ?? null;
    this.pools.clear(); this.poolsByMint.clear(); this.tokens.clear();
    for (const t of await db.select().from(schema.tokens)) {
      this.tokens.set(t.mint, { mint: t.mint, name: t.name, symbol: t.symbol, decimals: t.decimals, kind: t.kind as MarketKind, humanKey: t.humanKey, creator: t.creator });
    }
    for (const m of await db.select().from(schema.markets)) {
      const p: PoolState = {
        address: m.poolAddress, kind: m.kind as MarketKind, baseMint: m.baseMint, quoteMint: m.quoteMint, humanKey: m.humanKey, creator: m.creator,
        status: m.status as 'BONDING' | 'GRADUATED', paused: m.paused, baseReserve: BigInt(m.baseReserve), quoteReserve: BigInt(m.quoteReserve),
        virtualQuoteReserve: BigInt(m.virtualQuoteReserve), graduationThreshold: BigInt(m.graduationThreshold), feeBps: m.feeBps,
        bondingFeeBps: m.bondingFeeBps, feeConfigVersion: m.feeConfigVersion, graduatedSlot: m.graduatedSlot, createdSlot: m.createdSlot,
        updatedSlot: m.updatedSlot, updatedAt: m.updatedAt,
      };
      this.pools.set(p.address, p); this.poolsByMint.set(p.baseMint, p);
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubscribe = this.ctx.chain.onTransaction?.(() => this.nudge()) ?? null;
    const loop = async () => {
      if (!this.running) return;
      try { await this.catchUp(); } catch (e) { this.ctx.log.error({ err: e }, 'indexer tick failed'); }
      if (this.running) this.timer = setTimeout(loop, POLL_MS);
    };
    this.timer = setTimeout(loop, 0);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.unsubscribe?.();
    await this.chainLock.catch(() => undefined);
  }

  nudge(): void {
    if (!this.running) return;
    void this.catchUp().catch((e) => this.ctx.log.error({ err: e }, 'indexer nudge failed'));
  }

  /** Process until the ledger is exhausted. Serialised: concurrent callers queue behind each other. */
  catchUp(): Promise<void> {
    const run = this.chainLock.then(async () => {
      for (;;) {
        const n = await this.processBatch();
        if (n < BATCH) break;
      }
    });
    this.chainLock = run.catch(() => undefined);
    return run;
  }

  /** Wait until the transaction at `seq` has been indexed (read-your-writes for verify endpoints). */
  async waitFor(seq: number, timeoutMs = 10_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.cursor < seq) {
      await this.catchUp();
      if (this.cursor >= seq) break;
      if (Date.now() > deadline) return false;
      await sleep(25);
    }
    return true;
  }

  /** Rewind the cursor WITHOUT wiping: a replay over existing event identities must change nothing. */
  async rewind(): Promise<void> {
    await this.chainLock.catch(() => undefined);
    await this.ctx.db.update(schema.indexerCursor).set({ cursor: 0 }).where(eq(schema.indexerCursor.id, 1));
    this.cursor = 0;
  }

  /** Wipe every read model and rebuild it from the ledger. Off-chain workflow tables are untouched. */
  async rebuild(): Promise<void> {
    await this.chainLock.catch(() => undefined);
    const { db } = this.ctx;
    await db.transaction(async (tx) => {
      await truncate(tx, READ_MODEL_TABLES);
      await tx.update(schema.humans).set({ identityStatus: 'UNCLAIMED', authority: null, registryVersion: 0, metadataHash: null, mint: null, verifiedAt: null, updatedSlot: 0 });
    });
    await this.init();
    await this.catchUp();
  }

  // ---------- batch processing ----------

  private async processBatch(): Promise<number> {
    const { chain, db, log } = this.ctx;
    const txs = await chain.getTransactionsAfter(this.cursor, BATCH);
    if (txs.length === 0) return 0;
    this.knownHead = Math.max(this.knownHead, txs[txs.length - 1]!.seq);
    const from = this.cursor;
    let result: BatchResult;
    try {
      result = await db.transaction(async (tx) => this.applyBatch(tx, txs));
    } catch (e) {
      // in-memory state may be ahead of the rolled-back database: reload it
      await this.init();
      throw e;
    }
    const last = txs[txs.length - 1]!;
    this.cursor = last.seq;
    this.lastSlot = last.slot;
    this.lastProcessedAt = new Date();
    log.debug({ from, to: this.cursor, slot: last.slot, n: txs.length }, 'indexed batch');
    for (const cb of this.listeners) {
      try { await cb(result); } catch (e) { log.error({ err: e }, 'indexer listener failed'); }
    }
    return txs.length;
  }

  private async applyBatch(tx: Tx, txs: ConfirmedTransaction[]): Promise<BatchResult> {
    const result: BatchResult = {
      fromSeq: txs[0]!.seq, toSeq: txs[txs.length - 1]!.seq, trades: [], pools: new Set(), launches: [], graduations: [], relationships: [],
      identities: [], activities: [],
    };

    // 1. persist event identities first; only NEW identities get side effects
    const identities: (typeof schema.indexedEvents.$inferInsert)[] = [];
    for (const t of txs) {
      identities.push({
        signature: t.signature, instructionIndex: -1, eventType: t.status === 'failed' ? `Transaction:failed:${t.error?.code ?? 'UNKNOWN'}` : 'Transaction:confirmed',
        seq: t.seq, slot: t.slot, payloadHash: sha256Hex(canonicalJson({ tx: t.tx, status: t.status })), parserVersion: PARSER_VERSION,
      });
      t.events.forEach((e, i) => identities.push({
        signature: t.signature, instructionIndex: i, eventType: String((e as { type?: unknown })?.type ?? 'Unknown'),
        seq: t.seq, slot: t.slot, payloadHash: sha256Hex(canonicalJson(e)), parserVersion: PARSER_VERSION,
      }));
    }
    const fresh = new Set<string>();
    await insertChunked(identities, 800, async (chunk) => {
      const r = await tx.insert(schema.indexedEvents).values(chunk).onConflictDoNothing()
        .returning({ s: schema.indexedEvents.signature, i: schema.indexedEvents.instructionIndex });
      for (const x of r) fresh.add(`${x.s}:${x.i}`);
    });

    // 2. side effects
    const acc = {
      trades: [] as TradeRow[], legs: [] as LegRow[], candles: new Map<string, CandleAgg>(), ledger: [] as LedgerRow[],
      activity: [] as ActivityRow[], dirtyPools: new Set<string>(),
    };
    for (const t of txs) {
      const isNew = (i: number) => fresh.has(`${t.signature}:${i}`);
      const at = new Date(t.blockTime);
      if (t.status === 'failed') {
        if (isNew(-1)) this.failedTrade(t, at, acc);
        continue;
      }
      const swaps: { e: Extract<ChainEvent, { type: 'Swap' }>; volume: bigint }[] = [];
      for (let i = 0; i < t.events.length; i++) {
        if (!isNew(i)) continue;
        const e = t.events[i]!;
        try {
          switch (e?.type) {
            case 'Swap': swaps.push({ e, volume: this.applySwap(t, e, at, acc) }); break;
            case 'FeeAccrued':
              acc.ledger.push({
                id: `${t.signature}:${i}`, type: 'ACCRUAL', role: e.role, recipient: e.recipient, claimant: null, humanSlug: e.humanKey, assetMint: e.mint,
                amount: BigInt(e.amount).toString(), pool: e.pool, signature: t.signature, eventIndex: i, seq: t.seq, slot: t.slot, at, feeConfigVersion: e.feeConfigVersion,
              });
              break;
            case 'RewardClaimed': {
              const amount = BigInt(e.amount);
              acc.ledger.push({
                id: `${t.signature}:${i}`, type: 'CLAIM', role: e.humanKey ? 'HUMAN' : null, recipient: e.humanKey ? humanVaultAddress(e.humanKey) : e.claimant,
                claimant: e.claimant, humanSlug: e.humanKey, assetMint: e.mint, amount: amount.toString(), pool: null, signature: t.signature, eventIndex: i,
                seq: t.seq, slot: t.slot, at, feeConfigVersion: null,
              });
              acc.activity.push({
                id: `${t.signature}:${i}`, seq: t.seq, type: 'REWARD', at, slot: t.slot, signature: t.signature, title: 'Rewards claimed',
                detail: `${short(e.claimant)} claimed ${formatUnits(amount, this.decimalsOf(e.mint), 4)} ${this.symbolOf(e.mint)}${e.humanKey ? ' from the human vault' : ''}`,
                mint: e.mint === NATIVE_MINT ? null : e.mint, humanSlug: e.humanKey ?? this.tokens.get(e.mint)?.humanKey ?? null, wallet: e.claimant,
              });
              break;
            }
            case 'Airdrop':
            case 'Transfer':
              break; // identity recorded; no read model
            case 'PoolCreated':
            case 'Graduated':
            case 'HumanInitialized':
            case 'ClaimStateChanged':
            case 'AuthorizationGranted':
            case 'AuthorizationRevoked':
            case 'RelationshipChanged':
            case 'CollaborationChanged':
            case 'PauseChanged':
              // low-volume events run in a savepoint so one bad event cannot poison the batch
              await (tx as { transaction: <R>(fn: (sp: Tx) => Promise<R>) => Promise<R> }).transaction((sp) => this.applyRare(sp, t, e, i, at, acc, result));
              break;
            default:
              await this.quarantine(tx, t, i, e, 'unknown event type');
          }
        } catch (err) {
          await this.quarantine(tx, t, i, e, err instanceof Error ? err.message : 'malformed event');
        }
      }
      if (swaps.length) this.assembleTrades(t, swaps, at, acc, result);
    }

    // 3. flush accumulators
    await insertChunked(acc.trades, 400, (c) => tx.insert(schema.trades).values(c).onConflictDoNothing());
    await insertChunked(acc.legs, 400, (c) => tx.insert(schema.tradeLegs).values(c).onConflictDoNothing());
    await insertChunked(acc.ledger, 400, (c) => tx.insert(schema.rewardLedger).values(c).onConflictDoNothing());
    await insertChunked(acc.activity, 400, (c) => tx.insert(schema.activity).values(c).onConflictDoNothing());
    const candleRows = [...acc.candles.values()].map((c) => ({ ...c, o: c.o.toString(), h: c.h.toString(), l: c.l.toString(), c: c.c.toString(), v: c.v.toString() }));
    await insertChunked(candleRows, 500, (c) => tx.insert(schema.candles).values(c).onConflictDoUpdate({
      target: [schema.candles.mint, schema.candles.interval, schema.candles.denom, schema.candles.t],
      set: {
        h: sql`GREATEST(${schema.candles.h}, EXCLUDED.h)`, l: sql`LEAST(${schema.candles.l}, EXCLUDED.l)`, c: sql`EXCLUDED.c`,
        v: sql`${schema.candles.v} + EXCLUDED.v`, n: sql`${schema.candles.n} + EXCLUDED.n`,
      },
    }));
    const marketRows = [...acc.dirtyPools].map((a) => this.pools.get(a)!).filter(Boolean).map((p) => ({
      poolAddress: p.address, protocol: 'sim:dbc', kind: p.kind, baseMint: p.baseMint, quoteMint: p.quoteMint, humanKey: p.humanKey, creator: p.creator,
      status: p.status, paused: p.paused, baseReserve: p.baseReserve.toString(), quoteReserve: p.quoteReserve.toString(),
      virtualQuoteReserve: p.virtualQuoteReserve.toString(), graduationThreshold: p.graduationThreshold.toString(), feeBps: p.feeBps,
      bondingFeeBps: p.bondingFeeBps, feeConfigVersion: p.feeConfigVersion, graduatedSlot: p.graduatedSlot, createdSlot: p.createdSlot,
      updatedSlot: p.updatedSlot, updatedAt: p.updatedAt,
    }));
    await insertChunked(marketRows, 200, (c) => tx.insert(schema.markets).values(c).onConflictDoUpdate({
      target: schema.markets.poolAddress,
      set: {
        status: sql`EXCLUDED.status`, paused: sql`EXCLUDED.paused`, baseReserve: sql`EXCLUDED.base_reserve`, quoteReserve: sql`EXCLUDED.quote_reserve`,
        feeBps: sql`EXCLUDED.fee_bps`, graduatedSlot: sql`EXCLUDED.graduated_slot`, updatedSlot: sql`EXCLUDED.updated_slot`, updatedAt: sql`EXCLUDED.updated_at`,
      },
    }));

    // 4. cursor
    const last = txs[txs.length - 1]!;
    await tx.insert(schema.indexerCursor).values({ id: 1, cursor: last.seq, lastSlot: last.slot, parserVersion: PARSER_VERSION, lastProcessedAt: new Date() })
      .onConflictDoUpdate({ target: schema.indexerCursor.id, set: { cursor: last.seq, lastSlot: last.slot, parserVersion: PARSER_VERSION, lastProcessedAt: new Date() } });

    for (const a of acc.dirtyPools) result.pools.add(a);
    result.activities = acc.activity;
    return result;
  }

  private async quarantine(tx: Tx, t: ConfirmedTransaction, index: number, e: unknown, reason: string): Promise<void> {
    this.ctx.log.warn({ signature: t.signature, slot: t.slot, eventIndex: index, reason }, 'event quarantined');
    await tx.insert(schema.quarantinedEvents).values({ signature: t.signature, eventIndex: index, seq: t.seq, reason, payload: jsonSafe(e) ?? {}, parserVersion: PARSER_VERSION })
      .onConflictDoNothing();
  }

  private humanSpot(quoteMint: string): bigint {
    if (quoteMint === NATIVE_MINT) return X18;
    const hp = this.poolsByMint.get(quoteMint);
    return hp ? spotPriceX18(hp) : 0n;
  }

  /** Apply one swap leg to pool state + candles. Returns the leg's SOL-equivalent volume. */
  private applySwap(t: ConfirmedTransaction, e: Extract<ChainEvent, { type: 'Swap' }>, at: Date, acc: { candles: Map<string, CandleAgg>; dirtyPools: Set<string> }): bigint {
    const p = this.pools.get(e.pool);
    if (!p) throw new Error(`swap on unknown pool ${e.pool}`);
    const amountIn = BigInt(e.amountIn), amountOut = BigInt(e.amountOut), fee = BigInt(e.fee);
    const before = spotPriceX18(p);
    const quoteToLamports = this.humanSpot(p.quoteMint); // X18 lamports per raw quote unit (X18 = 1 for SOL)
    p.baseReserve = BigInt(e.baseReserveAfter);
    p.quoteReserve = BigInt(e.quoteReserveAfter);
    p.updatedSlot = t.slot;
    p.updatedAt = at;
    acc.dirtyPools.add(p.address);
    const after = spotPriceX18(p);
    const quoteSide = e.side === 'buy' ? amountIn : amountOut + fee;
    const volume = p.quoteMint === NATIVE_MINT ? quoteSide : (quoteSide * quoteToLamports) / X18;
    accumulateCandles(acc.candles, { mint: p.baseMint, denom: 'QUOTE', blockTimeMs: t.blockTime, open: before, close: after, volumeLamports: volume });
    accumulateCandles(acc.candles, {
      mint: p.baseMint, denom: 'SOL', blockTimeMs: t.blockTime,
      open: p.quoteMint === NATIVE_MINT ? before : composePriceX18(before, quoteToLamports),
      close: p.quoteMint === NATIVE_MINT ? after : composePriceX18(after, quoteToLamports),
      volumeLamports: volume,
    });
    return volume;
  }

  /** Collapse the swap legs of one transaction into trade rows (one per route). */
  private assembleTrades(
    t: ConfirmedTransaction, swaps: { e: Extract<ChainEvent, { type: 'Swap' }>; volume: bigint }[], at: Date,
    acc: { trades: TradeRow[]; legs: LegRow[]; activity: ActivityRow[] }, result: BatchResult,
  ): void {
    const routes: (typeof swaps)[] = [];
    for (const s of swaps) {
      if (s.e.legIndex === 0 || routes.length === 0) routes.push([]);
      routes[routes.length - 1]!.push(s);
    }
    routes.forEach((legs, n) => {
      const first = legs[0]!, last = legs[legs.length - 1]!;
      const id = n === 0 ? t.signature : `${t.signature}#${n}`;
      const inputMint = first.e.inputMint, outputMint = last.e.outputMint;
      const inputAmount = BigInt(first.e.amountIn), outputAmount = BigInt(last.e.amountOut);
      let side: 'buy' | 'sell', mint: string, lamports = 0n;
      if (inputMint === NATIVE_MINT) { side = 'buy'; mint = outputMint; lamports = inputAmount; }
      else if (outputMint === NATIVE_MINT) { side = 'sell'; mint = inputMint; lamports = outputAmount; }
      else { side = last.e.side; mint = side === 'buy' ? outputMint : inputMint; }
      const volume = lamports > 0n ? lamports : first.volume;
      const tokenAmount = side === 'buy' ? outputAmount : inputAmount;
      const row: TradeRow = {
        id, signature: t.signature, seq: t.seq, slot: t.slot, blockTime: at, wallet: first.e.trader, side, mint,
        humanKey: this.tokens.get(mint)?.humanKey ?? '', inputMint, outputMint, inputAmount: inputAmount.toString(), outputAmount: outputAmount.toString(),
        lamportsAmount: lamports.toString(), volumeLamports: volume.toString(),
        effectivePriceLamportsX18: (tokenAmount > 0n ? (volume * X18) / tokenAmount : 0n).toString(), status: 'CONFIRMED', errorCode: null,
      };
      const legRows: LegRow[] = legs.map((l) => ({
        tradeId: id, legIndex: l.e.legIndex, pool: l.e.pool, side: l.e.side, trader: l.e.trader, inputMint: l.e.inputMint, outputMint: l.e.outputMint,
        amountIn: BigInt(l.e.amountIn).toString(), amountOut: BigInt(l.e.amountOut).toString(), fee: BigInt(l.e.fee).toString(), feeMint: l.e.feeMint,
        priceImpactBps: l.e.priceImpactBps, volumeLamports: l.volume.toString(), blockTime: at,
      }));
      acc.trades.push(row); acc.legs.push(...legRows);
      result.trades.push({ row, legs: legRows });
      const sym = this.symbolOf(mint);
      acc.activity.push({
        id: `${id}:trade`, seq: t.seq, type: 'TRADE', at, slot: t.slot, signature: t.signature,
        title: `${side === 'buy' ? 'Buy' : 'Sell'} ${sym}`,
        detail: `${short(row.wallet)} ${side === 'buy' ? 'bought' : 'sold'} ${formatUnits(tokenAmount, this.decimalsOf(mint), 2)} ${sym} for ${formatUnits(side === 'buy' ? inputAmount : outputAmount, this.decimalsOf(side === 'buy' ? inputMint : outputMint), 4)} ${this.symbolOf(side === 'buy' ? inputMint : outputMint)}`,
        mint, humanSlug: row.humanKey || null, wallet: row.wallet,
      });
    });
  }

  /** A swap that landed but failed: recorded as a FAILED trade from the instruction (nothing was swapped). */
  private failedTrade(t: ConfirmedTransaction, at: Date, acc: { trades: TradeRow[] }): void {
    const ix = t.tx.instructions.find((i) => i.ix === 'dbc.swap_route');
    if (!ix || ix.ix !== 'dbc.swap_route') return;
    const legs = ix.args.legs.map((l) => ({ ...l, p: this.pools.get(l.pool) }));
    const first = legs[0], last = legs[legs.length - 1];
    if (!first?.p || !last?.p) return;
    const inputMint = first.side === 'buy' ? first.p.quoteMint : first.p.baseMint;
    const outputMint = last.side === 'buy' ? last.p.baseMint : last.p.quoteMint;
    const side: 'buy' | 'sell' = inputMint === NATIVE_MINT ? 'buy' : outputMint === NATIVE_MINT ? 'sell' : last.side;
    const mint = side === 'buy' ? outputMint : inputMint;
    acc.trades.push({
      id: t.signature, signature: t.signature, seq: t.seq, slot: t.slot, blockTime: at, wallet: t.feePayer, side, mint: mint === NATIVE_MINT ? (side === 'buy' ? inputMint : outputMint) : mint,
      humanKey: this.tokens.get(mint)?.humanKey ?? '', inputMint, outputMint, inputAmount: ix.args.amountIn, outputAmount: '0', lamportsAmount: '0', volumeLamports: '0',
      effectivePriceLamportsX18: '0', status: 'FAILED', errorCode: t.error?.code ?? 'PROGRAM_ERROR',
    });
  }

  private async applyRare(
    tx: Tx, t: ConfirmedTransaction, e: ChainEvent, i: number, at: Date,
    acc: { activity: ActivityRow[]; dirtyPools: Set<string> }, result: BatchResult,
  ): Promise<void> {
    const s = schema;
    const act = (type: ActivityRow['type'], title: string, detail: string, o: { mint?: string | null; humanSlug?: string | null; wallet?: string | null; suffix?: string }) =>
      acc.activity.push({ id: `${t.signature}:${i}${o.suffix ?? ''}`, seq: t.seq, type, at, slot: t.slot, signature: t.signature, title, detail, mint: o.mint ?? null, humanSlug: o.humanSlug ?? null, wallet: o.wallet ?? null });
    switch (e.type) {
      case 'HumanInitialized':
        await tx.insert(s.humans).values({ id: e.humanKey, slug: e.humanKey, displayName: e.humanKey, category: 'creator', avatarSeed: e.humanKey, metadataHash: e.metadataHash, registryVersion: 1, updatedSlot: t.slot })
          .onConflictDoUpdate({ target: s.humans.id, set: { metadataHash: e.metadataHash, registryVersion: 1, identityStatus: 'UNCLAIMED', authority: null, updatedSlot: t.slot } });
        break;
      case 'ClaimStateChanged':
        await tx.update(s.humans).set({
          identityStatus: e.identityStatus, authority: e.authority, registryVersion: e.version, updatedSlot: t.slot,
          ...(e.identityStatus === 'IDENTITY_VERIFIED' ? { verifiedAt: at } : e.identityStatus === 'DISPUTED' ? {} : { verifiedAt: null }),
        }).where(eq(s.humans.id, e.humanKey));
        result.identities.push({ humanSlug: e.humanKey, identityStatus: e.identityStatus, signature: t.signature, slot: t.slot, at });
        act('CLAIM', 'Identity status changed', `Profile is now ${e.identityStatus.replace(/_/g, ' ').toLowerCase()}`, { humanSlug: e.humanKey, wallet: e.authority });
        break;
      case 'AuthorizationGranted': {
        const a = e.authorization;
        await tx.insert(s.humanAuthorizations).values({
          id: a.authorizationId, humanId: a.humanKey, grantor: a.grantor, grantee: a.grantee, scope: a.scope, mint: a.mint,
          expiresAt: a.expiresAt === null ? null : new Date(a.expiresAt * 1000), revokedAt: null, revokedBy: null, createdSlot: t.slot, createdSignature: t.signature, createdAt: at,
        }).onConflictDoNothing();
        act('AUTHORIZATION', 'Authorization granted', `${a.scope.replace(/_/g, ' ').toLowerCase()} granted to ${short(a.grantee)}${a.mint ? ` for ${this.symbolOf(a.mint)}` : ''}`, { humanSlug: a.humanKey, wallet: a.grantee, mint: a.mint });
        break;
      }
      case 'AuthorizationRevoked':
        await tx.update(s.humanAuthorizations).set({ revokedAt: new Date(e.revokedAt * 1000), revokedBy: e.revokedBy }).where(eq(s.humanAuthorizations.id, e.authorizationId));
        act('AUTHORIZATION', 'Authorization revoked', `Authorization ${e.authorizationId} revoked by ${short(e.revokedBy)}`, { humanSlug: e.humanKey, wallet: e.revokedBy });
        break;
      case 'PoolCreated': {
        const { pool: p, mint: m } = e;
        const info: TokenInfo = { mint: m.mint, name: m.name, symbol: m.symbol, decimals: m.decimals, kind: m.kind, humanKey: m.humanKey, creator: m.creator };
        await tx.insert(s.tokens).values({ ...info, uri: m.uri, createdSlot: t.slot, createdSignature: t.signature, createdAt: at }).onConflictDoNothing();
        const state: PoolState = {
          address: p.address, kind: p.kind, baseMint: p.baseMint, quoteMint: p.quoteMint, humanKey: p.humanKey, creator: p.creator,
          status: p.status === 'GRADUATED' ? 'GRADUATED' : 'BONDING', paused: false, baseReserve: BigInt(p.baseReserve), quoteReserve: BigInt(p.quoteReserve),
          virtualQuoteReserve: BigInt(p.virtualQuoteReserve), graduationThreshold: BigInt(p.graduationThreshold), feeBps: p.feeBps, bondingFeeBps: p.bondingFeeBps,
          feeConfigVersion: p.feeConfigVersion, graduatedSlot: p.graduatedSlot, createdSlot: t.slot, updatedSlot: t.slot, updatedAt: at,
        };
        this.tokens.set(info.mint, info); this.pools.set(state.address, state); this.poolsByMint.set(state.baseMint, state);
        acc.dirtyPools.add(state.address);
        const split = p.kind === 'HUMAN' ? FEE_SPLITS.HUMAN_BONDING : FEE_SPLITS.COMMUNITY_BONDING;
        const recipient = (role: string) => (role === 'CREATOR' ? p.creator : role === 'HUMAN' ? humanVaultAddress(p.humanKey) : this.ctx.chain.operator);
        await tx.insert(s.rewardConfigs).values({
          id: `${p.address}:v${p.feeConfigVersion}:BONDING`, marketId: p.address, version: p.feeConfigVersion, phase: 'BONDING', feeBps: p.bondingFeeBps,
          recipientsJson: split.map((r) => ({ role: r.role, bps: r.bps, recipient: recipient(r.role) })), effectiveSlot: t.slot,
        }).onConflictDoNothing();
        if (p.kind === 'HUMAN') {
          await tx.update(s.humans).set({ mint: m.mint }).where(eq(s.humans.id, p.humanKey));
          act('LAUNCH', `Human market opened: ${m.symbol}`, `${m.name} (${m.symbol}) is now tradable against SOL`, { mint: m.mint, humanSlug: p.humanKey, wallet: p.creator });
        } else {
          const draftId = /^kintra:draft:([A-Za-z0-9_-]{1,64})$/.exec(m.uri)?.[1];
          const [draft] = draftId ? await tx.select().from(s.launchDrafts).where(eq(s.launchDrafts.id, draftId)) : [];
          const input = (draft && draft.wallet === m.creator ? draft.input : {}) as { description?: string; imageSeed?: string; links?: { label: string; url: string }[] };
          await tx.insert(s.coins).values({
            mint: m.mint, creatorWallet: m.creator, humanId: p.humanKey, poolAddress: p.address, createdSignature: t.signature, createdSlot: t.slot, createdAt: at,
            relationshipStatus: 'COMMUNITY_ASSOCIATED', relationshipAuthorizationId: null, relationshipSince: at,
          }).onConflictDoNothing();
          await tx.insert(s.coinMetadata).values({ mint: m.mint, name: m.name, symbol: m.symbol, description: input.description ?? '', imageSeed: input.imageSeed || m.mint.slice(0, 16), links: input.links ?? [], metadataUri: m.uri }).onConflictDoNothing();
          await tx.insert(s.launchConfigs).values({ mint: m.mint, virtualQuoteReserve: BigInt(p.virtualQuoteReserve).toString(), graduationThreshold: BigInt(p.graduationThreshold).toString(), feeBps: p.bondingFeeBps, feeConfigVersion: p.feeConfigVersion }).onConflictDoNothing();
          if (draft && draft.wallet === m.creator) await tx.update(s.launchDrafts).set({ status: 'LAUNCHED', mint: m.mint, updatedAt: at }).where(eq(s.launchDrafts.id, draft.id));
          result.launches.push(m.mint);
          act('LAUNCH', `New coin: ${m.symbol}`, `${short(m.creator)} launched ${m.name} (${m.symbol})`, { mint: m.mint, humanSlug: p.humanKey, wallet: m.creator });
        }
        break;
      }
      case 'Graduated': {
        const p = this.pools.get(e.pool);
        if (!p) throw new Error(`graduation of unknown pool ${e.pool}`);
        p.status = 'GRADUATED'; p.feeBps = e.newFeeBps; p.graduatedSlot = t.slot; p.updatedSlot = t.slot; p.updatedAt = at;
        acc.dirtyPools.add(p.address);
        await tx.insert(s.rewardConfigs).values({
          id: `${p.address}:v${p.feeConfigVersion}:GRADUATED`, marketId: p.address, version: p.feeConfigVersion, phase: 'GRADUATED', feeBps: e.newFeeBps ?? GRADUATED_FEE_BPS,
          recipientsJson: FEE_SPLITS.GRADUATED.map((r) => ({ role: r.role, bps: r.bps, recipient: r.role === 'HUMAN' ? humanVaultAddress(p.humanKey) : this.ctx.chain.operator })), effectiveSlot: t.slot,
        }).onConflictDoNothing();
        result.graduations.push({ pool: p.address, mint: p.baseMint, signature: t.signature, slot: t.slot, at });
        act('GRADUATION', `${this.symbolOf(p.baseMint)} graduated`, `Bonding curve completed; the fee is now ${e.newFeeBps} bps and the fee split changed`, { mint: p.baseMint, humanSlug: p.humanKey });
        break;
      }
      case 'RelationshipChanged': {
        const [coin] = await tx.select().from(s.coins).where(eq(s.coins.mint, e.mint));
        if (!coin) throw new Error(`relationship change for unknown coin ${e.mint}`);
        await tx.update(s.coins).set({
          relationshipStatus: e.status, relationshipAuthorizationId: e.authorizationId, relationshipSince: at, relationshipRevokedAt: e.status === 'REVOKED' ? at : null,
        }).where(eq(s.coins.mint, e.mint));
        await tx.insert(s.relationshipEvents).values({ mint: e.mint, humanKey: e.humanKey, at, slot: t.slot, signature: t.signature, previous: e.previous, status: e.status, authorizationId: e.authorizationId, setBy: e.setBy, source: 'chain' });
        await tx.insert(s.ecosystemEdges).values({
          id: `coin:${e.mint}`, sourceType: 'HUMAN', sourceId: e.humanKey, targetType: 'COIN', targetId: e.mint, relationshipType: 'COIN_ASSOCIATION',
          authorizationStatus: e.status, authorizationId: e.authorizationId, since: coin.createdAt, revokedAt: e.status === 'REVOKED' ? at : null,
        }).onConflictDoUpdate({ target: s.ecosystemEdges.id, set: { authorizationStatus: e.status, authorizationId: e.authorizationId, revokedAt: e.status === 'REVOKED' ? at : null } });
        if (e.status === 'AUTHORIZED' || e.status === 'OFFICIAL_PARTNERSHIP') {
          await tx.update(s.associationRequests).set({ status: 'APPROVED', decidedAt: at }).where(sql`${s.associationRequests.mint} = ${e.mint} AND ${s.associationRequests.status} = 'PENDING'`);
        }
        if (e.previous !== null) {
          result.relationships.push({ mint: e.mint, humanSlug: e.humanKey, status: e.status, previous: e.previous, signature: t.signature, slot: t.slot, at });
          act('RELATIONSHIP', `${this.symbolOf(e.mint)} relationship: ${e.status.replace(/_/g, ' ').toLowerCase()}`, `Changed from ${e.previous.replace(/_/g, ' ').toLowerCase()} by ${short(e.setBy)}`, { mint: e.mint, humanSlug: e.humanKey, wallet: e.setBy });
        }
        break;
      }
      case 'CollaborationChanged': {
        const c = e.collaboration;
        await tx.insert(s.collaborations).values({
          id: c.collabId, humanA: c.humanKeyA, humanB: c.humanKeyB, status: c.status, termsHash: c.termsHash, proposedBy: c.proposedBy, approvedBy: c.approvedBy,
          revokedBy: c.revokedBy, signature: t.signature, createdAt: at, updatedAt: at,
        }).onConflictDoUpdate({ target: s.collaborations.id, set: { status: c.status, approvedBy: c.approvedBy, revokedBy: c.revokedBy, signature: t.signature, updatedAt: at } });
        await tx.insert(s.ecosystemEdges).values({
          id: `collab:${c.collabId}`, sourceType: 'HUMAN', sourceId: c.humanKeyA, targetType: 'HUMAN', targetId: c.humanKeyB, relationshipType: 'COLLABORATION',
          authorizationStatus: c.status, authorizationId: null, since: at, revokedAt: c.status === 'REVOKED' ? at : null,
        }).onConflictDoUpdate({ target: s.ecosystemEdges.id, set: { authorizationStatus: c.status, revokedAt: c.status === 'REVOKED' ? at : null } });
        const title = `Collaboration ${c.status.toLowerCase()}`;
        act('COLLABORATION', title, `${c.humanKeyA} × ${c.humanKeyB}`, { humanSlug: c.humanKeyA, wallet: t.feePayer });
        act('COLLABORATION', title, `${c.humanKeyA} × ${c.humanKeyB}`, { humanSlug: c.humanKeyB, wallet: t.feePayer, suffix: ':b' });
        break;
      }
      case 'PauseChanged': {
        const p = this.pools.get(e.target);
        if (p) { p.paused = e.paused; acc.dirtyPools.add(p.address); }
        else await tx.insert(s.kv).values({ key: 'pause:' + e.target, value: { paused: e.paused } }).onConflictDoUpdate({ target: s.kv.key, set: { value: { paused: e.paused }, updatedAt: at } });
        break;
      }
      default:
        throw new Error('unhandled rare event');
    }
  }

  /** Transaction outcome counters for /status, derived from indexed transaction identities. */
  async transactionStats(): Promise<{ confirmed: number; failed: number; byErrorCode: Record<string, number> }> {
    const r = await rows<{ event_type: string; n: string }>(this.ctx.db, sql`SELECT event_type, count(*)::text AS n FROM indexed_events WHERE instruction_index = -1 GROUP BY event_type`);
    const out = { confirmed: 0, failed: 0, byErrorCode: {} as Record<string, number> };
    for (const x of r) {
      if (x.event_type === 'Transaction:confirmed') out.confirmed += Number(x.n);
      else { out.failed += Number(x.n); out.byErrorCode[x.event_type.split(':')[2] ?? 'UNKNOWN'] = Number(x.n); }
    }
    return out;
  }

  async quarantinedCount(): Promise<number> {
    const [r] = await rows<{ n: string }>(this.ctx.db, sql`SELECT count(*)::text AS n FROM quarantined_events`);
    return Number(r?.n ?? 0);
  }
}

export { inArray };
