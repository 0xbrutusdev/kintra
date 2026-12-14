'use client';

import { ArrowDownRight, ArrowUpRight, Minus, TriangleAlert } from 'lucide-react';
import { METRICS } from '@kintra/shared';
import { Badge, cx, InfoPopover, Tip } from '@/components/ui';

export type ComponentKey = 'attention' | 'momentum' | 'community' | 'market';
export const COMPONENT_KEYS: ComponentKey[] = ['attention', 'momentum', 'community', 'market'];

/** Below this share of fresh sources a snapshot is flagged as low confidence. */
export const LOW_CONFIDENCE = 0.5;

export const DISCLAIMER =
  'Pulse describes public interest and platform activity. It is not a prediction, a recommendation or a price signal, and it never changes pool prices, fees or execution.';

/** Horizontal 0–100 value bar with the number beside it (value is never conveyed by length alone). */
export function ScoreBar({ value, label, emphasis, className }: { value: number | null; label: string; emphasis?: boolean; className?: string }) {
  if (value === null) return <NoData />;
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={cx('flex items-center gap-2', className)}>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)} className={cx('h-1.5 flex-1 overflow-hidden rounded-full bg-surface-4', emphasis ? 'min-w-20' : 'min-w-10')}>
        <div className={cx('h-full rounded-full', emphasis ? 'bg-iris' : 'bg-silver/50')} style={{ width: `${v}%` }} />
      </div>
      <span className={cx('num w-9 text-right', emphasis ? 'text-fg' : 'text-muted')}>{v.toFixed(1)}</span>
    </div>
  );
}

export function NoData({ what = 'Insufficient data' }: { what?: string }) {
  return (
    <Tip content={`${what}: not enough history or source coverage to compute this value.`}>
      <span tabIndex={0} className="num cursor-help text-subtle" aria-label={what}>—</span>
    </Tip>
  );
}

/** Signed change in score points. null → "—" with an "insufficient data" tooltip. */
export function PointsChange({ value, className }: { value: number | null | undefined; className?: string }) {
  if (value === null || value === undefined) return <NoData />;
  const Icon = value > 0 ? ArrowUpRight : value < 0 ? ArrowDownRight : Minus;
  return (
    <span className={cx('num inline-flex items-center gap-0.5', value > 0 ? 'text-silver' : value < 0 ? 'text-muted' : 'text-subtle', className)} aria-label={`${value > 0 ? 'up' : value < 0 ? 'down' : 'unchanged'} ${Math.abs(value).toFixed(1)} points`}>
      <Icon className="size-3" aria-hidden />
      {value > 0 ? '+' : value < 0 ? '−' : ''}{Math.abs(value).toFixed(1)}
    </span>
  );
}

export function ConfidenceCell({ confidence, coverage }: { confidence: number; coverage: number }) {
  const low = confidence < LOW_CONFIDENCE;
  return (
    <div className="flex flex-col items-end gap-0.5">
      {low ? (
        <Badge tone="warn" icon={<TriangleAlert />} title="Low confidence: missing or stale inputs">Low · {Math.round(confidence * 100)}%</Badge>
      ) : (
        <span className="num text-[12px] text-silver">{Math.round(confidence * 100)}%</span>
      )}
      <span className="num text-[10.5px] text-subtle">cov {Math.round(coverage * 100)}%</span>
    </div>
  );
}

/** Column header with METRICS definition popover. */
export function MetricHeader({ metric, label }: { metric: keyof typeof METRICS; label?: string }) {
  const def = METRICS[metric];
  return (
    <span className="inline-flex items-center gap-1">
      {label ?? def.label}
      <InfoPopover label={`Definition: ${def.label}`}>
        <p className="mb-1 font-semibold normal-case tracking-normal text-fg">{def.label}</p>
        <p className="normal-case tracking-normal">{def.definition}</p>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 normal-case tracking-normal text-subtle">
          <dt>Source</dt><dd className="text-muted">{def.source}</dd>
          <dt>Window</dt><dd className="text-muted">{def.window}</dd>
        </dl>
      </InfoPopover>
    </span>
  );
}
