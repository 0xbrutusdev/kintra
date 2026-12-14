import { createHash, randomBytes } from 'node:crypto';

export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

/** Canonical JSON (sorted keys, bigint as string) — used for hashes and idempotency body comparison. */
export function canonicalJson(v: unknown): string {
  if (typeof v === 'bigint') return JSON.stringify(v.toString());
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

/** JSON-safe deep copy with bigints rendered as strings. */
export function jsonSafe<T>(v: T): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));
}

export const iso = (d: Date | number) => new Date(d).toISOString();
export const big = (v: string | number | bigint | null | undefined) => BigInt(v ?? 0);
export const bmax = (a: bigint, b: bigint) => (a > b ? a : b);
export const bmin = (a: bigint, b: bigint) => (a < b ? a : b);
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Opaque offset cursor for bounded pagination. */
export function encodeCursor(v: number | string): string {
  return Buffer.from(String(v)).toString('base64url');
}
export function decodeCursor(c: string | undefined): string | null {
  if (!c) return null;
  try {
    const s = Buffer.from(c, 'base64url').toString();
    return /^[\w#:.|-]{1,300}$/.test(s) ? s : null;
  } catch {
    return null;
  }
}
export function pageOf<T>(items: T[], cursor: string | undefined, limit: number | undefined, def = 20): { items: T[]; nextCursor: string | null } {
  const off = Math.max(0, Number(decodeCursor(cursor) ?? 0) || 0);
  const n = Math.min(100, Math.max(1, limit ?? def));
  const slice = items.slice(off, off + n);
  return { items: slice, nextCursor: off + n < items.length ? encodeCursor(off + n) : null };
}

/** Deterministic PRNG (mulberry32) seeded from a string. */
export function rng(seed: string): () => number {
  let a = parseInt(sha256Hex(seed).slice(0, 8), 16) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Deterministic hash of a string to [0, 1). */
export const hash01 = (s: string) => parseInt(sha256Hex(s).slice(0, 8), 16) / 4294967296;

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i]!;
}
