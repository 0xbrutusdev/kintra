'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import type { HumanSummary } from '@kintra/shared';
import { useApi } from '@/lib/api';
import { Avatar, IdentityBadge } from '@/components/domain';
import { Badge, cx, Skeleton } from '@/components/ui';

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * Searchable list of humans (listHumans). Each row can be blocked with a visible reason;
 * blocked rows stay focusable so the reason is reachable by keyboard and screen readers.
 */
export function HumanSearch({ inputId, label = 'Search humans', selected, onSelect, blockedReason, exclude, describe, invalid }: {
  inputId: string;
  label?: string;
  selected?: string | null;
  onSelect: (h: HumanSummary) => void;
  /** return a reason string to block a human from selection */
  blockedReason?: (h: HumanSummary) => string | null;
  exclude?: string[];
  describe?: (h: HumanSummary) => ReactNode;
  invalid?: boolean;
}) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 250);
  const listId = useId();
  const res = useApi('listHumans', { query: { q: dq || undefined, limit: 8, sort: dq ? undefined : 'marketCap' } }, { placeholderData: (p) => p });
  const items = (res.data?.items ?? []).filter((h) => !exclude?.includes(h.slug));

  return (
    <div>
      <label className="label" htmlFor={inputId}>{label}</label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" aria-hidden />
        <input
          id={inputId}
          className="input pl-8"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Name, symbol or slug"
          aria-controls={listId}
          aria-invalid={invalid || undefined}
          autoComplete="off"
        />
      </div>
      <ul id={listId} aria-label="Matching humans" className="mt-2 max-h-80 space-y-1 overflow-y-auto pr-1">
        {res.isLoading && Array.from({ length: 3 }, (_, i) => <li key={i}><Skeleton className="h-12" /></li>)}
        {res.isError && <li role="alert" className="px-2 py-3 text-xs text-down">Could not load humans: {res.error.message}</li>}
        {!res.isLoading && !res.isError && items.length === 0 && <li className="px-2 py-3 text-xs text-muted">No humans match “{dq}”.</li>}
        {items.map((h) => {
          const blocked = blockedReason?.(h) ?? null;
          const active = selected === h.slug;
          return (
            <li key={h.slug}>
              <button
                type="button"
                onClick={() => { if (!blocked) onSelect(h); }}
                aria-pressed={active}
                aria-disabled={blocked ? true : undefined}
                aria-describedby={blocked ? `${listId}-${h.slug}-why` : undefined}
                className={cx('flex w-full items-center gap-3 rounded-md border px-2.5 py-2 text-left transition-colors',
                  active ? 'border-iris/60 bg-iris-wash' : 'border-line hover:border-line-strong hover:bg-surface-2',
                  blocked && 'cursor-not-allowed opacity-60 hover:bg-transparent')}
              >
                <Avatar seed={h.avatarSeed} name={h.displayName} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-fg">{h.displayName}</span>
                    {h.symbol && <span className="num text-[11px] text-subtle">{h.symbol}</span>}
                    {h.isFictional && <Badge tone="neutral" dashed>Fictional</Badge>}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-1.5">
                    <IdentityBadge status={h.identityStatus} explain={false} />
                    {describe?.(h)}
                  </span>
                  {blocked && <span id={`${listId}-${h.slug}-why`} className="mt-1 block text-[11px] text-warn">{blocked}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
