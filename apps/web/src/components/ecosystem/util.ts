'use client';

import { useEffect, useState } from 'react';

/**
 * True when the OS asks for reduced motion OR the in-app toggle set html[data-motion="reduced"].
 * Used to skip JS-driven / SMIL animation that the global CSS rule cannot stop.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const read = () => setReduced(mq.matches || document.documentElement.dataset.motion === 'reduced');
    read();
    mq.addEventListener('change', read);
    const mo = new MutationObserver(read);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    return () => { mq.removeEventListener('change', read); mo.disconnect(); };
  }, []);
  return reduced;
}

/**
 * Lamports -> approximate SOL as a JS number. ONLY for visual scales (node radius, bar width),
 * never for displayed amounts or arithmetic on money.
 */
export function solMagnitude(lamports: string): number {
  try { return Number(BigInt(lamports) / 1_000_000n) / 1000; } catch { return 0; }
}

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Deterministic PRNG for decorative layouts. */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return (s >>> 0) / 4294967296; };
}
