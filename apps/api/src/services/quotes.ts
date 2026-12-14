/**
 * Quote engine (spec 08). Route resolution and quote math are pure functions over pool
 * accounts read live from the chain; all arithmetic is the shared bigint math, so a quote and
 * its on-chain execution cannot disagree because of a reimplementation.
 */
import {
  MAX_SLIPPAGE_BPS, MathError, NATIVE_MINT, NETWORK_FEE_LAMPORTS, QUOTE_MAX_SLOT_AGE, QUOTE_TTL_MS, SOL_DECIMALS, X18,
  graduationProgressBps, minimumOutput, quoteRoute, randomId, spotPriceX18,
  type Instruction, type PoolAccount, type Quote, type QuoteRequest, type RelationshipStatus, type RouteLeg, type Side, type UnsignedTx, type Warning,
} from '@kintra/shared';
import type { AppContext } from '../context';
import { ApiError, withChain } from '../errors';
import { buildUnsigned } from '../chain/txs';
import { iso } from '../util';

export interface ResolvedLeg { pool: PoolAccount; side: Side }
export type PoolLookup = (baseMint: string) => Promise<PoolAccount | null> | PoolAccount | null;
export interface TokenLookup { symbol(mint: string): string; decimals(mint: string): number }

export const IMPACT_WARN_BPS = 300;
export const IMPACT_DANGER_BPS = 1000;
/** real quote reserve (SOL-equivalent) under which a pool is flagged as shallow */
export const SHALLOW_LIQUIDITY_LAMPORTS = 1_000_000_000n;
export const NEAR_GRADUATION_BPS = 9_000;

/**
 * Resolve a route of at most 2 legs between two mints.
 *   SOL <-> human token: 1 leg · human token <-> its coin: 1 leg · SOL <-> coin: 2 legs via the human token
 *   (generally: any two assets that share an intermediate — e.g. two coins of the same human).
 */
export async function resolveRoute(inputMint: string, outputMint: string, poolByMint: PoolLookup): Promise<ResolvedLeg[]> {
  if (inputMint === outputMint) throw new ApiError('ROUTE_UNAVAILABLE', 'input and output are the same asset');
  const get = async (mint: string) => (mint === NATIVE_MINT ? null : await poolByMint(mint));
  const pin = await get(inputMint);
  const pout = await get(outputMint);
  if (inputMint !== NATIVE_MINT && !pin) throw new ApiError('ROUTE_UNAVAILABLE', 'input token has no market');
  if (outputMint !== NATIVE_MINT && !pout) throw new ApiError('ROUTE_UNAVAILABLE', 'output token has no market');
  // one leg
  if (pout && pout.quoteMint === inputMint) return [{ pool: pout, side: 'buy' }];
  if (pin && pin.quoteMint === outputMint) return [{ pool: pin, side: 'sell' }];
  // two legs through the output pool's quote asset: X -> mid -> output
  if (pout) {
    const mid = pout.quoteMint;
    const pmid = await get(mid);
    if (pmid && pmid.quoteMint === inputMint) return [{ pool: pmid, side: 'buy' }, { pool: pout, side: 'buy' }];
    if (pin && pin.quoteMint === mid && pin.address !== pout.address) return [{ pool: pin, side: 'sell' }, { pool: pout, side: 'buy' }];
  }
  // two legs through the input pool's quote asset: input -> mid -> output (selling mid)
  if (pin) {
    const pmid = await get(pin.quoteMint);
    if (pmid && pmid.quoteMint === outputMint) return [{ pool: pin, side: 'sell' }, { pool: pmid, side: 'sell' }];
  }
  throw new ApiError('ROUTE_UNAVAILABLE', 'no route of at most two legs connects these assets');
}

export interface ComputedQuote {
  legs: RouteLeg[];
  inputMint: string;
  outputMint: string;
  inputAmount: bigint;
  expectedOutput: bigint;
  minimumOutput: bigint;
  priceImpactBps: number;
  intermediateMint: string | null;
  intermediateAmount: bigint | null;
  effectivePriceLamportsX18: bigint | null;
  platformFees: { mint: string; symbol: string; amount: string; lamportsEquivalent: string }[];
  platformFeeLamportsEquivalent: bigint;
  warnings: Warning[];
  side: Side;
}

function mathToApi(e: unknown): never {
  if (e instanceof MathError) {
    if (e.code === 'ZERO_AMOUNT') throw new ApiError('AMOUNT_TOO_SMALL', e.message);
    if (e.code === 'INSUFFICIENT_LIQUIDITY') throw new ApiError('INSUFFICIENT_LIQUIDITY', e.message);
    throw new ApiError('VALIDATION_FAILED', e.message);
  }
  throw e;
}

/**
 * Pure quote computation over resolved legs.
 * `lamportsPerQuoteX18(mint)` values a pool's quote asset in lamports (X18 for SOL itself).
 */
export function computeQuote(
  legs: ResolvedLeg[], amountIn: bigint, slippageBps: number, tokens: TokenLookup, lamportsPerRawX18: (mint: string) => bigint,
): ComputedQuote {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) throw new ApiError('SLIPPAGE_OUT_OF_RANGE', `slippage must be between 0 and ${MAX_SLIPPAGE_BPS} bps`);
  if (amountIn <= 0n) throw new ApiError('AMOUNT_TOO_SMALL', 'amount must be positive');
  for (const l of legs) if (l.pool.status === 'PAUSED') throw new ApiError('MARKET_PAUSED', `trading on pool ${l.pool.address} is paused`);

  let rq;
  try {
    rq = quoteRoute(legs.map((l) => ({ pool: { baseReserve: l.pool.baseReserve, quoteReserve: l.pool.quoteReserve, feeBps: l.pool.feeBps }, side: l.side })), amountIn);
  } catch (e) { mathToApi(e); }

  const warnings: Warning[] = [];
  const feeBy = new Map<string, bigint>();
  const out: RouteLeg[] = legs.map((l, i) => {
    const q = rq.legs[i]!;
    const p = l.pool;
    const inputMint = l.side === 'buy' ? p.quoteMint : p.baseMint;
    const outputMint = l.side === 'buy' ? p.baseMint : p.quoteMint;
    const real = p.quoteReserve - p.virtualQuoteReserve;
    if (l.side === 'sell' && p.quoteReserve - q.reservesAfter.quoteReserve > real) throw new ApiError('INSUFFICIENT_LIQUIDITY', `pool ${p.address} does not hold enough real liquidity for this sale`);
    feeBy.set(p.quoteMint, (feeBy.get(p.quoteMint) ?? 0n) + q.fee);
    const sym = tokens.symbol(p.baseMint);
    const realLamports = (real * lamportsPerRawX18(p.quoteMint)) / X18;
    if (realLamports < SHALLOW_LIQUIDITY_LAMPORTS) {
      warnings.push({ code: 'SHALLOW_LIQUIDITY', severity: 'warn', message: `The ${sym} pool holds little real liquidity; price impact grows quickly with size and large sells may not fill.` });
    }
    if (p.status === 'GRADUATED') {
      warnings.push({ code: 'GRADUATED_FEE', severity: 'info', message: `${sym} has graduated: the fee is ${p.feeBps} bps and the fee split differs from the bonding phase.` });
    } else {
      const after = q.reservesAfter.quoteReserve - p.virtualQuoteReserve;
      if (l.side === 'buy' && after >= p.graduationThreshold) {
        warnings.push({ code: 'GRADUATION_TRIGGER', severity: 'warn', message: `This trade would graduate the ${sym} pool. Later trades pay the graduated fee schedule.` });
      } else if (graduationProgressBps(real, p.graduationThreshold) >= NEAR_GRADUATION_BPS) {
        warnings.push({ code: 'NEAR_GRADUATION', severity: 'info', message: `The ${sym} pool is close to graduation, which changes the fee schedule.` });
      }
    }
    return {
      legIndex: i, pool: p.address, kind: p.kind, poolStatus: p.status, side: l.side, inputMint, inputSymbol: tokens.symbol(inputMint), outputMint,
      outputSymbol: tokens.symbol(outputMint), amountIn: q.amountIn.toString(), amountOut: q.amountOut.toString(), fee: q.fee.toString(), feeMint: p.quoteMint,
      feeSymbol: tokens.symbol(p.quoteMint), feeBps: p.feeBps, priceImpactBps: q.priceImpactBps, spotPriceBeforeX18: q.spotPriceBeforeX18.toString(),
      spotPriceAfterX18: q.spotPriceAfterX18.toString(), baseReserve: p.baseReserve.toString(), quoteReserve: p.quoteReserve.toString(),
    };
  });

  const inputMint = out[0]!.inputMint, outputMint = out[out.length - 1]!.outputMint;
  const impact = rq.combinedPriceImpactBps;
  if (impact >= IMPACT_DANGER_BPS) warnings.push({ code: 'HIGH_PRICE_IMPACT', severity: 'danger', message: `Combined price impact is ${(impact / 100).toFixed(2)}%. You will move the price substantially against yourself.` });
  else if (impact >= IMPACT_WARN_BPS) warnings.push({ code: 'HIGH_PRICE_IMPACT', severity: 'warn', message: `Combined price impact is ${(impact / 100).toFixed(2)}%.` });
  if (out.length === 2) warnings.push({ code: 'TWO_LEG_ROUTE', severity: 'info', message: 'This route crosses two pools atomically. Each pool has its own liquidity and price risk; slippage is enforced on the final output.' });

  let platformFeeLamports = 0n;
  const platformFees = [...feeBy].map(([mint, amount]) => {
    const eq = (amount * lamportsPerRawX18(mint)) / X18;
    platformFeeLamports += eq;
    return { mint, symbol: tokens.symbol(mint), amount: amount.toString(), lamportsEquivalent: eq.toString() };
  });

  let effective: bigint | null = null;
  if (inputMint === NATIVE_MINT && rq.amountOut > 0n) effective = (amountIn * X18) / rq.amountOut;
  else if (outputMint === NATIVE_MINT) effective = (rq.amountOut * X18) / amountIn;

  return {
    legs: out, inputMint, outputMint, inputAmount: amountIn, expectedOutput: rq.amountOut, minimumOutput: minimumOutput(rq.amountOut, slippageBps), priceImpactBps: impact,
    intermediateMint: out.length === 2 ? out[0]!.outputMint : null, intermediateAmount: out.length === 2 ? rq.legs[0]!.amountOut : null,
    effectivePriceLamportsX18: effective, platformFees, platformFeeLamportsEquivalent: platformFeeLamports, warnings,
    side: inputMint === NATIVE_MINT ? 'buy' : outputMint === NATIVE_MINT ? 'sell' : legs[legs.length - 1]!.side,
  };
}

interface StoredQuote { quote: Quote; legs: { pool: string; side: Side }[]; expiresAtMs: number; slippageBps: number }

export class QuoteService {
  private store = new Map<string, StoredQuote>();
  private lastSweep = 0;

  constructor(private ctx: AppContext) {}

  get tokens(): TokenLookup {
    const ix = this.ctx.indexer;
    return { symbol: (m) => ix.symbolOf(m), decimals: (m) => ix.decimalsOf(m) };
  }

  private assertTrading(): void {
    if (!this.ctx.config.tradingEnabled) throw new ApiError('TRADING_DISABLED', `trading is not enabled on cluster ${this.ctx.config.cluster}`);
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 5_000) return;
    this.lastSweep = now;
    // keep expired quotes for a grace period so a late request gets QUOTE_EXPIRED rather than QUOTE_NOT_FOUND
    for (const [id, q] of this.store) if (now - q.expiresAtMs > 10 * 60_000) this.store.delete(id);
    if (this.store.size > 50_000) for (const id of [...this.store.keys()].slice(0, this.store.size - 50_000)) this.store.delete(id);
  }

  /** Quote against LIVE chain pool state. */
  /** `symbols` names mints the indexer cannot know yet (e.g. a coin that the same transaction creates). */
  async compute(req: { inputMint: string; outputMint: string; amount: string; slippageBps: number }, legsOverride?: ResolvedLeg[], symbols?: Record<string, string>): Promise<ComputedQuote> {
    const { chain } = this.ctx;
    return withChain(async () => {
      if (await chain.isPaused('global')) throw new ApiError('MARKET_PAUSED', 'trading is paused globally');
      const legs = legsOverride ?? await resolveRoute(req.inputMint, req.outputMint, (m) => chain.getPoolByMint(m));
      // value quote assets in lamports from the live human-market spot price
      const prices = new Map<string, bigint>([[NATIVE_MINT, X18]]);
      for (const l of legs) {
        const qm = l.pool.quoteMint;
        if (prices.has(qm)) continue;
        const inRoute = legs.find((x) => x.pool.baseMint === qm)?.pool;
        const hp = inRoute ?? await chain.getPoolByMint(qm);
        prices.set(qm, hp ? spotPriceX18(hp) : 0n);
      }
      const tokens: TokenLookup = symbols
        ? { symbol: (m) => symbols[m] ?? this.tokens.symbol(m), decimals: (m) => this.tokens.decimals(m) }
        : this.tokens;
      return computeQuote(legs, BigInt(req.amount), req.slippageBps, tokens, (m) => prices.get(m) ?? 0n);
    });
  }

  private async relationshipWarnings(c: ComputedQuote): Promise<Warning[]> {
    const world = await this.ctx.world.get();
    const out: Warning[] = [];
    for (const mint of new Set([c.inputMint, c.outputMint])) {
      const coin = world.coins.get(mint);
      if (!coin) continue;
      const st: RelationshipStatus = coin.relationship.status;
      if (st === 'REVOKED' || st === 'EXPIRED') out.push({ code: `RELATIONSHIP_${st}`, severity: 'warn', message: `${coin.symbol}: ${coin.relationship.disclosure}` });
      else if (!coin.relationship.official) out.push({ code: 'UNOFFICIAL_RELATIONSHIP', severity: 'info', message: `${coin.symbol}: ${coin.relationship.disclosure}` });
    }
    return out;
  }

  toQuote(c: ComputedQuote, slippageBps: number, quoteSlot: number, now: number, quoteId: string, extraWarnings: Warning[] = []): Quote {
    const t = this.tokens;
    return {
      quoteId, side: c.side, inputMint: c.inputMint, inputSymbol: t.symbol(c.inputMint), inputDecimals: c.inputMint === NATIVE_MINT ? SOL_DECIMALS : t.decimals(c.inputMint),
      outputMint: c.outputMint, outputSymbol: t.symbol(c.outputMint), outputDecimals: c.outputMint === NATIVE_MINT ? SOL_DECIMALS : t.decimals(c.outputMint),
      inputAmount: c.inputAmount.toString(), expectedOutput: c.expectedOutput.toString(), minimumOutput: c.minimumOutput.toString(), slippageBps, routeLegs: c.legs,
      intermediateMint: c.intermediateMint, intermediateSymbol: c.intermediateMint ? t.symbol(c.intermediateMint) : null,
      intermediateAmount: c.intermediateAmount === null ? null : c.intermediateAmount.toString(), priceImpactBps: c.priceImpactBps,
      effectivePriceLamportsX18: c.effectivePriceLamportsX18 === null ? null : c.effectivePriceLamportsX18.toString(), platformFees: c.platformFees,
      platformFeeLamportsEquivalent: c.platformFeeLamportsEquivalent.toString(), networkFeeEstimate: NETWORK_FEE_LAMPORTS.toString(), quoteSlot,
      quotedAt: iso(now), expiresAt: iso(now + QUOTE_TTL_MS), warnings: [...c.warnings, ...extraWarnings],
    };
  }

  async quote(req: QuoteRequest): Promise<Quote> {
    const t0 = performance.now();
    try {
      this.assertTrading();
      const c = await this.compute(req);
      const now = this.ctx.clock();
      const slot = await withChain(() => this.ctx.chain.getSlot());
      const quote = this.toQuote(c, req.slippageBps, slot, now, randomId('q_'), await this.relationshipWarnings(c));
      this.sweep(now);
      this.store.set(quote.quoteId, { quote, legs: c.legs.map((l) => ({ pool: l.pool, side: l.side })), expiresAtMs: now + QUOTE_TTL_MS, slippageBps: req.slippageBps });
      this.ctx.metrics.recordQuote(performance.now() - t0);
      return quote;
    } catch (e) {
      this.ctx.metrics.recordQuoteFailure(e instanceof ApiError ? e.code : 'INTERNAL');
      throw e;
    }
  }

  /**
   * Revalidate a quote and return the unsigned, pre-simulated swap. The transaction carries the
   * QUOTED minimumOutput, and is only built if a fresh quote on current pool state still clears it.
   */
  async transaction(quoteId: string, wallet: string): Promise<UnsignedTx> {
    try {
      this.assertTrading();
      const stored = this.store.get(quoteId);
      if (!stored) throw new ApiError('QUOTE_NOT_FOUND', 'quote not found; request a new one');
      const now = this.ctx.clock();
      if (now > stored.expiresAtMs) throw new ApiError('QUOTE_EXPIRED', 'quote has expired; request a new one');
      const slot = await withChain(() => this.ctx.chain.getSlot());
      if (slot - stored.quote.quoteSlot > QUOTE_MAX_SLOT_AGE) throw new ApiError('QUOTE_EXPIRED', 'quote is too many slots old; request a new one', { quoteSlot: stored.quote.quoteSlot, slot });
      const fresh = await this.compute({ inputMint: stored.quote.inputMint, outputMint: stored.quote.outputMint, amount: stored.quote.inputAmount, slippageBps: stored.slippageBps });
      if (fresh.legs.length !== stored.legs.length || fresh.legs.some((l, i) => l.pool !== stored.legs[i]!.pool || l.side !== stored.legs[i]!.side)) {
        throw new ApiError('QUOTE_EXPIRED', 'the route changed since the quote; request a new one');
      }
      if (fresh.expectedOutput < BigInt(stored.quote.minimumOutput)) {
        throw new ApiError('QUOTE_EXPIRED', 'the price moved beyond your slippage tolerance since the quote; request a new one', { expectedOutput: fresh.expectedOutput.toString(), minimumOutput: stored.quote.minimumOutput });
      }
      const ix: Instruction = { ix: 'dbc.swap_route', args: { legs: stored.legs, amountIn: stored.quote.inputAmount, minAmountOut: stored.quote.minimumOutput } };
      return await buildUnsigned(this.ctx, wallet, [ix]);
    } catch (e) {
      this.ctx.metrics.recordQuoteFailure(e instanceof ApiError ? e.code : 'INTERNAL');
      throw e;
    }
  }
}
