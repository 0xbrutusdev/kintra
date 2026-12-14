/**
 * Small hooks and display helpers shared by the market components.
 * Accounting stays in bigint; helpers that return numbers are for display/chart coordinates only.
 */
'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { formatUnits } from '@kintra/shared';

/** Re-renders every `ms` and returns Date.now(). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Debounced copy of a value. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Returns a function that invalidates the given query-key prefixes at most once per `ms`
 * (trailing). Used to turn a busy realtime stream into a bounded refetch rate.
 */
export function useThrottledInvalidate(keys: QueryKey[], ms = 4000): () => void {
  const qc = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      for (const queryKey of keysRef.current) void qc.invalidateQueries({ queryKey });
    }, ms);
  }, [qc, ms]);
}

/** Transient per-key flash direction (row highlight on price moves). */
export function useFlashes(duration = 900) {
  const [flashes, setFlashes] = useState<Record<string, 'up' | 'down'>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((x) => clearTimeout(x));
  }, []);
  const flash = useCallback((key: string, dir: 'up' | 'down') => {
    setFlashes((f) => ({ ...f, [key]: dir }));
    const prev = timers.current.get(key);
    if (prev) clearTimeout(prev);
    timers.current.set(key, setTimeout(() => {
      timers.current.delete(key);
      setFlashes((f) => { const n = { ...f }; delete n[key]; return n; });
    }, duration));
  }, [duration]);
  return { flashes, flash };
}

/** Media query hook (false during SSR / first paint). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(query);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Reads a CSS custom property (design token) at runtime, for canvas-based charts. */
export function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/**
 * Exact decimal string of an X18 price (raw quote per raw base ×1e18) expressed per WHOLE base
 * token in WHOLE quote units — integer math only. Used for exact values in titles / screen readers.
 */
export function x18Exact(priceX18: string | bigint, baseDecimals: number, quoteDecimals: number, maxFrac = 18): string {
  const scaled = BigInt(priceX18) * 10n ** BigInt(baseDecimals);
  // scaled / 1e18 / 10^quoteDecimals
  return formatUnits(scaled, quoteDecimals + 18, maxFrac);
}

/** Absolute value of a signed raw-amount string as bigint. */
export function absRaw(s: string): bigint {
  const v = BigInt(s);
  return v < 0n ? -v : v;
}

/** Price-impact severity buckets — always rendered with a text label, never colour alone. */
export function impactLevel(bps: number): { label: string; tone: 'up' | 'neutral' | 'warn' | 'down' } {
  if (bps < 100) return { label: 'Low', tone: 'up' };
  if (bps < 300) return { label: 'Moderate', tone: 'neutral' };
  if (bps < 1000) return { label: 'High', tone: 'warn' };
  return { label: 'Severe', tone: 'down' };
}
