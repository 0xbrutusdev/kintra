/**
 * Multi-series attention history chart (inline SVG).
 *
 * - One y-axis (0–100): every series is a descriptive 0–100 component, never a price.
 * - Identity never relies on colour alone: each series has its own dash pattern, an end label
 *   and a legend entry. Palette validated for the dark surface (dataviz validator); the 4th slot
 *   sits below the all-pairs CVD floor, so it carries the extra dash encoding.
 * - Hover / keyboard (←/→, Home/End) readout, plus a data-table alternative.
 */
'use client';

import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Table2, LineChart } from 'lucide-react';
import type { AttentionHistory } from '@kintra/shared';
import { Button, cx } from '@/components/ui';
import { dateTime } from '@/lib/format';

export type SeriesKey = 'attention' | 'momentum' | 'community' | 'market' | 'composite';

export const SERIES: { key: SeriesKey; label: string; color: string; dash: string }[] = [
  { key: 'attention', label: 'Attention', color: '#338ced', dash: '' },
  { key: 'momentum', label: 'Momentum', color: '#e76624', dash: '7 4' },
  { key: 'community', label: 'Community', color: '#00a888', dash: '2 3' },
  { key: 'market', label: 'Market', color: '#9887ef', dash: '10 3 2 3' },
  { key: 'composite', label: 'Composite', color: '#c5c7d3', dash: '1 5' },
];

type Point = AttentionHistory['points'][number];

const W = 640, H = 240, PAD = { l: 34, r: 74, t: 12, b: 26 };

export function AttentionChart({ history, showComposite, caption }: { history: AttentionHistory; showComposite: boolean; caption: string }) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const [hidden, setHidden] = useState<Set<SeriesKey>>(new Set());
  const [cursor, setCursor] = useState<number | null>(null);
  const titleId = useId();
  const points = history.points;
  const hasComposite = showComposite && points.some((p) => p.composite !== null);
  const series = SERIES.filter((s) => s.key !== 'composite' || hasComposite);
  const visible = series.filter((s) => !hidden.has(s.key));

  const geo = useMemo(() => {
    const ts = points.map((p) => Date.parse(p.t));
    const t0 = Math.min(...ts), t1 = Math.max(...ts);
    const span = t1 - t0 || 1;
    const x = (i: number) => PAD.l + ((ts[i]! - t0) / span) * (W - PAD.l - PAD.r);
    const y = (v: number) => PAD.t + (1 - v / 100) * (H - PAD.t - PAD.b);
    return { ts, t0, t1, x, y };
  }, [points]);

  if (points.length < 2) {
    return <p className="rounded-md border border-dashed border-line-strong px-4 py-8 text-center text-xs text-muted">Not enough history in this window to draw a chart (insufficient data).</p>;
  }

  const val = (p: Point, k: SeriesKey) => (k === 'composite' ? p.composite : p[k]);
  const path = (k: SeriesKey) => {
    let d = '';
    let pen = false;
    points.forEach((p, i) => {
      const v = val(p, k);
      if (v === null) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${geo.x(i).toFixed(1)},${geo.y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  const nearest = (clientX: number, rect: DOMRect) => {
    const sx = ((clientX - rect.left) / rect.width) * W;
    let best = 0, bd = Infinity;
    points.forEach((_, i) => { const d = Math.abs(geo.x(i) - sx); if (d < bd) { bd = d; best = i; } });
    return best;
  };
  const onMove = (e: PointerEvent<SVGRectElement>) => setCursor(nearest(e.clientX, (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect()));
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const last = points.length - 1;
    const c = cursor ?? last;
    if (e.key === 'ArrowLeft') { setCursor(Math.max(0, c - 1)); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { setCursor(Math.min(last, c + 1)); e.preventDefault(); }
    else if (e.key === 'Home') { setCursor(0); e.preventDefault(); }
    else if (e.key === 'End') { setCursor(last); e.preventDefault(); }
    else if (e.key === 'Escape') setCursor(null);
  };

  // end labels: nudge apart so they never collide
  const ends = visible
    .map((s) => { const v = val(points[points.length - 1]!, s.key); return v === null ? null : { s, v, y: geo.y(v) }; })
    .filter((e): e is NonNullable<typeof e> => e !== null)
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i]!.y - ends[i - 1]!.y < 12) ends[i]!.y = ends[i - 1]!.y + 12;

  const active = cursor !== null ? points[cursor]! : null;
  const ticks = [0, 25, 50, 75, 100];
  const xTicks = [0, Math.floor((points.length - 1) / 2), points.length - 1];

  return (
    <figure className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Series shown" className="flex flex-wrap gap-1.5">
          {series.map((s) => {
            const on = !hidden.has(s.key);
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={on}
                onClick={() => setHidden((h) => { const n = new Set(h); if (n.has(s.key)) n.delete(s.key); else n.add(s.key); return n; })}
                className={cx('inline-flex items-center gap-1.5 rounded-xs border px-1.5 py-1 text-[11px] transition-colors', on ? 'border-line-strong text-silver' : 'border-line text-subtle line-through')}
              >
                <svg width="18" height="6" aria-hidden><line x1="0" x2="18" y1="3" y2="3" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} /></svg>
                {s.label}
              </button>
            );
          })}
        </div>
        <Button size="sm" variant="ghost" onClick={() => setView((v) => (v === 'chart' ? 'table' : 'chart'))} aria-pressed={view === 'table'}>
          {view === 'chart' ? <><Table2 className="size-3.5" aria-hidden /> Data table</> : <><LineChart className="size-3.5" aria-hidden /> Chart</>}
        </Button>
      </div>

      {view === 'chart' ? (
        <div className="relative">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="w-full touch-none select-none rounded-md focus-visible:outline-2"
            role="img"
            aria-labelledby={titleId}
            tabIndex={0}
            onKeyDown={onKey}
            onBlur={() => setCursor(null)}
          >
            <title id={titleId}>{caption}. Use left and right arrow keys to read values; a data table is available.</title>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.l} x2={W - PAD.r} y1={geo.y(t)} y2={geo.y(t)} stroke="var(--color-line)" strokeWidth="1" strokeDasharray={t === 50 ? '3 3' : undefined} />
                <text x={PAD.l - 6} y={geo.y(t)} textAnchor="end" dominantBaseline="central" className="num" fontSize="10" fill="var(--color-subtle)">{t}</text>
              </g>
            ))}
            {xTicks.map((i, n) => (
              <text key={n} x={geo.x(i)} y={H - 8} textAnchor={n === 0 ? 'start' : n === 2 ? 'end' : 'middle'} fontSize="10" fill="var(--color-subtle)">{dateTime(points[i]!.t)}</text>
            ))}
            {visible.map((s) => (
              <path key={s.key} d={path(s.key)} fill="none" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {ends.map((e) => (
              <text key={e.s.key} x={W - PAD.r + 6} y={e.y} dominantBaseline="central" fontSize="10.5" fill="var(--color-silver)">
                <tspan className="num">{e.v.toFixed(0)}</tspan> {e.s.label}
              </text>
            ))}
            {active && cursor !== null && (
              <g pointerEvents="none">
                <line x1={geo.x(cursor)} x2={geo.x(cursor)} y1={PAD.t} y2={H - PAD.b} stroke="var(--color-line-strong)" strokeWidth="1" />
                {visible.map((s) => {
                  const v = val(active, s.key);
                  return v === null ? null : <circle key={s.key} cx={geo.x(cursor)} cy={geo.y(v)} r="4" fill={s.color} stroke="var(--color-surface-1)" strokeWidth="2" />;
                })}
              </g>
            )}
            <rect x={PAD.l} y={PAD.t} width={W - PAD.l - PAD.r} height={H - PAD.t - PAD.b} fill="transparent" onPointerMove={onMove} onPointerLeave={() => setCursor(null)} />
          </svg>
          {active && cursor !== null && (
            <div
              aria-live="polite"
              className="pointer-events-none absolute top-1 z-10 min-w-40 rounded-md border border-line-strong bg-surface-2 px-2.5 py-2 text-[11px] shadow-pop"
              style={geo.x(cursor) > W / 2 ? { right: `${((W - geo.x(cursor)) / W) * 100 + 2}%` } : { left: `${(geo.x(cursor) / W) * 100 + 2}%` }}
            >
              <div className="mb-1 text-subtle">{dateTime(active.t)}</div>
              {visible.map((s) => {
                const v = val(active, s.key);
                return (
                  <div key={s.key} className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-1.5 text-muted"><svg width="12" height="4" aria-hidden><line x1="0" x2="12" y1="2" y2="2" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} /></svg>{s.label}</span>
                    <span className="num text-fg">{v === null ? '—' : v.toFixed(1)}</span>
                  </div>
                );
              })}
              <div className="mt-1 flex justify-between gap-3 border-t border-line pt-1 text-muted"><span>Confidence</span><span className="num">{Math.round(active.confidence * 100)}%</span></div>
            </div>
          )}
        </div>
      ) : (
        <div className="max-h-72 overflow-auto rounded-md border border-line">
          <table className="data-table">
            <caption className="sr-only">{caption}</caption>
            <thead className="sticky top-0 bg-surface-1">
              <tr>
                <th scope="col">Time</th>
                {series.map((s) => <th key={s.key} scope="col" className="r">{s.label}</th>)}
                <th scope="col" className="r">Confidence</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => (
                <tr key={p.t}>
                  <th scope="row" className="text-left text-xs font-normal text-muted">{dateTime(p.t)}</th>
                  {series.map((s) => { const v = val(p, s.key); return <td key={s.key} className="r num">{v === null ? '—' : v.toFixed(1)}</td>; })}
                  <td className="r num">{Math.round(p.confidence * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <figcaption className="mt-2 text-[11px] text-subtle">{caption}. Values are descriptive 0–100 scores (50 = unchanged for momentum), model {history.modelVersion}.</figcaption>
    </figure>
  );
}
