'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import type { RewardLedgerEntry } from '@kintra/shared';
import { api, type ApiError } from '@/lib/api';
import { amount, dateTime, decimalsOf, timeAgo } from '@/lib/format';
import { Badge, Button, CopyKey, Empty, ErrorState, Skeleton } from '@/components/ui';
import { ROLE_UI } from './fee-flow';

export function LedgerHistory({ wallet }: { wallet: string }) {
  const q = useInfiniteQuery<{ items: RewardLedgerEntry[]; nextCursor: string | null }, ApiError>({
    queryKey: ['getRewardHistory', { wallet }, 'infinite'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api('getRewardHistory', { params: { wallet }, query: { limit: 25, cursor: pageParam as string | undefined }, signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  if (q.isLoading) return <div className="space-y-2 p-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>;
  if (q.error) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  if (items.length === 0) return <Empty title="No ledger entries" icon={<ScrollText />}>Accruals appear here when a trade pays a fee share to this wallet; claims appear once confirmed on-chain.</Empty>;

  return (
    <div>
      <div className="overflow-x-auto">
        <table className="data-table min-w-[860px]">
          <caption className="sr-only">Append-only reward ledger for this wallet, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Time</th><th scope="col">Entry</th><th scope="col">Role</th><th scope="col" className="r">Amount</th>
              <th scope="col">Pool</th><th scope="col">Human</th><th scope="col">Signature</th><th scope="col" className="r">Slot</th><th scope="col" className="r">Fee config</th>
            </tr>
          </thead>
          <tbody>
            {items.map((e) => (
              <tr key={e.id}>
                <td className="text-xs text-muted" title={dateTime(e.at)}>{timeAgo(e.at)}</td>
                <td>{e.type === 'ACCRUAL' ? <Badge tone="info">Accrual</Badge> : <Badge tone="up">Claim</Badge>}</td>
                <td className="text-xs">
                  {e.role ? <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-[2px]" style={{ background: ROLE_UI[e.role].color }} />{ROLE_UI[e.role].label}</span> : <span className="text-subtle">—</span>}
                </td>
                <td className="r num">{e.type === 'CLAIM' ? '−' : '+'}{amount(e.amount, decimalsOf(e.mint))} <span className="text-subtle">{e.symbol}</span></td>
                <td>{e.pool ? <CopyKey value={e.pool} /> : <span className="text-subtle">—</span>}</td>
                <td className="text-xs text-muted">{e.humanSlug ?? '—'}</td>
                <td><CopyKey value={e.signature} chars={5} /></td>
                <td className="r num text-xs text-muted">{e.slot.toLocaleString()}</td>
                <td className="r num text-xs text-muted">{e.feeConfigVersion === null ? '—' : `v${e.feeConfigVersion}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[11px] text-subtle">
        <span>Entries are never edited or deleted; corrections are new entries.</span>
        {q.hasNextPage ? <Button size="sm" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>Load more</Button> : <span>End of ledger</span>}
      </div>
    </div>
  );
}
