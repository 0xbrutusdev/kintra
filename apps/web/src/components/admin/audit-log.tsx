'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { Lock, ScrollText } from 'lucide-react';
import { api, type ApiError } from '@/lib/api';
import { dateTime, shortKey } from '@/lib/format';
import { Button, CopyKey, Empty, ErrorState, Skeleton } from '@/components/ui';

const PAGE = 50;

/** Append-only audit log: read-only by construction — there is no edit or delete affordance (nor API route). */
export function AuditLog() {
  const q = useInfiniteQuery({
    queryKey: ['adminListActions', 'infinite'],
    queryFn: ({ pageParam, signal }) => api('adminListActions', { query: { cursor: pageParam, limit: PAGE }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="panel">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <h3 className="text-[13.5px] font-semibold">Audit log</h3>
          <p className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-muted"><Lock className="size-3" aria-hidden /> Append-only. Entries cannot be edited or deleted from this console or the API; corrections are recorded as new entries.</p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => void q.refetch()} loading={q.isRefetching && !q.isFetchingNextPage}>Refresh</Button>
      </header>
      {q.isLoading ? <div className="p-4"><Skeleton className="h-40" /></div>
        : q.isError ? <ErrorState error={q.error as ApiError} retry={() => void q.refetch()} />
        : rows.length === 0 ? <Empty title="No admin actions recorded yet" icon={<ScrollText />} />
        : (
          <div className="overflow-x-auto">
            <table className="data-table" aria-label="Admin audit log (read-only)">
              <thead><tr><th>When</th><th>Operator</th><th>Action</th><th>Entity</th><th>Reason</th><th>Chain signature</th></tr></thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td className="num whitespace-nowrap text-[11.5px] text-muted" title={a.createdAt}>{dateTime(a.createdAt)}</td>
                    <td className="num text-[11.5px]" title={a.admin}>{shortKey(a.admin)}</td>
                    <td className="text-[12px] font-medium">{a.action.replaceAll('_', ' ').toLowerCase()}</td>
                    <td className="text-[11.5px] text-muted">{a.entityType} <span className="num" title={a.entityId}>{shortKey(a.entityId, 6)}</span></td>
                    <td className="max-w-md text-[12px] text-silver">{a.reason}</td>
                    <td>{a.signature ? <CopyKey value={a.signature} chars={6} /> : <span className="text-[11px] text-subtle">off-chain</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {q.hasNextPage && (
        <div className="border-t border-line p-3 text-center">
          <Button size="sm" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>Load older entries</Button>
        </div>
      )}
    </div>
  );
}
