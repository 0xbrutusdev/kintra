'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Calculator, Info, PanelRightOpen } from 'lucide-react';
import { channels, HUMAN_CATEGORIES, METRICS, type HumanCategory, type HumanRef, type LeaderboardRow } from '@kintra/shared';
import { useApi, useApiMeta } from '@/lib/api';
import { useChannel } from '@/lib/realtime';
import { dateTime, timeAgo } from '@/lib/format';
import { Avatar, Freshness, SimulatedTag } from '@/components/domain';
import { Badge, Callout, Card, cx, Empty, ErrorState, InfoPopover, PageHeader, Segmented, Skeleton, Tip } from '@/components/ui';
import { COMPONENT_KEYS, ConfidenceCell, DISCLAIMER, LOW_CONFIDENCE, MetricHeader, PointsChange, ScoreBar, type ComponentKey } from './bits';
import { HumanDrawer } from './human-drawer';
import { ModelPanel } from './model-panel';

type Sort = ComponentKey | 'composite';

const SORT_OPTIONS: { value: Sort; label: string }[] = [
  { value: 'attention', label: 'Attention' },
  { value: 'momentum', label: 'Momentum' },
  { value: 'community', label: 'Community' },
  { value: 'market', label: 'Market' },
  { value: 'composite', label: 'Composite' },
];

const SORT_COPY: Record<Sort, string> = {
  attention: 'External public interest, normalised within category.',
  momentum: 'How fast attention is changing against its own baseline (50 = unchanged).',
  community: 'Participation inside KINTRA: launches, traders and holders.',
  market: 'On-chain volume and liquidity across the ecosystem. Reported separately from attention.',
  composite: 'A weighted blend of the four components. Shown only with its published formula and model version.',
};

export function PulseView() {
  const qc = useQueryClient();
  const [sort, setSort] = useState<Sort>('attention');
  const [category, setCategory] = useState<HumanCategory | ''>('');
  const [selected, setSelected] = useState<HumanRef | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const model = useApi('attentionModel', {}, { staleTime: 5 * 60_000 });
  const board = useApiMeta('attentionLeaderboard', { query: { sort, category: category || undefined, limit: 50 } }, { refetchInterval: 60_000 });

  useChannel(channels.attention, (e) => {
    if (e.type !== 'attention') return;
    void qc.invalidateQueries({ queryKey: ['attentionLeaderboard'] });
    void qc.invalidateQueries({ queryKey: ['attentionHuman'] });
    void qc.invalidateQueries({ queryKey: ['attentionHistory'] });
  });

  // composite is only shown with its published formula + matching model version
  const compositeAllowed = !!model.data && (!board.data || board.data.data.modelVersion === model.data.version);
  const showValues = sort !== 'composite' || compositeAllowed;
  const data = board.data?.data;
  const rows = data?.rows ?? [];
  const sourcesFor = model.data?.components.find((c) => c.key === sort)?.sources ?? [];

  const open = (h: HumanRef) => { setSelected(h); setDrawerOpen(true); };
  const valueOf = (r: LeaderboardRow, k: Sort) => (k === 'composite' ? r.composite : r[k]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Discovery · attention & activity"
        title="Pulse"
        action={<a href="#how-calculated" className="inline-flex items-center gap-1.5 rounded-sm border border-line-strong bg-surface-2 px-3 py-1.5 text-xs text-silver hover:text-fg"><Calculator className="size-3.5" aria-hidden />How this is calculated</a>}
      >
        Who people are paying attention to, and what is happening around them on KINTRA. Four separate dimensions —
        attention, momentum, community and market activity — each with its sources, coverage and confidence.
      </PageHeader>

      <Callout tone="iris" title="Descriptive, not predictive">{DISCLAIMER}</Callout>

      <Card>
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0 max-w-full space-y-1.5">
            <span id="pulse-sort-label" className="eyebrow block">Rank by one component</span>
            <Segmented label="Leaderboard component" value={sort} onChange={setSort} options={SORT_OPTIONS} />
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="pulse-category" className="eyebrow mb-1.5 block">Category</label>
              <select id="pulse-category" value={category} onChange={(e) => setCategory(e.target.value as HumanCategory | '')} className="input h-8 w-40 py-0 text-xs capitalize">
                <option value="">All categories</option>
                {HUMAN_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <Freshness asOf={data?.capturedAt ?? board.data?.meta.asOf} slot={board.data?.meta.slot} />
          </div>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line bg-surface-2/30 px-4 py-2.5 text-xs">
          <p className="max-w-2xl leading-relaxed text-muted">
            <span className="font-medium text-silver">{SORT_OPTIONS.find((o) => o.value === sort)!.label}:</span> {SORT_COPY[sort]}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-subtle">
            {data && <span className="num">model {data.modelVersion}</span>}
            {sourcesFor.length > 0 && <><span aria-hidden>·</span><span>Sources:</span>{sourcesFor.map((s) => <Badge key={s}>{s}</Badge>)}</>}
          </div>
        </div>

        {sort === 'composite' && (
          <div className="border-b border-line px-4 py-3">
            {compositeAllowed ? (
              <div className="rounded-md border border-iris/30 bg-iris-wash px-3 py-2.5 text-xs">
                <div className="mb-1 flex flex-wrap items-center gap-2"><span className="font-semibold text-iris-strong">Composite formula</span><Badge tone="iris">Model {model.data!.version}</Badge></div>
                <code className="num block whitespace-pre-wrap text-silver">{model.data!.formula}</code>
                <p className="mt-1.5 text-muted">The four component values are always listed alongside, so the composite never hides what it is made of. Weights are hypotheses pending validation.</p>
              </div>
            ) : (
              <Callout tone="warn" title="Composite hidden">
                {model.isLoading ? 'Loading the published formula…' : 'The published formula for this model version could not be loaded, so composite values are not shown. Choose a single component instead.'}
              </Callout>
            )}
          </div>
        )}

        {board.isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-11" />)}</div>
        ) : board.error ? (
          <ErrorState error={board.error} retry={() => void board.refetch()} />
        ) : rows.length === 0 ? (
          <Empty title="No snapshots yet" icon={<Info />}>The attention pipeline has not produced a snapshot{category ? ` for ${category}s` : ''} yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table min-w-[980px]">
              <caption className="sr-only">Pulse leaderboard ranked by {sort}. Select a person to open their attention details.</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-10 r">#</th>
                  <th scope="col">Human</th>
                  <th scope="col" className="w-52">
                    {sort === 'composite' ? (
                      <span className="inline-flex items-center gap-1">Composite <InfoPopover label="Composite formula"><p className="mb-1 font-semibold text-fg">Composite</p><p className="num">{model.data?.formula ?? 'Formula unavailable'}</p></InfoPopover></span>
                    ) : <MetricHeader metric={sort} />}
                  </th>
                  {COMPONENT_KEYS.filter((k) => k !== sort).map((k) => <th key={k} scope="col" className="r"><MetricHeader metric={k} label={METRICS[k].label.split(' ')[0]} /></th>)}
                  <th scope="col" className="r"><Tip content="24h change of the attention component, in score points. Hourly, 7d and 30d changes are in the details drawer."><span tabIndex={0} className="cursor-help underline decoration-dotted underline-offset-2">24h Δ</span></Tip></th>
                  <th scope="col" className="r"><MetricHeader metric="confidence" /></th>
                  <th scope="col">Updated</th>
                  <th scope="col"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const low = r.confidence < LOW_CONFIDENCE;
                  return (
                    <tr key={r.human.id} onClick={() => open(r.human)} className={cx('cursor-pointer', low && 'bg-warn-wash/30')}>
                      <td className="r num text-muted">{r.rank}</td>
                      <td>
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Avatar seed={r.human.avatarSeed} name={r.human.displayName} size={26} />
                          <div className="min-w-0">
                            <button type="button" onClick={(e) => { e.stopPropagation(); open(r.human); }} className="block truncate text-left text-[13px] font-medium text-fg hover:text-iris-strong">
                              {r.human.displayName}
                            </button>
                            <span className="flex items-center gap-1.5 text-[11px] capitalize text-subtle">
                              {r.human.category}
                              {r.simulated && <SimulatedTag className="normal-case" />}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td>{showValues ? <ScoreBar value={valueOf(r, sort)} label={`${sort} score for ${r.human.displayName}`} emphasis /> : <span className="text-subtle">hidden</span>}</td>
                      {COMPONENT_KEYS.filter((k) => k !== sort).map((k) => <td key={k} className="r num text-muted">{r[k].toFixed(1)}</td>)}
                      <td className="r"><PointsChange value={r.change24h} /></td>
                      <td className="r"><ConfidenceCell confidence={r.confidence} coverage={r.coverage} /></td>
                      <td className="text-xs text-muted" title={dateTime(r.capturedAt)}>{timeAgo(r.capturedAt)}</td>
                      <td>
                        <div className="flex items-center justify-end gap-1">
                          <Link href={`/humans/${r.human.slug}`} onClick={(e) => e.stopPropagation()} aria-label={`Open ${r.human.displayName}'s profile`} className="rounded-sm p-1 text-subtle hover:bg-surface-3 hover:text-fg"><ArrowUpRight className="size-3.5" /></Link>
                          <PanelRightOpen className="size-3.5 text-subtle" aria-hidden />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-[11px] text-subtle">
          <span>Rows with confidence below {Math.round(LOW_CONFIDENCE * 100)}% are flagged “Low”. “—” means insufficient data.</span>
          <span>Updates live on the <code className="num">{channels.attention}</code> channel.</span>
        </div>
      </Card>

      <ModelPanel model={model.data} loading={model.isLoading} error={model.error} retry={() => void model.refetch()} />

      <HumanDrawer human={selected} open={drawerOpen} onOpenChange={setDrawerOpen} model={compositeAllowed ? model.data : undefined} />
    </div>
  );
}
