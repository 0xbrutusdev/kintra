/**
 * /markets — high-density table of community coins and human markets.
 * Server-side sort / filters / search with cursor pagination; live row flashes from the global
 * `trades` channel and throttled refetches; collapses to cards below `md`.
 */
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, type ReactNode } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowDown, Search, SearchX } from 'lucide-react';
import {
  channels, HUMAN_CATEGORIES, IDENTITY_COPY, METRICS, RELATIONSHIP_COPY, x18ToNumber,
  type CoinSummary, type MetricKey, type HumanSummary, type IdentityStatus, type MarketSnapshot, type RelationshipStatus,
} from '@kintra/shared';
import { apiWithMeta, useApi, type ApiError } from '@/lib/api';
import { bps, priceSol, sol } from '@/lib/format';
import { useChannel } from '@/lib/realtime';
import { Avatar, CoinChip, Freshness, HumanChip, IdentityBadge, MarketStatusBadge, Metric, RelationshipBadge } from '@/components/domain';
import { Button, Card, cx, Delta, Empty, ErrorState, InfoPopover, ProgressBar, Segmented, Skeleton, Sparkline } from '@/components/ui';
import { useDebounced, useFlashes, useThrottledInvalidate } from './hooks';

type Tab = 'coins' | 'humans';
type CoinSort = 'marketCap' | 'volume' | 'recent' | 'progress' | 'change';
type HumanSort = 'marketCap' | 'volume' | 'recent' | 'attention' | 'momentum' | 'coins';
type MarketStatus = MarketSnapshot['status'];

const PAGE = 25;
const SPARK_ROWS = 10;

const RELATIONSHIPS = Object.keys(RELATIONSHIP_COPY) as RelationshipStatus[];
const IDENTITIES = Object.keys(IDENTITY_COPY) as IdentityStatus[];

export function MarketTable() {
  const [tab, setTab] = useState<Tab>('coins');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 300);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented<Tab>
          label="Market type"
          value={tab}
          onChange={setTab}
          options={[{ value: 'coins', label: 'Community coins' }, { value: 'humans', label: 'Human markets' }]}
        />
        <label className="relative w-full sm:w-72">
          <span className="sr-only">Search {tab === 'coins' ? 'coins by name, symbol or human' : 'humans by name or symbol'}</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" aria-hidden />
          <input className="input !h-9 !pl-8 !text-[13px]" type="search" placeholder={tab === 'coins' ? 'Search coins, symbols, humans…' : 'Search humans…'}
            value={search} onChange={(e) => setSearch(e.target.value)} maxLength={80} />
        </label>
      </div>
      {tab === 'coins' ? <CoinsTable q={q} /> : <HumansTable q={q} />}
    </div>
  );
}

// ---------- shared bits ----------

function FilterSelect<T extends string>({ label, value, onChange, options }: { label: string; value: T | ''; onChange: (v: T | '') => void; options: { value: T; label: string }[] }) {
  return (
    <label className="flex items-center gap-1.5 text-[11px] text-subtle">
      <span>{label}</span>
      <select className="input !h-8 !w-auto !py-0 !pr-7 !text-[12px]" value={value} onChange={(e) => onChange(e.target.value as T | '')}>
        <option value="">All</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

function Th({ children, metric, sortKey, active, onSort, right, className }:
  { children: ReactNode; metric?: MetricKey; sortKey?: string; active?: boolean; onSort?: () => void; right?: boolean; className?: string }) {
  const def = metric ? METRICS[metric] : null;
  return (
    <th scope="col" aria-sort={sortKey ? (active ? 'descending' : 'none') : undefined} className={cx(right && 'r', className)}>
      <span className={cx('inline-flex items-center gap-1', right && 'flex-row-reverse')}>
        {sortKey ? (
          <button type="button" onClick={onSort} className={cx('inline-flex items-center gap-0.5 uppercase tracking-[inherit] hover:text-fg', active ? 'text-fg' : '')}
            aria-label={`Sort by ${typeof children === 'string' ? children : sortKey}, highest first`}>
            {children}
            <ArrowDown className={cx('size-3', active ? 'opacity-100' : 'opacity-0')} aria-hidden />
          </button>
        ) : children}
        {def && <InfoPopover label={`Definition: ${def.label}`}><p className="mb-1 font-semibold text-fg normal-case tracking-normal">{def.label}</p><p className="normal-case tracking-normal">{def.definition}</p><p className="mt-1 text-subtle normal-case tracking-normal">{def.source} · {def.window}</p></InfoPopover>}
      </span>
    </th>
  );
}

function Bonding({ m }: { m: MarketSnapshot }) {
  if (m.status === 'GRADUATED') return <span className="text-[11px] text-up">Graduated</span>;
  return (
    <div className="flex min-w-[96px] items-center gap-2">
      <ProgressBar bps={m.progressBps} label="Bonding progress" className="w-16" />
      <span className="num text-[11px] text-muted">{bps(m.progressBps, 0)}</span>
    </div>
  );
}

function RowSparkline({ mint }: { mint: string }) {
  const c = useApi('getCandles', { params: { mint }, query: { interval: '1h', denom: 'SOL', limit: 24 } }, { staleTime: 120_000, retry: false });
  const values = useMemo(() => (c.data?.candles ?? []).map((k) => x18ToNumber(k.c)), [c.data]);
  if (!c.data) return <span className="inline-block h-6 w-20" aria-hidden />;
  return <Sparkline values={values} width={80} height={24} />;
}

function useLiveFlashes(rowsByMint: Map<string, MarketSnapshot>, invalidateKey: string) {
  const { flashes, flash } = useFlashes();
  const invalidate = useThrottledInvalidate([[invalidateKey]], 5000);
  useChannel(channels.trades, (e) => {
    if (e.type !== 'trade' || e.payload.status !== 'CONFIRMED') return;
    const m = rowsByMint.get(e.payload.mint);
    if (!m) return;
    const next = BigInt(e.payload.effectivePriceLamportsX18);
    const cur = BigInt(m.priceLamportsX18);
    flash(e.payload.mint, next > cur ? 'up' : next < cur ? 'down' : e.payload.side === 'buy' ? 'up' : 'down');
    invalidate();
  });
  return flashes;
}

function LoadMore({ hasNext, fetching, onMore, count }: { hasNext: boolean; fetching: boolean; onMore: () => void; count: number }) {
  return (
    <div className="flex items-center justify-between border-t border-line px-4 py-3 text-[11px] text-subtle">
      <span>{count.toLocaleString()} shown</span>
      {hasNext ? <Button size="sm" onClick={onMore} loading={fetching}>Load more</Button> : <span>End of list</span>}
    </div>
  );
}

function TableSkeleton() {
  return <div className="space-y-2 p-4" aria-busy="true" aria-label="Loading markets">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>;
}

function useRowNav() {
  const router = useRouter();
  return (href: string) => (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('a,button,input,select,[role="button"]')) return;
    router.push(href);
  };
}

// ---------- coins ----------

function CoinsTable({ q }: { q: string }) {
  const [sort, setSort] = useState<CoinSort>('marketCap');
  const [status, setStatus] = useState<MarketStatus | ''>('');
  const [relationship, setRelationship] = useState<RelationshipStatus | ''>('');
  const nav = useRowNav();

  const query = useInfiniteQuery({
    queryKey: ['listCoins', 'table', { q, sort, status, relationship }],
    queryFn: ({ pageParam, signal }) => apiWithMeta('listCoins', {
      query: { q: q || undefined, sort, status: status || undefined, relationship: relationship || undefined, limit: PAGE, cursor: pageParam },
      signal,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.data.nextCursor ?? undefined,
    refetchInterval: 30_000,
  });

  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: CoinSummary[] = [];
    for (const p of query.data?.pages ?? []) for (const c of p.data.items) if (!seen.has(c.mint)) { seen.add(c.mint); out.push(c); }
    return out;
  }, [query.data]);
  const byMint = useMemo(() => new Map(rows.map((r) => [r.mint, r.market])), [rows]);
  const flashes = useLiveFlashes(byMint, 'listCoins');
  const meta = query.data?.pages[0]?.meta;
  const anyStale = rows.some((r) => r.market.stale);

  const sortable = (k: CoinSort) => ({ sortKey: k, active: sort === k, onSort: () => setSort(k) });

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5">
        <FilterSelect<MarketStatus> label="Status" value={status} onChange={setStatus} options={[{ value: 'BONDING', label: 'Bonding' }, { value: 'GRADUATED', label: 'Graduated' }, { value: 'PAUSED', label: 'Paused' }]} />
        <FilterSelect<RelationshipStatus> label="Relationship" value={relationship} onChange={setRelationship} options={RELATIONSHIPS.map((r) => ({ value: r, label: RELATIONSHIP_COPY[r]!.label }))} />
        <label className="flex items-center gap-1.5 text-[11px] text-subtle md:hidden">
          <span>Sort</span>
          <select className="input !h-8 !w-auto !py-0 !text-[12px]" value={sort} onChange={(e) => setSort(e.target.value as CoinSort)}>
            <option value="marketCap">Market cap</option><option value="volume">24h volume</option><option value="change">24h change</option><option value="progress">Bonding progress</option><option value="recent">Newest</option>
          </select>
        </label>
        <div className="ml-auto"><Freshness asOf={meta?.asOf} slot={meta?.slot} stale={anyStale} /></div>
      </div>

      {query.isLoading ? <TableSkeleton /> : query.isError && !rows.length ? (
        <ErrorState error={query.error as ApiError} retry={() => void query.refetch()} />
      ) : !rows.length ? (
        <Empty icon={<SearchX />} title="No coins match">{q || status || relationship ? 'Try clearing the search or filters.' : 'No community coins have launched on this cluster yet.'}</Empty>
      ) : (
        <>
          {/* desktop table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="data-table">
              <caption className="sr-only">Community coins, sorted by {sort}. Select a row to open its trading terminal.</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-8">#</th>
                  <th scope="col">Token</th>
                  <th scope="col">Human</th>
                  <th scope="col">Relationship</th>
                  <Th metric="priceSol" right>Price (SOL)</Th>
                  <Th metric="change24h" right {...sortable('change')}>24h</Th>
                  <Th metric="marketCap" right {...sortable('marketCap')}>Mkt cap</Th>
                  <Th metric="liquidity" right className="hidden xl:table-cell">Liquidity</Th>
                  <Th metric="volume24h" right {...sortable('volume')}>24h vol</Th>
                  <Th metric="bondingProgress" {...sortable('progress')}>Bonding</Th>
                  <th scope="col">Status</th>
                  <th scope="col" className="hidden 2xl:table-cell">24h trend</th>
                  <Th {...sortable('recent')} className="hidden lg:table-cell">Age</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c, i) => (
                  <tr key={c.mint} onClick={nav(`/coins/${c.mint}`)}
                    className={cx('cursor-pointer', flashes[c.mint] === 'up' && 'animate-flash-up', flashes[c.mint] === 'down' && 'animate-flash-down')}>
                    <td className="num text-subtle">{i + 1}</td>
                    <td><CoinChip mint={c.mint} symbol={c.symbol} name={c.name} imageSeed={c.imageSeed} /></td>
                    <td className="max-w-[160px]"><HumanChip human={c.human} size={20} showStatus /></td>
                    <td><RelationshipBadge relationship={c.relationship} short explain={false} /></td>
                    <td className="r num">{priceSol(c.market.priceLamportsX18)}{c.market.stale && <span className="ml-1 text-[10px] text-warn" title="Delayed data">•</span>}</td>
                    <td className="r"><Delta bps={c.market.change24hBps} /></td>
                    <td className="r num">{sol(c.market.marketCapLamports, { maxFrac: 1 })}</td>
                    <td className="r num hidden text-silver xl:table-cell">{sol(c.market.liquidityLamports, { maxFrac: 1 })}</td>
                    <td className="r num text-silver">{sol(c.market.volume24hLamports, { maxFrac: 1 })}</td>
                    <td><Bonding m={c.market} /></td>
                    <td><MarketStatusBadge status={c.market.status} /></td>
                    <td className="hidden 2xl:table-cell">{i < SPARK_ROWS ? <RowSparkline mint={c.mint} /> : null}</td>
                    <td className="hidden text-[11px] text-subtle lg:table-cell whitespace-nowrap">{age(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* mobile cards */}
          <ul className="divide-y divide-line md:hidden">
            {rows.map((c) => (
              <li key={c.mint} className={cx('px-4 py-3', flashes[c.mint] === 'up' && 'animate-flash-up', flashes[c.mint] === 'down' && 'animate-flash-down')}>
                <div className="flex items-start justify-between gap-3">
                  <CoinChip mint={c.mint} symbol={c.symbol} name={c.name} imageSeed={c.imageSeed} size={32} />
                  <div className="text-right">
                    <div className="num text-[13px]">{priceSol(c.market.priceLamportsX18)} <span className="text-muted">SOL</span></div>
                    <Delta bps={c.market.change24hBps} className="text-[11px]" />
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <HumanChip human={c.human} size={18} />
                  <RelationshipBadge relationship={c.relationship} short explain={false} />
                  <MarketStatusBadge status={c.market.status} />
                </div>
                <div className="mt-2.5 grid grid-cols-3 gap-2">
                  <Metric size="sm" metric="marketCap" label="Mkt cap" value={sol(c.market.marketCapLamports, { maxFrac: 1 })} />
                  <Metric size="sm" metric="volume24h" label="24h vol" value={sol(c.market.volume24hLamports, { maxFrac: 1 })} />
                  <Metric size="sm" metric="liquidity" label="Liquidity" value={sol(c.market.liquidityLamports, { maxFrac: 1 })} />
                </div>
                <div className="mt-2"><Bonding m={c.market} /></div>
              </li>
            ))}
          </ul>
          <LoadMore hasNext={!!query.hasNextPage} fetching={query.isFetchingNextPage} onMore={() => void query.fetchNextPage()} count={rows.length} />
        </>
      )}
    </Card>
  );
}

function age(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// ---------- humans ----------

function HumansTable({ q }: { q: string }) {
  const [sort, setSort] = useState<HumanSort>('marketCap');
  const [claimStatus, setClaimStatus] = useState<IdentityStatus | ''>('');
  const [category, setCategory] = useState<(typeof HUMAN_CATEGORIES)[number] | ''>('');
  const nav = useRowNav();

  const query = useInfiniteQuery({
    queryKey: ['listHumans', 'table', { q, sort, claimStatus, category }],
    queryFn: ({ pageParam, signal }) => apiWithMeta('listHumans', {
      query: { q: q || undefined, sort, claimStatus: claimStatus || undefined, category: category || undefined, limit: PAGE, cursor: pageParam },
      signal,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.data.nextCursor ?? undefined,
    refetchInterval: 30_000,
  });

  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: HumanSummary[] = [];
    for (const p of query.data?.pages ?? []) for (const h of p.data.items) if (!seen.has(h.id)) { seen.add(h.id); out.push(h); }
    return out;
  }, [query.data]);
  const byMint = useMemo(() => new Map(rows.filter((r) => r.mint && r.market).map((r) => [r.mint!, r.market!])), [rows]);
  const flashes = useLiveFlashes(byMint, 'listHumans');
  const meta = query.data?.pages[0]?.meta;
  const anyStale = rows.some((r) => r.market?.stale);
  const sortable = (k: HumanSort) => ({ sortKey: k, active: sort === k, onSort: () => setSort(k) });

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5">
        <FilterSelect<IdentityStatus> label="Identity" value={claimStatus} onChange={setClaimStatus} options={IDENTITIES.map((s) => ({ value: s, label: IDENTITY_COPY[s]!.label }))} />
        <FilterSelect label="Category" value={category} onChange={setCategory} options={HUMAN_CATEGORIES.map((c) => ({ value: c, label: c[0]!.toUpperCase() + c.slice(1) }))} />
        <label className="flex items-center gap-1.5 text-[11px] text-subtle md:hidden">
          <span>Sort</span>
          <select className="input !h-8 !w-auto !py-0 !text-[12px]" value={sort} onChange={(e) => setSort(e.target.value as HumanSort)}>
            <option value="marketCap">Market cap</option><option value="volume">24h volume</option><option value="coins">Linked coins</option><option value="recent">Newest</option>
          </select>
        </label>
        <div className="ml-auto"><Freshness asOf={meta?.asOf} slot={meta?.slot} stale={anyStale} /></div>
      </div>

      {query.isLoading ? <TableSkeleton /> : query.isError && !rows.length ? (
        <ErrorState error={query.error as ApiError} retry={() => void query.refetch()} />
      ) : !rows.length ? (
        <Empty icon={<SearchX />} title="No humans match">Try clearing the search or filters.</Empty>
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="data-table">
              <caption className="sr-only">Human markets (human token versus SOL), sorted by {sort}. Select a row to open the profile and trade.</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-8">#</th>
                  <th scope="col">Human token</th>
                  <th scope="col">Identity</th>
                  <Th metric="priceSol" right>Price (SOL)</Th>
                  <Th metric="change24h" right>24h</Th>
                  <Th metric="marketCap" right {...sortable('marketCap')}>Mkt cap</Th>
                  <Th metric="liquidity" right className="hidden xl:table-cell">Liquidity</Th>
                  <Th metric="volume24h" right {...sortable('volume')}>24h vol</Th>
                  <Th metric="bondingProgress">Bonding</Th>
                  <th scope="col">Status</th>
                  <Th right {...sortable('coins')}>Coins</Th>
                  <th scope="col" className="hidden 2xl:table-cell">24h trend</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((h, i) => {
                  const m = h.market;
                  const fl = h.mint ? flashes[h.mint] : undefined;
                  return (
                    <tr key={h.id} onClick={nav(`/humans/${h.slug}`)} className={cx('cursor-pointer', fl === 'up' && 'animate-flash-up', fl === 'down' && 'animate-flash-down')}>
                      <td className="num text-subtle">{i + 1}</td>
                      <td>
                        <Link href={`/humans/${h.slug}`} className="group inline-flex min-w-0 items-center gap-2">
                          <Avatar seed={h.avatarSeed} name={h.displayName} size={24} />
                          <span className="min-w-0">
                            <span className="block truncate text-[13px] font-medium group-hover:text-iris-strong">{h.displayName}</span>
                            <span className="num block text-[11px] text-subtle">{h.symbol ? `$${h.symbol}` : 'no token'}</span>
                          </span>
                        </Link>
                      </td>
                      <td><IdentityBadge status={h.identityStatus} explain={false} /></td>
                      {m ? (
                        <>
                          <td className="r num">{priceSol(m.priceLamportsX18)}{m.stale && <span className="ml-1 text-[10px] text-warn" title="Delayed data">•</span>}</td>
                          <td className="r"><Delta bps={m.change24hBps} /></td>
                          <td className="r num">{sol(m.marketCapLamports, { maxFrac: 1 })}</td>
                          <td className="r num hidden text-silver xl:table-cell">{sol(m.liquidityLamports, { maxFrac: 1 })}</td>
                          <td className="r num text-silver">{sol(m.volume24hLamports, { maxFrac: 1 })}</td>
                          <td><Bonding m={m} /></td>
                          <td><MarketStatusBadge status={m.status} /></td>
                        </>
                      ) : (
                        <td colSpan={7} className="text-[12px] text-subtle">No human market yet</td>
                      )}
                      <td className="r num text-silver">{h.coinCount}{h.officialCoinCount > 0 && <span className="text-[10.5px] text-iris-strong" title="Authorized or official"> · {h.officialCoinCount} auth</span>}</td>
                      <td className="hidden 2xl:table-cell">{i < SPARK_ROWS && h.mint ? <RowSparkline mint={h.mint} /> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="divide-y divide-line md:hidden">
            {rows.map((h) => {
              const m = h.market;
              const fl = h.mint ? flashes[h.mint] : undefined;
              return (
                <li key={h.id} className={cx('px-4 py-3', fl === 'up' && 'animate-flash-up', fl === 'down' && 'animate-flash-down')}>
                  <div className="flex items-start justify-between gap-3">
                    <HumanChip human={h} size={32} showStatus />
                    {m ? (
                      <div className="text-right">
                        <div className="num text-[13px]">{priceSol(m.priceLamportsX18)} <span className="text-muted">SOL</span></div>
                        <Delta bps={m.change24hBps} className="text-[11px]" />
                      </div>
                    ) : <span className="text-[11px] text-subtle">No market</span>}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {h.symbol && <span className="num text-[11px] text-subtle">${h.symbol}</span>}
                    <IdentityBadge status={h.identityStatus} explain={false} />
                    {m && <MarketStatusBadge status={m.status} />}
                    <span className="text-[11px] text-muted">{h.coinCount} coins</span>
                  </div>
                  {m && (
                    <div className="mt-2.5 grid grid-cols-3 gap-2">
                      <Metric size="sm" metric="marketCap" label="Mkt cap" value={sol(m.marketCapLamports, { maxFrac: 1 })} />
                      <Metric size="sm" metric="volume24h" label="24h vol" value={sol(m.volume24hLamports, { maxFrac: 1 })} />
                      <Metric size="sm" metric="liquidity" label="Liquidity" value={sol(m.liquidityLamports, { maxFrac: 1 })} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <LoadMore hasNext={!!query.hasNextPage} fetching={query.isFetchingNextPage} onMore={() => void query.fetchNextPage()} count={rows.length} />
        </>
      )}
    </Card>
  );
}
