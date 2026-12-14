/**
 * /humans directory: debounced search, category chips, identity filter, sort, grid/list toggle,
 * cursor pagination ("Load more").
 */
'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { LayoutGrid, List, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { HUMAN_CATEGORIES, IDENTITY_COPY, type HumanCategory, type IdentityStatus } from '@kintra/shared';
import { api, type ApiError } from '@/lib/api';
import { Button, Card, cx, Empty, ErrorState, PageHeader, Segmented } from '@/components/ui';
import { HumanCard, HumanCardSkeleton, HumanList, HumanRow } from './human-card';

type Sort = 'marketCap' | 'volume' | 'attention' | 'momentum' | 'recent' | 'coins';
const SORTS: { value: Sort; label: string }[] = [
  { value: 'marketCap', label: 'Market cap' },
  { value: 'volume', label: 'Ecosystem volume (24h)' },
  { value: 'attention', label: 'Attention' },
  { value: 'momentum', label: 'Momentum' },
  { value: 'recent', label: 'Recently added' },
  { value: 'coins', label: 'Linked coins' },
];
const IDENTITY: IdentityStatus[] = ['IDENTITY_VERIFIED', 'UNCLAIMED', 'CLAIM_REQUESTED', 'REVIEW_PENDING', 'DISPUTED', 'REJECTED'];
const PAGE = 24;

function useDebounced<T>(v: T, ms = 300): T {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

export function HumansDirectory() {
  const [qRaw, setQ] = useState('');
  const q = useDebounced(qRaw.trim());
  const [category, setCategory] = useState<HumanCategory | ''>('');
  const [claimStatus, setClaimStatus] = useState<IdentityStatus | ''>('');
  const [sort, setSort] = useState<Sort>('marketCap');
  const [view, setView] = useState<'grid' | 'list'>('grid');

  useEffect(() => {
    const v = localStorage.getItem('kintra.humans.view');
    if (v === 'grid' || v === 'list') setView(v);
  }, []);
  const changeView = (v: 'grid' | 'list') => { setView(v); localStorage.setItem('kintra.humans.view', v); };

  const query = { q: q || undefined, category: category || undefined, claimStatus: claimStatus || undefined, sort, limit: PAGE };
  const list = useInfiniteQuery({
    queryKey: ['listHumans', 'infinite', query],
    queryFn: ({ pageParam, signal }) => api('listHumans', { query: { ...query, cursor: pageParam ?? undefined }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const sortLabel = SORTS.find((s) => s.value === sort)!.label;
  const filtered = !!(q || category || claimStatus);

  return (
    <div>
      <PageHeader eyebrow="Directory" title="Humans">
        People and the communities forming around them. Identity status shows who controls a profile; it is never an endorsement of any coin.
        Seed profiles in this localnet build are fictional personas.
      </PageHeader>

      <div className="panel mb-5 space-y-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <label htmlFor="human-search" className="sr-only">Search humans</label>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <input id="human-search" type="search" className="input pl-8" placeholder="Search by name, symbol or category…" value={qRaw} onChange={(e) => setQ(e.target.value)} maxLength={80} />
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="human-identity" className="text-[11px] text-subtle">Identity</label>
            <select id="human-identity" className="input !w-auto !py-1.5" value={claimStatus} onChange={(e) => setClaimStatus(e.target.value as IdentityStatus | '')}>
              <option value="">Any status</option>
              {IDENTITY.map((s) => <option key={s} value={s}>{IDENTITY_COPY[s]!.label}</option>)}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="human-sort" className="text-[11px] text-subtle">Sort</label>
            <select id="human-sort" className="input !w-auto !py-1.5" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
          <Segmented label="Layout" size="sm" value={view} onChange={changeView} options={[
            { value: 'grid', label: <span className="inline-flex items-center gap-1"><LayoutGrid className="size-3.5" aria-hidden />Grid</span> },
            { value: 'list', label: <span className="inline-flex items-center gap-1"><List className="size-3.5" aria-hidden />List</span> },
          ]} />
        </div>
        <div role="group" aria-label="Filter by category" className="flex flex-wrap gap-1.5">
          <Chip active={!category} onClick={() => setCategory('')}>All</Chip>
          {HUMAN_CATEGORIES.map((c) => <Chip key={c} active={category === c} onClick={() => setCategory(category === c ? '' : c)}>{c}</Chip>)}
        </div>
      </div>

      <div className="mb-3 flex items-center justify-between text-[11.5px] text-subtle" aria-live="polite">
        <span>{list.isSuccess ? `${items.length}${list.hasNextPage ? '+' : ''} humans · sorted by ${sortLabel.toLowerCase()}` : list.isLoading ? 'Loading…' : ''}</span>
        {filtered && (
          <button type="button" onClick={() => { setQ(''); setCategory(''); setClaimStatus(''); }} className="inline-flex items-center gap-1 hover:text-fg">
            <X className="size-3" aria-hidden /> Clear filters
          </button>
        )}
      </div>

      {list.isError ? (
        <Card><ErrorState error={list.error as ApiError} retry={() => list.refetch()} /></Card>
      ) : list.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <HumanCardSkeleton key={i} />)}</div>
      ) : !items.length ? (
        <Card><Empty title="No humans match">{filtered ? 'Try a different search or clear the filters.' : 'No human profiles have been registered yet.'}</Empty></Card>
      ) : view === 'grid' ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{items.map((h) => <HumanCard key={h.id} human={h} />)}</div>
      ) : (
        <HumanList sortLabel={sortLabel}>{items.map((h) => <HumanRow key={h.id} human={h} />)}</HumanList>
      )}

      {list.hasNextPage && (
        <div className="mt-6 flex justify-center">
          <Button onClick={() => list.fetchNextPage()} loading={list.isFetchingNextPage}>Load more humans</Button>
        </div>
      )}
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cx('rounded-full border px-2.5 py-1 text-[11.5px] capitalize transition-colors',
        active ? 'border-iris/50 bg-iris-wash text-iris-strong' : 'border-line bg-surface-2 text-muted hover:border-line-strong hover:text-fg')}
    >
      {children}
    </button>
  );
}
