/**
 * Attention (spec 10): four components shown SEPARATELY with confidence/coverage, plus a small
 * history chart. Descriptive only — never a price signal.
 *   <AttentionPanel humanId attention={AttentionBrief | null} />
 */
'use client';

import { useMemo, useState } from 'react';
import { METRICS, type AttentionBrief, type AttentionHistory } from '@kintra/shared';
import { useApi } from '@/lib/api';
import { dateTime, timeAgo } from '@/lib/format';
import { SimulatedTag } from '@/components/domain';
import { cx, Empty, InfoPopover, Segmented, Skeleton } from '@/components/ui';

type Key = 'attention' | 'momentum' | 'community' | 'market';
/** colour + dash pattern, so series are distinguishable without colour */
const SERIES: { key: Key; color: string; dash?: string; marker: 'circle' | 'square' | 'diamond' | 'triangle' }[] = [
  { key: 'attention', color: 'var(--color-iris-strong)', marker: 'circle' },
  { key: 'momentum', color: 'var(--color-info)', dash: '5 3', marker: 'square' },
  { key: 'community', color: 'var(--color-silver)', dash: '1.5 3', marker: 'diamond' },
  { key: 'market', color: 'var(--color-warn)', dash: '8 3 2 3', marker: 'triangle' },
];

function Marker({ kind, x, y, color }: { kind: string; x: number; y: number; color: string }) {
  if (kind === 'square') return <rect x={x - 2.5} y={y - 2.5} width={5} height={5} fill={color} />;
  if (kind === 'diamond') return <path d={`M${x} ${y - 3.2}L${x + 3.2} ${y}L${x} ${y + 3.2}L${x - 3.2} ${y}Z`} fill={color} />;
  if (kind === 'triangle') return <path d={`M${x} ${y - 3.2}L${x + 3.2} ${y + 2.6}L${x - 3.2} ${y + 2.6}Z`} fill={color} />;
  return <circle cx={x} cy={y} r={2.8} fill={color} />;
}

function Component({ k, value, simulated }: { k: Key; value: number; simulated: boolean }) {
  const d = METRICS[k];
  const s = SERIES.find((x) => x.key === k)!;
  return (
    <div className="panel-raised p-3">
      <div className="eyebrow flex items-center gap-1.5">
        <svg width="18" height="8" aria-hidden><line x1="0" y1="4" x2="18" y2="4" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} /></svg>
        {d.label}
        <InfoPopover label={`Definition: ${d.label}`}>
          <p className="mb-1 font-semibold text-fg">{d.label}</p><p>{d.definition}</p>
          <p className="mt-2 text-subtle">Source: {d.source} · Window: {d.window}</p>
        </InfoPopover>
      </div>
      <div className="mt-1.5 flex items-baseline gap-1"><span className="num text-2xl text-fg">{Math.round(value)}</span><span className="text-[11px] text-subtle">/ 100</span></div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-4" aria-hidden><div className="h-full rounded-full" style={{ width: `${value}%`, background: s.color }} /></div>
      {simulated && k === 'attention' && <SimulatedTag className="mt-2" />}
    </div>
  );
}

function HistoryChart({ data }: { data: AttentionHistory }) {
  const W = 640, H = 180, P = { l: 28, r: 10, t: 10, b: 22 };
  const pts = data.points;
  const [hover, setHover] = useState<number | null>(null);
  const t0 = pts.length ? Date.parse(pts[0]!.t) : 0;
  const t1 = pts.length ? Date.parse(pts[pts.length - 1]!.t) : 1;
  const x = (t: string) => P.l + ((Date.parse(t) - t0) / Math.max(1, t1 - t0)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - v / 100) * (H - P.t - P.b);
  const paths = useMemo(() => SERIES.map((s) => ({ ...s, d: pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p[s.key]).toFixed(1)}`).join(' ') })), [pts]); // eslint-disable-line react-hooks/exhaustive-deps
  if (pts.length < 2) return <Empty title="Not enough history yet">History appears after a few attention snapshots.</Empty>;
  const hp = hover != null ? pts[hover] : null;

  function onMove(e: React.PointerEvent<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0, bd = Infinity;
    pts.forEach((p, i) => { const d = Math.abs(x(p.t) - px); if (d < bd) { bd = d; best = i; } });
    setHover(best);
  }

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full touch-none" role="img" aria-label={`Attention component history, ${data.window}. Latest values: ${SERIES.map((s) => `${s.key} ${Math.round(pts[pts.length - 1]![s.key])}`).join(', ')}.`}
        onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={v}>
            <line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="var(--color-line)" strokeDasharray={v === 50 ? '3 3' : undefined} />
            <text x={P.l - 6} y={y(v)} textAnchor="end" dominantBaseline="central" fontSize="9" fill="var(--color-subtle)" fontFamily="var(--font-mono)">{v}</text>
          </g>
        ))}
        <text x={P.l} y={H - 6} fontSize="9" fill="var(--color-subtle)">{dateTime(pts[0]!.t)}</text>
        <text x={W - P.r} y={H - 6} fontSize="9" fill="var(--color-subtle)" textAnchor="end">{dateTime(pts[pts.length - 1]!.t)}</text>
        {paths.map((s) => <path key={s.key} d={s.d} fill="none" stroke={s.color} strokeWidth={s.key === 'attention' ? 2 : 1.4} strokeDasharray={s.dash} strokeLinejoin="round" />)}
        {paths.map((s) => { const last = pts[pts.length - 1]!; return <Marker key={s.key} kind={s.marker} x={x(last.t)} y={y(last[s.key])} color={s.color} />; })}
        {hp && (
          <g>
            <line x1={x(hp.t)} x2={x(hp.t)} y1={P.t} y2={H - P.b} stroke="var(--color-line-strong)" />
            {SERIES.map((s) => <Marker key={s.key} kind={s.marker} x={x(hp.t)} y={y(hp[s.key])} color={s.color} />)}
          </g>
        )}
      </svg>
      {hp && (
        <div className="pointer-events-none absolute right-2 top-2 rounded-sm border border-line-strong bg-surface-3/95 px-2.5 py-1.5 text-[11px] shadow-pop">
          <div className="text-subtle">{dateTime(hp.t)}</div>
          {SERIES.map((s) => <div key={s.key} className="flex justify-between gap-4"><span className="capitalize text-muted">{s.key}</span><span className="num text-fg">{hp[s.key].toFixed(1)}</span></div>)}
          <div className="flex justify-between gap-4"><span className="text-muted">confidence</span><span className="num">{Math.round(hp.confidence * 100)}%</span></div>
        </div>
      )}
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
        {SERIES.map((s) => (
          <li key={s.key} className="inline-flex items-center gap-1.5">
            <svg width="22" height="8" aria-hidden><line x1="0" y1="4" x2="22" y2="4" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} /><Marker kind={s.marker} x={11} y={4} color={s.color} /></svg>
            <span className="capitalize">{s.key}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AttentionPanel({ humanId, attention }: { humanId: string; attention: AttentionBrief | null }) {
  const [win, setWin] = useState<'24h' | '7d' | '30d'>('7d');
  const hist = useApi('attentionHistory', { params: { humanId }, query: { window: win } }, { enabled: !!humanId });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
        <span className="rounded-xs border border-line bg-surface-2 px-1.5 py-0.5 text-[10.5px] uppercase tracking-[0.1em] text-silver">Descriptive, not a price signal</span>
        {attention?.simulated && <SimulatedTag>Includes simulated sources</SimulatedTag>}
        {attention && (
          <>
            <span>Confidence <span className="num text-fg">{Math.round(attention.confidence * 100)}%</span></span>
            <span>Coverage <span className="num text-fg">{Math.round(attention.coverage * 100)}%</span></span>
            <span className="text-subtle">model <span className="num">{attention.modelVersion}</span> · {timeAgo(attention.capturedAt)}</span>
          </>
        )}
      </div>
      {attention ? (
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
          {SERIES.map((s) => <Component key={s.key} k={s.key} value={attention[s.key]} simulated={attention.simulated} />)}
        </div>
      ) : <p className="text-xs text-muted">No attention snapshot yet for this human.</p>}
      {attention && attention.confidence < 0.5 && (
        <p className="text-[11px] text-warn">Low confidence: several expected sources were missing or stale for this snapshot.</p>
      )}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="eyebrow">History</span>
          <Segmented label="Attention history window" size="sm" value={win} onChange={setWin} options={[{ value: '24h', label: '24h' }, { value: '7d', label: '7d' }, { value: '30d', label: '30d' }]} />
        </div>
        <div className={cx(hist.isFetching && 'opacity-70 transition-opacity')}>
          {hist.data ? <HistoryChart data={hist.data} /> : hist.isError ? <p className="py-6 text-center text-xs text-muted">History unavailable: {hist.error.message}</p> : <Skeleton className="h-[180px]" />}
        </div>
      </div>
    </div>
  );
}
