'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { Dialog } from 'radix-ui';
import { ArrowUpRight, FlaskConical, X } from 'lucide-react';
import { METRICS, type AttentionModel, type HumanRef } from '@kintra/shared';
import { useApi } from '@/lib/api';
import { dateTime, timeAgo } from '@/lib/format';
import { Avatar, IdentityBadge, SimulatedTag } from '@/components/domain';
import { Badge, Callout, ErrorState, InfoPopover, Segmented, Skeleton } from '@/components/ui';
import { AttentionChart } from './attention-chart';
import { ConfidenceCell, LOW_CONFIDENCE, PointsChange, ScoreBar } from './bits';

type Window = '24h' | '7d' | '30d';

export function HumanDrawer({ human, open, onOpenChange, model }: { human: HumanRef | null; open: boolean; onOpenChange: (o: boolean) => void; model?: AttentionModel }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 animate-fade-in" />
        <Dialog.Content className="fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col border-l border-line-strong bg-surface-1 shadow-pop animate-fade-in focus:outline-none">
          {human ? <DrawerBody human={human} model={model} /> : <Dialog.Title className="sr-only">Attention details</Dialog.Title>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DrawerBody({ human, model }: { human: HumanRef; model?: AttentionModel }) {
  const [win, setWin] = useState<Window>('7d');
  const snap = useApi('attentionHuman', { params: { humanId: human.id } });
  const hist = useApi('attentionHistory', { params: { humanId: human.id }, query: { window: win } });
  const s = snap.data;

  return (
    <>
      <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar seed={human.avatarSeed} name={human.displayName} size={44} />
          <div className="min-w-0">
            <Dialog.Title className="display truncate text-2xl">{human.displayName}</Dialog.Title>
            <Dialog.Description className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className="capitalize">{human.category}</span>
              <span aria-hidden>·</span>
              <Link href={`/humans/${human.slug}`} className="inline-flex items-center gap-0.5 text-iris-strong hover:underline">Profile <ArrowUpRight className="size-3" aria-hidden /></Link>
            </Dialog.Description>
            <div className="mt-1.5"><IdentityBadge status={human.identityStatus} /></div>
          </div>
        </div>
        <Dialog.Close aria-label="Close details" className="rounded-sm p-1 text-muted hover:bg-surface-3 hover:text-fg"><X className="size-4" /></Dialog.Close>
      </header>

      <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
        {snap.isLoading ? (
          <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-32" /><Skeleton className="h-32" /></div>
        ) : snap.error || !s ? (
          <ErrorState error={snap.error} retry={() => void snap.refetch()} />
        ) : (
          <>
            <section aria-label="Snapshot summary" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <SummaryTile label="Captured" value={timeAgo(s.capturedAt)} sub={dateTime(s.capturedAt)} />
              <SummaryTile label={<>Confidence <InfoPopover label="Definition: Confidence"><p>{METRICS.confidence.definition}</p></InfoPopover></>} value={<ConfidenceCell confidence={s.confidence} coverage={s.coverage} />} />
              <SummaryTile label="Model" value={<span className="num text-[13px]">{s.modelVersion}</span>} />
              <SummaryTile
                label="Composite"
                value={s.composite ? <span className="num">{s.composite.value.toFixed(1)}</span> : <span className="text-subtle">Not published</span>}
                sub={s.composite ? 'see formula below' : undefined}
              />
            </section>
            {s.composite && (
              <div className="rounded-md border border-line bg-ink px-3 py-2 text-[11px] text-muted">
                <span className="eyebrow mr-2">Composite formula · {s.modelVersion}</span>
                <code className="num text-silver">{s.composite.formula}</code>
              </div>
            )}
            {s.confidence < LOW_CONFIDENCE && (
              <Callout tone="warn" title="Low confidence">Fewer than half of the expected sources reported fresh data for this snapshot. Treat these values with caution.</Callout>
            )}
            {s.simulated && (
              <Callout tone="warn" title="Simulated inputs">At least one source below is a simulated provider on this localnet build. These numbers do not describe real-world interest.</Callout>
            )}

            <section aria-labelledby="dr-components" className="space-y-3">
              <h3 id="dr-components" className="eyebrow">Components (reported separately)</h3>
              {s.components.map((c) => (
                <article key={c.key} className="panel-raised p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-[13.5px] font-semibold">{c.label}</h4>
                    <span className="num text-[11px] text-subtle">coverage {Math.round(c.coverage * 100)}%</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted">{c.definition}</p>
                  <ScoreBar value={c.value} label={`${c.label} value, 0 to 100`} emphasis className="mt-2.5" />
                  <dl className="mt-3 grid grid-cols-4 gap-2 text-xs">
                    {(['h1', 'h24', 'd7', 'd30'] as const).map((k) => (
                      <div key={k} className="rounded-sm bg-surface-1 px-2 py-1.5">
                        <dt className="eyebrow">{{ h1: '1h', h24: '24h', d7: '7d', d30: '30d' }[k]}</dt>
                        <dd className="mt-0.5"><PointsChange value={c.change[k]} /></dd>
                      </div>
                    ))}
                  </dl>
                  {c.sources.length === 0 ? (
                    <p className="mt-3 text-[11px] text-subtle">No source reported data for this component.</p>
                  ) : (
                    <div className="mt-3 overflow-x-auto">
                      <table className="data-table text-xs">
                        <caption className="sr-only">Sources for {c.label}</caption>
                        <thead><tr><th scope="col">Provider</th><th scope="col">Metric</th><th scope="col" className="r">Value</th><th scope="col">Source time</th></tr></thead>
                        <tbody>
                          {c.sources.map((src, i) => (
                            <tr key={`${src.provider}-${src.metric}-${i}`}>
                              <td>
                                <span className="text-silver">{src.provider}</span>
                                {src.simulated && <Badge tone="warn" dashed icon={<FlaskConical />} className="ml-1.5">Sim</Badge>}
                              </td>
                              <td className="text-muted">{src.metric}</td>
                              <td className="r num">{src.value.toLocaleString()} <span className="text-subtle">{src.unit}</span></td>
                              <td className="text-muted" title={src.sourceTimestamp}>{timeAgo(src.sourceTimestamp)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </article>
              ))}
            </section>
          </>
        )}

        <section aria-labelledby="dr-history" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 id="dr-history" className="eyebrow">History</h3>
            <Segmented label="History window" size="sm" value={win} onChange={setWin} options={[{ value: '24h', label: '24h' }, { value: '7d', label: '7d' }, { value: '30d', label: '30d' }]} />
          </div>
          {hist.isLoading ? <Skeleton className="h-56" /> : hist.error || !hist.data ? (
            <ErrorState error={hist.error} retry={() => void hist.refetch()} />
          ) : (
            <AttentionChart
              history={hist.data}
              showComposite={!!model && !!s?.composite}
              caption={`${human.displayName}: attention components over the last ${win}`}
            />
          )}
        </section>

        {s && <p className="border-t border-line pt-4 text-[11px] leading-relaxed text-subtle">{s.disclaimer} {s.simulated && <SimulatedTag className="ml-1" />}</p>}
      </div>
    </>
  );
}

function SummaryTile({ label, value, sub }: { label: ReactNode; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="panel-raised px-3 py-2.5">
      <div className="eyebrow flex items-center gap-1">{label}</div>
      <div className="mt-1 text-[15px] text-fg">{value}</div>
      {sub && <div className="mt-0.5 text-[10.5px] text-subtle">{sub}</div>}
    </div>
  );
}
