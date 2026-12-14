/**
 * Display formatting. Inputs are raw integer strings / X18 strings from the API.
 * Amount formatting stays in bigint until the final string; `Number` is only used for
 * compact magnitudes (K/M/B), percentages and chart coordinates — never fed back into math.
 */
import { formatUnits, priceX18ToDisplay, SOL_DECIMALS, TOKEN_DECIMALS, NATIVE_MINT } from '@kintra/shared';

const SUBSCRIPT = '₀₁₂₃₄₅₆₇₈₉';
const sub = (n: number) => String(n).split('').map((d) => SUBSCRIPT[Number(d)]).join('');

/** 1234567.891 -> "1.23M". */
export function compact(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(digits)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(digits)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(digits)}K`;
  return n.toFixed(a >= 100 ? 1 : digits);
}

/** Small-number aware: 0.0000001234 -> "0.0₆1234" (subscript = count of zeros after the point). */
export function smallNumber(n: number, sig = 4): string {
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '0';
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (a >= 1000) return sign + compact(a);
  if (a >= 1) return sign + a.toFixed(a >= 100 ? 2 : 3);
  if (a >= 0.001) return sign + a.toPrecision(sig).replace(/\.?0+$/, '');
  const exp = Math.floor(Math.log10(a));
  const zeros = -exp - 1;
  const digits = Math.round(a * 10 ** (zeros + sig)).toString().replace(/0+$/, '') || '0';
  return `${sign}0.0${sub(zeros)}${digits}`;
}

/** Raw token/SOL amount -> readable string with grouping; exact for small values, compact for large. */
export function amount(raw: string | bigint, decimals: number, opts: { compact?: boolean; maxFrac?: number } = {}): string {
  const v = BigInt(raw);
  const whole = v / 10n ** BigInt(decimals);
  if (opts.compact !== false && (whole >= 100_000n || whole <= -100_000n)) return compact(Number(whole) + Number(v % 10n ** BigInt(decimals)) / 10 ** decimals);
  const s = formatUnits(v, decimals, opts.maxFrac ?? (whole === 0n ? Math.min(decimals, 6) : 2));
  const [w, f] = s.split('.');
  const grouped = w!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return f ? `${grouped}.${f}` : grouped;
}

export const sol = (lamports: string | bigint, opts?: { compact?: boolean; maxFrac?: number }) => amount(lamports, SOL_DECIMALS, { maxFrac: 4, ...opts });
export const tokens = (raw: string | bigint, opts?: { compact?: boolean; maxFrac?: number }) => amount(raw, TOKEN_DECIMALS, opts);
export const decimalsOf = (mint: string) => (mint === NATIVE_MINT ? SOL_DECIMALS : TOKEN_DECIMALS);

/** Effective SOL price of one whole token from a lamports-per-raw-token X18 price. */
export function priceSol(priceLamportsX18: string | bigint): string {
  return smallNumber(priceX18ToDisplay(priceLamportsX18, TOKEN_DECIMALS, SOL_DECIMALS));
}
/** Price of one whole token in whole quote tokens (both 6 decimals) from an X18 price. */
export function priceQuote(priceX18: string | bigint, quoteDecimals = TOKEN_DECIMALS): string {
  return smallNumber(priceX18ToDisplay(priceX18, TOKEN_DECIMALS, quoteDecimals));
}

export function bps(v: number, digits = 2): string {
  return `${(v / 100).toFixed(digits)}%`;
}
export function signedBps(v: number, digits = 2): string {
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) / 100).toFixed(digits)}%`;
}
export const direction = (v: number): 'up' | 'down' | 'flat' => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');

export function shortKey(k: string | null | undefined, n = 4): string {
  if (!k) return '—';
  return k.length <= n * 2 + 1 ? k : `${k.slice(0, n)}…${k.slice(-n)}`;
}

export function timeAgo(iso: string | number | Date, now = Date.now()): string {
  const t = typeof iso === 'string' ? Date.parse(iso) : +iso;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function dateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
export function dateOnly(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Deterministic 32-bit hash for generative visuals (avatars, token glyphs). */
export function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
