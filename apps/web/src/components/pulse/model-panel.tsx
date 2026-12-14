'use client';

import { BookOpenCheck, Calculator, ShieldCheck, TriangleAlert } from 'lucide-react';
import { ATTENTION_MODEL_VERSION, type AttentionModel } from '@kintra/shared';
import { Badge, Card, ErrorState, Skeleton } from '@/components/ui';
import type { ApiError } from '@/lib/api';
import { DISCLAIMER } from './bits';

/** "How this is calculated": the published model, rendered verbatim from /attention/model. */
export function ModelPanel({ model, loading, error, retry }: { model?: AttentionModel; loading: boolean; error: ApiError | null; retry: () => void }) {
  return (
    <Card id="how-calculated" aria-labelledby="how-calculated-title" className="overflow-hidden">
      <div className="border-b border-line bg-surface-2/40 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Calculator className="size-4 text-iris-strong" aria-hidden />
            <h2 id="how-calculated-title" className="text-[15px] font-semibold">How this is calculated</h2>
          </div>
          {model && (
            <div className="flex items-center gap-2">
              <Badge tone="iris">Model {model.version}</Badge>
              {model.version !== ATTENTION_MODEL_VERSION && <Badge tone="warn" icon={<TriangleAlert />}>Client expects {ATTENTION_MODEL_VERSION}</Badge>}
            </div>
          )}
        </div>
        <p className="mt-2 max-w-3xl text-xs leading-relaxed text-muted">
          Four dimensions are measured and published separately. A composite is only displayed together with its published formula and model version.
          Every weight is a hypothesis that requires validation.
        </p>
      </div>

      {loading ? (
        <div className="space-y-3 p-5"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-24" /><Skeleton className="h-24" /></div>
      ) : error || !model ? (
        <ErrorState error={error} retry={retry} />
      ) : (
        <div className="grid gap-px bg-line lg:grid-cols-[1.3fr_1fr]">
          <div className="space-y-5 bg-surface-1 p-5">
            <section aria-labelledby="mp-formula">
              <h3 id="mp-formula" className="eyebrow mb-2">Composite formula</h3>
              <pre className="num overflow-x-auto whitespace-pre-wrap rounded-md border border-line bg-ink px-3 py-2.5 text-[12px] leading-relaxed text-silver">{model.formula}</pre>
            </section>
            <section aria-labelledby="mp-components">
              <h3 id="mp-components" className="eyebrow mb-2">Components &amp; normalisation</h3>
              <ul className="divide-y divide-line rounded-md border border-line">
                {model.components.map((c) => (
                  <li key={c.key} className="px-3 py-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-[13px] font-medium text-fg">{c.label}</span>
                      <span className="num text-[10.5px] text-subtle">{c.key}</span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted">{c.definition}</p>
                    <p className="mt-1 text-xs leading-relaxed text-silver"><span className="text-subtle">Normalisation · </span>{c.normalization}</p>
                    {c.sources.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">{c.sources.map((s) => <Badge key={s}>{s}</Badge>)}</div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          </div>
          <div className="space-y-5 bg-surface-1 p-5">
            <section aria-labelledby="mp-safeguards">
              <h3 id="mp-safeguards" className="eyebrow mb-2 flex items-center gap-1.5"><ShieldCheck className="size-3" aria-hidden />Safeguards</h3>
              <ul className="space-y-1.5 text-xs leading-relaxed text-silver">
                {model.safeguards.map((s) => <li key={s} className="flex gap-2"><span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-iris" />{s}</li>)}
              </ul>
            </section>
            <section aria-labelledby="mp-limits">
              <h3 id="mp-limits" className="eyebrow mb-2 flex items-center gap-1.5"><TriangleAlert className="size-3" aria-hidden />Limitations</h3>
              <ul className="space-y-1.5 text-xs leading-relaxed text-silver">
                {model.limitations.map((s) => <li key={s} className="flex gap-2"><span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-warn" />{s}</li>)}
              </ul>
            </section>
            <section aria-labelledby="mp-changelog">
              <h3 id="mp-changelog" className="eyebrow mb-2 flex items-center gap-1.5"><BookOpenCheck className="size-3" aria-hidden />Changelog</h3>
              <ol className="space-y-2 border-l border-line pl-3">
                {model.changelog.map((c) => (
                  <li key={c.version + c.date} className="text-xs">
                    <span className="num text-fg">{c.version}</span> <span className="text-subtle">· {c.date}</span>
                    <p className="mt-0.5 leading-relaxed text-muted">{c.note}</p>
                  </li>
                ))}
              </ol>
            </section>
            <p className="rounded-md border border-line bg-surface-2 px-3 py-2 text-[11px] leading-relaxed text-muted">{DISCLAIMER}</p>
          </div>
        </div>
      )}
    </Card>
  );
}
