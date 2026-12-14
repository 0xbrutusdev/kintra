'use client';

import { useState } from 'react';
import { Table2, PieChart } from 'lucide-react';
import { Button } from '@/components/ui';
import { bps, sol } from '@/lib/format';

export interface Slice { key: string; label: string; lamports: bigint }

/** Categorical order (validated palette, dark steps). Fixed order by entity rank in the list; folded past 6. */
const COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23'];
const OTHER = '#6a6a78';
const MAX = 6;

/** Allocation donut computed in bigint basis points; Number only for SVG geometry. */
export function Allocation({ slices }: { slices: Slice[] }) {
  const [table, setTable] = useState(false);
  const sorted = [...slices].filter((s) => s.lamports > 0n).sort((a, b) => (b.lamports > a.lamports ? 1 : b.lamports < a.lamports ? -1 : 0));
  const total = sorted.reduce((t, s) => t + s.lamports, 0n);
  if (total === 0n) return <p className="py-8 text-center text-xs text-muted">Nothing to allocate yet.</p>;

  const head = sorted.slice(0, MAX);
  const rest = sorted.slice(MAX);
  const parts = head.map((s, i) => ({ ...s, color: COLORS[i]! }));
  if (rest.length) parts.push({ key: 'other', label: `Other (${rest.length})`, lamports: rest.reduce((t, s) => t + s.lamports, 0n), color: OTHER });
  const withBps = parts.map((p) => ({ ...p, bps: Number((p.lamports * 10_000n) / total) }));

  const R = 52, r = 34, C = 60;
  let acc = 0;
  const arcs = withBps.map((p) => {
    const a0 = (acc / 10_000) * Math.PI * 2;
    acc += p.bps;
    const a1 = (acc / 10_000) * Math.PI * 2;
    return { ...p, a0, a1 };
  });
  const pt = (rad: number, a: number) => [C + rad * Math.sin(a), C - rad * Math.cos(a)] as const;
  const arcPath = (a0: number, a1: number) => {
    const gap = withBps.length > 1 ? 0.025 : 0;
    const s = a0 + gap / 2, e = Math.max(s + 0.001, a1 - gap / 2);
    if (e - s >= Math.PI * 2 - 0.01) return `M${C},${C - R} A${R},${R} 0 1 1 ${C - 0.01},${C - R} L${C - 0.01},${C - r} A${r},${r} 0 1 0 ${C},${C - r} Z`;
    const large = e - s > Math.PI ? 1 : 0;
    const [x0, y0] = pt(R, s), [x1, y1] = pt(R, e), [x2, y2] = pt(r, e), [x3, y3] = pt(r, s);
    return `M${x0},${y0} A${R},${R} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${r},${r} 0 ${large} 0 ${x3},${y3} Z`;
  };

  return (
    <div>
      <div className="mb-2 flex justify-end">
        <Button size="sm" variant="ghost" aria-pressed={table} onClick={() => setTable((t) => !t)}>
          {table ? <><PieChart className="size-3.5" aria-hidden />Chart</> : <><Table2 className="size-3.5" aria-hidden />Table</>}
        </Button>
      </div>
      {table ? (
        <table className="data-table">
          <caption className="sr-only">Allocation by value in SOL</caption>
          <thead><tr><th scope="col">Asset</th><th scope="col" className="r">Value (SOL)</th><th scope="col" className="r">Share</th></tr></thead>
          <tbody>{withBps.map((p) => <tr key={p.key}><td>{p.label}</td><td className="r num">{sol(p.lamports)}</td><td className="r num">{bps(p.bps)}</td></tr>)}</tbody>
        </table>
      ) : (
        <div className="flex flex-wrap items-center gap-5">
          <svg viewBox="0 0 120 120" width="150" height="150" role="img" aria-label={`Allocation: ${withBps.map((p) => `${p.label} ${bps(p.bps, 1)}`).join(', ')}`}>
            {arcs.map((a) => <path key={a.key} d={arcPath(a.a0, a.a1)} fill={a.color}><title>{`${a.label}: ${sol(a.lamports)} SOL (${bps(a.bps)})`}</title></path>)}
            <text x={C} y={C - 4} textAnchor="middle" fontSize="8" fill="var(--color-subtle)" letterSpacing="1">TOTAL</text>
            <text x={C} y={C + 9} textAnchor="middle" fontSize="11" className="num" fill="var(--color-fg)">{sol(total, { maxFrac: 2 })}</text>
          </svg>
          <ul className="min-w-40 flex-1 space-y-1.5 text-xs">
            {withBps.map((p) => (
              <li key={p.key} className="flex items-center gap-2">
                <span aria-hidden className="size-2.5 shrink-0 rounded-[3px]" style={{ background: p.color }} />
                <span className="truncate text-silver">{p.label}</span>
                <span className="num ml-auto text-muted">{bps(p.bps, 1)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
