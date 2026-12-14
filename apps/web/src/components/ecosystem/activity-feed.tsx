/**
 * Ecosystem activity feed (paginated + live).
 *   <ActivityFeed humanId="slug-or-id" live={ActivityItem[]} />
 */
'use client';

import Link from 'next/link';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowLeftRight, BadgeCheck, Gift, GraduationCap, Handshake, KeyRound, Link2, Rocket } from 'lucide-react';
import type { ActivityItem } from '@kintra/shared';
import { api } from '@/lib/api';
import { dateTime, timeAgo } from '@/lib/format';
import { Button, CopyKey, cx, Empty, ErrorState, Skeleton } from '@/components/ui';

const ICON: Record<ActivityItem['type'], typeof Rocket> = {
  TRADE: ArrowLeftRight, LAUNCH: Rocket, GRADUATION: GraduationCap, RELATIONSHIP: Link2, AUTHORIZATION: KeyRound,
  CLAIM: BadgeCheck, COLLABORATION: Handshake, REWARD: Gift,
};
const LABEL: Record<ActivityItem['type'], string> = {
  TRADE: 'Trade', LAUNCH: 'Launch', GRADUATION: 'Graduation', RELATIONSHIP: 'Relationship', AUTHORIZATION: 'Authorization',
  CLAIM: 'Identity', COLLABORATION: 'Collaboration', REWARD: 'Reward',
};

export function ActivityFeed({ humanId, live = [], freshIds }: { humanId: string; live?: ActivityItem[]; freshIds?: Set<string> }) {
  const q = useInfiniteQuery({
    queryKey: ['getEcosystemActivity', 'infinite', humanId],
    queryFn: ({ pageParam, signal }) => api('getEcosystemActivity', { params: { humanId }, query: { cursor: pageParam ?? undefined, limit: 20 }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.nextCursor,
  });
  const seen = new Set<string>();
  const items = [...live, ...(q.data?.pages.flatMap((p) => p.items) ?? [])].filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));

  if (q.isError && !items.length) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (q.isLoading) return <div className="space-y-2 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>;
  if (!items.length) return <Empty title="No activity yet">Launches, trades, relationship changes and authorizations appear here once confirmed and indexed.</Empty>;

  return (
    <div>
      <ol className="divide-y divide-line" aria-live="polite" aria-relevant="additions">
        {items.map((i) => {
          const Icon = ICON[i.type] ?? Link2;
          return (
            <li key={i.id} className={cx('flex gap-3 px-4 py-3', freshIds?.has(i.id) && 'animate-rise bg-iris-wash/30')}>
              <span className={cx('mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-surface-2',
                i.type === 'RELATIONSHIP' || i.type === 'AUTHORIZATION' ? 'text-iris-strong' : 'text-muted')}>
                <Icon className="size-3.5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-[10px] font-medium uppercase tracking-[0.12em] text-subtle">{LABEL[i.type]}</span>
                  <span className="text-[13px] text-fg">{i.title}</span>
                </div>
                {i.detail && <p className="mt-0.5 text-[12px] leading-snug text-muted">{i.detail}</p>}
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-subtle">
                  <time dateTime={i.at} title={dateTime(i.at)}>{timeAgo(i.at)}</time>
                  {i.slot != null && <span className="num">slot {i.slot.toLocaleString()}</span>}
                  {i.signature && <CopyKey value={i.signature} chars={5} className="!text-[11px]" />}
                  {i.mint && <Link href={`/coins/${i.mint}`} className="hover:text-fg">Coin →</Link>}
                  {i.humanSlug && <Link href={`/humans/${i.humanSlug}`} className="hover:text-fg">Profile →</Link>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {q.hasNextPage && (
        <div className="border-t border-line p-3 text-center">
          <Button size="sm" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load older activity</Button>
        </div>
      )}
    </div>
  );
}
