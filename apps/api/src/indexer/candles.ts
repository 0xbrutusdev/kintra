/** Candle bucketing — pure functions so they can be unit-tested without a database. */
import { CANDLE_INTERVALS, CANDLE_INTERVAL_SECONDS, type CandleInterval } from '@kintra/shared';

export type Denom = 'SOL' | 'QUOTE';

export interface CandleAgg {
  mint: string;
  interval: CandleInterval;
  denom: Denom;
  /** bucket start, unix seconds */
  t: number;
  o: bigint;
  h: bigint;
  l: bigint;
  c: bigint;
  /** lamports */
  v: bigint;
  n: number;
}

export function bucketStart(unixSec: number, interval: CandleInterval): number {
  const s = CANDLE_INTERVAL_SECONDS[interval];
  return Math.floor(unixSec / s) * s;
}

export const candleKey = (mint: string, interval: string, denom: string, t: number) => `${mint}|${interval}|${denom}|${t}`;

/**
 * Fold one price observation into the per-batch accumulator, for every interval.
 * `open` is the price immediately before the trade: it seeds `o` when the bucket is new and ALWAYS
 * takes part in high/low, so the result is the same however the ledger is split into batches
 * (live indexing and a full replay must build identical candles).
 */
export function accumulateCandles(
  acc: Map<string, CandleAgg>,
  p: { mint: string; denom: Denom; blockTimeMs: number; open: bigint; close: bigint; volumeLamports: bigint },
): void {
  const sec = Math.floor(p.blockTimeMs / 1000);
  for (const interval of CANDLE_INTERVALS) {
    const t = bucketStart(sec, interval);
    const key = candleKey(p.mint, interval, p.denom, t);
    const cur = acc.get(key);
    if (!cur) {
      acc.set(key, {
        mint: p.mint, interval, denom: p.denom, t,
        o: p.open, h: p.open > p.close ? p.open : p.close, l: p.open < p.close ? p.open : p.close, c: p.close, v: p.volumeLamports, n: 1,
      });
    } else {
      for (const v of [p.open, p.close]) {
        if (v > cur.h) cur.h = v;
        if (v < cur.l) cur.l = v;
      }
      cur.c = p.close;
      cur.v += p.volumeLamports;
      cur.n += 1;
    }
  }
}
