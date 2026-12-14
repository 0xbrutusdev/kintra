/**
 * Constellation preview of the top ecosystems (decorative but data-driven).
 *   <Constellation rows={EcosystemSummary[]} height={420} />
 * Each human is a star sized by ecosystem market cap (sqrt scale); satellites are linked coins —
 * filled iris = official (live scoped authorization), hollow dashed = not official.
 * Each system links to its graph. No lines are drawn between systems (that would imply a relationship).
 */
'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import type { EcosystemSummary } from '@kintra/shared';
import { Avatar } from '@/components/domain';
import { cx } from '@/components/ui';
import { hashSeed, sol } from '@/lib/format';
import { clamp, rng, solMagnitude, useReducedMotion } from './util';

const W = 860;

interface System { row: EcosystemSummary; x: number; y: number; r: number; sats: { official: boolean; a: number; ring: number }[]; dur: number }

function layout(rows: EcosystemSummary[], H: number): System[] {
  const max = Math.max(1e-9, ...rows.map((r) => solMagnitude(r.marketCapLamports)));
  const cx0 = W / 2, cy0 = H / 2;
  const placed: System[] = [];
  rows.forEach((row, i) => {
    const h = hashSeed(row.human.id);
    const r = clamp(14 + 26 * Math.sqrt(solMagnitude(row.marketCapLamports) / max), 14, 40);
    // golden-angle spiral, then nudge to avoid overlaps
    const ga = 2.39996323;
    let rad = i === 0 ? 0 : 60 + Math.sqrt(i) * (Math.min(W, H * 1.9) / 6.2);
    let ang = i * ga + (h % 100) / 200;
    let x = cx0, y = cy0;
    for (let tries = 0; tries < 40; tries++) {
      x = clamp(cx0 + Math.cos(ang) * rad * 1.55, 70, W - 70);
      y = clamp(cy0 + Math.sin(ang) * rad * 0.82, 60, H - 56);
      if (placed.every((p) => Math.hypot(p.x - x, p.y - y) > p.r + r + 62)) break;
      ang += 0.37; rad += 6;
    }
    const n = Math.min(14, row.coinCount);
    const off = Math.min(n, row.officialCoinCount);
    const rand = rng(h);
    const sats = Array.from({ length: n }, (_, k) => ({ official: k < off, a: (k / Math.max(1, n)) * Math.PI * 2 + rand() * 0.4, ring: k % 2 }));
    placed.push({ row, x, y, r, sats, dur: 60 + (h % 50) });
  });
  return placed;
}

export function Constellation({ rows, height = 420, className, limit = 9 }: { rows: EcosystemSummary[]; height?: number; className?: string; limit?: number }) {
  const reduced = useReducedMotion();
  const top = rows.slice(0, limit);
  const systems = useMemo(() => layout(rows.slice(0, limit), height), [rows, limit, height]);
  const stars = useMemo(() => {
    const rand = rng(7);
    return Array.from({ length: 90 }, () => ({ x: rand() * W, y: rand() * height, r: rand() * 0.9 + 0.2, o: rand() * 0.5 + 0.1 }));
  }, [height]);

  return (
    <figure className={cx('relative overflow-hidden rounded-lg', className)}>
      <svg viewBox={`0 0 ${W} ${height}`} className="block h-auto w-full" role="group" aria-label={`Constellation of the top ${top.length} human ecosystems`}>
        <defs>
          <radialGradient id="cst-glow"><stop offset="0" stopColor="var(--color-iris)" stopOpacity="0.28" /><stop offset="1" stopColor="var(--color-iris)" stopOpacity="0" /></radialGradient>
        </defs>
        <g aria-hidden>
          {stars.map((s, i) => <circle key={i} cx={s.x} cy={s.y} r={s.r} fill="var(--color-silver)" opacity={s.o} />)}
        </g>
        {systems.map((s) => {
          const o1 = s.r + 13, o2 = s.r + 25;
          const label = `${s.row.human.displayName}: rank ${s.row.rank}, ${s.row.coinCount} linked coins (${s.row.officialCoinCount} official), ${sol(s.row.marketCapLamports)} SOL ecosystem market cap. Open ecosystem graph.`;
          return (
            <Link key={s.row.human.id} href={`/ecosystems/${s.row.human.slug}`} aria-label={label} className="group outline-none [&:focus-visible_.focus-ring]:opacity-100">
              <circle cx={s.x} cy={s.y} r={o2 + 26} fill="url(#cst-glow)" className="opacity-60 transition-opacity group-hover:opacity-100" />
              <circle cx={s.x} cy={s.y} r={o1} fill="none" stroke="var(--color-silver)" strokeOpacity="0.14" />
              <circle cx={s.x} cy={s.y} r={o2} fill="none" stroke="var(--color-silver)" strokeOpacity="0.08" strokeDasharray="2 4" />
              <circle className="focus-ring opacity-0 transition-opacity" cx={s.x} cy={s.y} r={o2 + 8} fill="none" stroke="var(--color-iris-strong)" strokeWidth="2" />
              <g>
                {s.sats.map((p, k) => {
                  const rr = p.ring ? o2 : o1;
                  const x = s.x + Math.cos(p.a) * rr, y = s.y + Math.sin(p.a) * rr;
                  return p.official
                    ? <circle key={k} cx={x} cy={y} r={3.4} fill="var(--color-iris-strong)" />
                    : <circle key={k} cx={x} cy={y} r={2.8} fill="var(--color-ink)" stroke="var(--color-muted)" strokeWidth="1" strokeDasharray="1.5 1.5" />;
                })}
                {!reduced && <animateTransform attributeName="transform" type="rotate" from={`0 ${s.x} ${s.y}`} to={`360 ${s.x} ${s.y}`} dur={`${s.dur}s`} repeatCount="indefinite" />}
              </g>
              <g transform={`translate(${s.x - s.r} ${s.y - s.r})`}>
                <Avatar seed={s.row.human.avatarSeed} name={s.row.human.displayName} size={s.r * 2} />
              </g>
              <text x={s.x} y={s.y + o2 + 18} textAnchor="middle" fontFamily="var(--font-display)" fontSize="16" fill="var(--color-fg)" className="transition-colors group-hover:fill-[var(--color-iris-strong)]">
                {s.row.human.displayName}
              </text>
              <text x={s.x} y={s.y + o2 + 32} textAnchor="middle" fontFamily="var(--font-mono)" fontSize="9.5" fill="var(--color-subtle)">
                #{s.row.rank} · {s.row.coinCount} coins · {s.row.officialCoinCount} official
              </text>
            </Link>
          );
        })}
      </svg>
      <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-2.5 pt-1 text-[10.5px] text-subtle">
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="3.4" fill="var(--color-iris-strong)" /></svg>Official coin</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="3" fill="none" stroke="var(--color-muted)" strokeDasharray="1.5 1.5" /></svg>Not official</span>
        <span>Star size: ecosystem market cap</span>
      </figcaption>
    </figure>
  );
}
