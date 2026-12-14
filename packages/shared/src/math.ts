/**
 * Integer-safe market math. Everything here is bigint on raw units — no floating point
 * touches accounting (spec 08 §2). The same functions are used by the simulated cluster
 * (execution), the API (quotes) and the web app (previews), so a quote and its execution
 * can never disagree because of a reimplementation.
 */
import { BPS_DENOMINATOR, X18, DUST_ROLE, type FeeSplit, type RewardRole } from './constants';

export type Side = 'buy' | 'sell';

/** Constant-product reserves. `quoteReserve` INCLUDES the virtual reserve. */
export interface PoolReserves {
  baseReserve: bigint;
  quoteReserve: bigint;
  feeBps: number;
}

export interface LegQuote {
  side: Side;
  amountIn: bigint;
  amountOut: bigint;
  /** Fee, always denominated in the pool's quote asset. */
  fee: bigint;
  priceImpactBps: number;
  spotPriceBeforeX18: bigint;
  spotPriceAfterX18: bigint;
  reservesAfter: { baseReserve: bigint; quoteReserve: bigint };
}

export class MathError extends Error {
  constructor(public code: 'ZERO_AMOUNT' | 'INSUFFICIENT_LIQUIDITY' | 'INVALID_INPUT', message: string) {
    super(message);
  }
}

export function mulDiv(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) throw new MathError('INVALID_INPUT', 'division by zero');
  return (a * b) / d;
}

/** Quote-asset raw units per base raw unit, scaled by 1e18. */
export function spotPriceX18(p: { baseReserve: bigint; quoteReserve: bigint }): bigint {
  if (p.baseReserve <= 0n) throw new MathError('INSUFFICIENT_LIQUIDITY', 'empty base reserve');
  return (p.quoteReserve * X18) / p.baseReserve;
}

function assertPool(p: PoolReserves) {
  if (p.baseReserve <= 0n || p.quoteReserve <= 0n) throw new MathError('INSUFFICIENT_LIQUIDITY', 'pool has no liquidity');
  if (!Number.isInteger(p.feeBps) || p.feeBps < 0 || p.feeBps >= 10_000) throw new MathError('INVALID_INPUT', 'bad feeBps');
}

/** Buy: quote asset in -> base token out. Fee is taken from the input, floor-rounded. */
export function quoteBuy(p: PoolReserves, quoteIn: bigint): LegQuote {
  assertPool(p);
  if (quoteIn <= 0n) throw new MathError('ZERO_AMOUNT', 'amount must be positive');
  const fee = (quoteIn * BigInt(p.feeBps)) / BPS_DENOMINATOR;
  const netIn = quoteIn - fee;
  if (netIn <= 0n) throw new MathError('ZERO_AMOUNT', 'amount too small after fee');
  const amountOut = (p.baseReserve * netIn) / (p.quoteReserve + netIn);
  if (amountOut <= 0n) throw new MathError('ZERO_AMOUNT', 'output rounds to zero');
  if (amountOut >= p.baseReserve) throw new MathError('INSUFFICIENT_LIQUIDITY', 'not enough base liquidity');
  const reservesAfter = { baseReserve: p.baseReserve - amountOut, quoteReserve: p.quoteReserve + netIn };
  return {
    side: 'buy',
    amountIn: quoteIn,
    amountOut,
    fee,
    priceImpactBps: Number((netIn * BPS_DENOMINATOR) / (p.quoteReserve + netIn)),
    spotPriceBeforeX18: spotPriceX18(p),
    spotPriceAfterX18: spotPriceX18(reservesAfter),
    reservesAfter,
  };
}

/** Sell: base token in -> quote asset out. Fee is taken from the output, floor-rounded. */
export function quoteSell(p: PoolReserves, baseIn: bigint): LegQuote {
  assertPool(p);
  if (baseIn <= 0n) throw new MathError('ZERO_AMOUNT', 'amount must be positive');
  const gross = (p.quoteReserve * baseIn) / (p.baseReserve + baseIn);
  const fee = (gross * BigInt(p.feeBps)) / BPS_DENOMINATOR;
  const amountOut = gross - fee;
  if (amountOut <= 0n) throw new MathError('ZERO_AMOUNT', 'output rounds to zero');
  const reservesAfter = { baseReserve: p.baseReserve + baseIn, quoteReserve: p.quoteReserve - gross };
  return {
    side: 'sell',
    amountIn: baseIn,
    amountOut,
    fee,
    priceImpactBps: Number((baseIn * BPS_DENOMINATOR) / (p.baseReserve + baseIn)),
    spotPriceBeforeX18: spotPriceX18(p),
    spotPriceAfterX18: spotPriceX18(reservesAfter),
    reservesAfter,
  };
}

export function quoteLeg(p: PoolReserves, side: Side, amountIn: bigint): LegQuote {
  return side === 'buy' ? quoteBuy(p, amountIn) : quoteSell(p, amountIn);
}

export interface RouteQuote {
  legs: LegQuote[];
  amountIn: bigint;
  amountOut: bigint;
  /** 1 - Π(1 - impact_i), in bps. */
  combinedPriceImpactBps: number;
}

/** Quote a 1- or 2-leg exact-in route. The output of leg N is the full input of leg N+1. */
export function quoteRoute(legs: { pool: PoolReserves; side: Side }[], amountIn: bigint): RouteQuote {
  if (legs.length < 1 || legs.length > 2) throw new MathError('INVALID_INPUT', 'route must have 1 or 2 legs');
  const out: LegQuote[] = [];
  let amt = amountIn;
  let keep = BPS_DENOMINATOR;
  for (const leg of legs) {
    const q = quoteLeg(leg.pool, leg.side, amt);
    out.push(q);
    amt = q.amountOut;
    keep = (keep * (BPS_DENOMINATOR - BigInt(q.priceImpactBps))) / BPS_DENOMINATOR;
  }
  return { legs: out, amountIn, amountOut: amt, combinedPriceImpactBps: Number(BPS_DENOMINATOR - keep) };
}

/** Minimum acceptable output for a slippage tolerance, floor-rounded. */
export function minimumOutput(expectedOut: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) throw new MathError('INVALID_INPUT', 'bad slippage');
  return (expectedOut * (BPS_DENOMINATOR - BigInt(slippageBps))) / BPS_DENOMINATOR;
}

/**
 * Split a fee between recipients. Each share is floor-rounded; the remaining dust goes to
 * DUST_ROLE. Invariant: the returned amounts sum to exactly `fee`.
 */
export function splitFee(fee: bigint, split: FeeSplit): { role: RewardRole; amount: bigint }[] {
  const total = split.reduce((s, r) => s + r.bps, 0);
  if (total !== 10_000) throw new MathError('INVALID_INPUT', `fee split sums to ${total}, expected 10000`);
  if (!split.some((r) => r.role === DUST_ROLE)) throw new MathError('INVALID_INPUT', 'split has no dust recipient');
  const parts = split.map((r) => ({ role: r.role, amount: (fee * BigInt(r.bps)) / BPS_DENOMINATOR }));
  const dust = fee - parts.reduce((s, r) => s + r.amount, 0n);
  parts.find((r) => r.role === DUST_ROLE)!.amount += dust;
  return parts;
}

/** Bonding progress toward graduation in bps (capped at 10_000). */
export function graduationProgressBps(realQuoteReserve: bigint, threshold: bigint): number {
  if (threshold <= 0n) return 0;
  const v = (realQuoteReserve * BPS_DENOMINATOR) / threshold;
  return Number(v > BPS_DENOMINATOR ? BPS_DENOMINATOR : v < 0n ? 0n : v);
}

/** Compose two X18 prices (coin priced in human tokens × human token priced in lamports). */
export function composePriceX18(aX18: bigint, bX18: bigint): bigint {
  return (aX18 * bX18) / X18;
}

/** Signed change between two values in bps of `from`. Returns 0 when `from` is 0. */
export function changeBps(from: bigint, to: bigint): number {
  if (from === 0n) return 0;
  return Number(((to - from) * BPS_DENOMINATOR) / from);
}

// ---------- unit conversion / formatting (display boundary) ----------

/** Parse a human decimal string ("1.5") into raw units. Rejects excess precision instead of rounding. */
export function parseUnits(value: string, decimals: number): bigint {
  const v = value.trim();
  if (!/^\d*\.?\d*$/.test(v) || v === '' || v === '.') throw new MathError('INVALID_INPUT', 'not a decimal number');
  const [whole = '0', frac = ''] = v.split('.');
  if (frac.length > decimals) throw new MathError('INVALID_INPUT', `too many decimal places (max ${decimals})`);
  return BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}

/** Exact decimal string for a raw amount; trims trailing zeros. `maxFrac` truncates (never rounds up). */
export function formatUnits(raw: bigint | string, decimals: number, maxFrac?: number): string {
  let v = BigInt(raw);
  const neg = v < 0n;
  if (neg) v = -v;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  let frac = (v % base).toString().padStart(decimals, '0');
  if (maxFrac !== undefined) frac = frac.slice(0, maxFrac);
  frac = frac.replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}

/** X18 fixed point -> JS number. DISPLAY / CHARTING ONLY. Never feed the result back into accounting. */
export function x18ToNumber(x: bigint | string): number {
  const v = BigInt(x);
  const whole = v / X18;
  const frac = v % X18;
  return Number(whole) + Number(frac) / 1e18;
}

/**
 * Price of one WHOLE base token expressed in WHOLE quote units, as a display number.
 * priceX18 is raw-quote-per-raw-base, so adjust by the decimals difference.
 */
export function priceX18ToDisplay(priceX18: bigint | string, baseDecimals: number, quoteDecimals: number): number {
  return x18ToNumber(priceX18) * 10 ** (baseDecimals - quoteDecimals);
}
