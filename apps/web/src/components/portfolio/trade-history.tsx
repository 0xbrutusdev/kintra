'use client';

import Link from 'next/link';
import { Fragment, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, History } from 'lucide-react';
import { FAILURE_CLASSES, classifyFailure, NATIVE_MINT, type Trade } from '@kintra/shared';
import { api, type ApiError } from '@/lib/api';
import { amount, bps, dateTime, decimalsOf, priceSol, shortKey, sol, timeAgo } from '@/lib/format';
import { Badge, Button, CopyKey, cx, Empty, ErrorState, Skeleton } from '@/components/ui';

const PAGE = 20;

export function TradeHistory({ wallet }: { wallet: string }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const q = useInfiniteQuery<{ items: Trade[]; nextCursor: string | null }, ApiError>({
    queryKey: ['listTrades', { wallet }, 'infinite'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api('listTrades', { query: { wallet, limit: PAGE, cursor: pageParam as string | undefined }, signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const trades = q.data?.pages.flatMap((p) => p.items) ?? [];
  const toggle = (sig: string) => setOpen((s) => { const n = new Set(s); if (n.has(sig)) n.delete(sig); else n.add(sig); return n; });

  if (q.isLoading) return <div className="space-y-2 p-4">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>;
  if (q.error) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  if (trades.length === 0) return <Empty title="No trades yet" icon={<History />}>Trades this wallet signs appear here once the indexer has read them from the chain.</Empty>;

  const sym = (t: Trade, mint: string) => (mint === NATIVE_MINT ? 'SOL' : mint === t.mint ? t.symbol : shortKey(mint));

  return (
    <div>
      <div className="overflow-x-auto">
        <table className="data-table min-w-[820px]">
          <caption className="sr-only">Trade history for this wallet. Expand a row to see each route leg.</caption>
          <thead>
            <tr>
              <th scope="col" className="w-8"><span className="sr-only">Expand</span></th>
              <th scope="col">Time</th>
              <th scope="col">Side</th>
              <th scope="col">Asset</th>
              <th scope="col" className="r">Paid</th>
              <th scope="col" className="r">Received</th>
              <th scope="col" className="r">Eff. price (SOL)</th>
              <th scope="col">Status</th>
              <th scope="col">Signature</th>
            </tr>
          </thead>
          <tbody>
            {trades.map((t) => {
              const isOpen = open.has(t.signature);
              const failure = t.errorCode ? FAILURE_CLASSES[classifyFailure(t.errorCode)] : null;
              return (
                <Fragment key={t.signature}>
                  <tr className={cx(isOpen && 'bg-surface-2')}>
                    <td>
                      <button type="button" onClick={() => toggle(t.signature)} aria-expanded={isOpen} aria-controls={`legs-${t.signature}`} aria-label={`${isOpen ? 'Hide' : 'Show'} route legs`} className="rounded-sm p-0.5 text-muted hover:bg-surface-3 hover:text-fg">
                        {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                      </button>
                    </td>
                    <td className="text-xs text-muted" title={dateTime(t.blockTime)}>{timeAgo(t.blockTime)}</td>
                    <td><Badge tone={t.side === 'buy' ? 'up' : 'down'}>{t.side === 'buy' ? 'Buy' : 'Sell'}</Badge></td>
                    <td><Link href={`/coins/${t.mint}`} className="num text-[13px] text-fg hover:text-iris-strong">{t.symbol}</Link></td>
                    <td className="r num">{amount(t.inputAmount, decimalsOf(t.inputMint))} <span className="text-subtle">{sym(t, t.inputMint)}</span></td>
                    <td className="r num">{amount(t.outputAmount, decimalsOf(t.outputMint))} <span className="text-subtle">{sym(t, t.outputMint)}</span></td>
                    <td className="r num">{t.effectivePriceLamportsX18 === '0' ? '—' : priceSol(t.effectivePriceLamportsX18)}</td>
                    <td>{t.status === 'CONFIRMED' ? <Badge tone="up">Confirmed</Badge> : <Badge tone="down" title={failure?.hint}>Failed{failure ? ` · ${failure.title}` : ''}</Badge>}</td>
                    <td><CopyKey value={t.signature} chars={5} /></td>
                  </tr>
                  {isOpen && (
                    <tr id={`legs-${t.signature}`} className="bg-surface-2/60 hover:bg-surface-2/60">
                      <td />
                      <td colSpan={8} className="py-3">
                        <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-subtle">
                          <span>slot <span className="num text-muted">{t.slot.toLocaleString()}</span></span>
                          <span>SOL side <span className="num text-muted">{sol(t.lamportsAmount)} SOL</span></span>
                          <span>{t.legs.length === 2 ? 'Two-hop route, one atomic transaction' : `${t.legs.length}-leg route`}</span>
                          <span className="num">{t.signature}</span>
                        </div>
                        <table className="data-table text-xs">
                          <caption className="sr-only">Route legs</caption>
                          <thead><tr><th scope="col">Leg</th><th scope="col">Pool</th><th scope="col">Side</th><th scope="col" className="r">In</th><th scope="col" className="r">Out</th><th scope="col" className="r">Fee</th><th scope="col" className="r">Impact</th></tr></thead>
                          <tbody>
                            {t.legs.map((l) => (
                              <tr key={l.legIndex}>
                                <td className="num">{l.legIndex + 1}</td>
                                <td><CopyKey value={l.pool} /></td>
                                <td className="capitalize">{l.side}</td>
                                <td className="r num">{amount(l.amountIn, decimalsOf(l.inputMint))} <span className="text-subtle">{sym(t, l.inputMint)}</span></td>
                                <td className="r num">{amount(l.amountOut, decimalsOf(l.outputMint))} <span className="text-subtle">{sym(t, l.outputMint)}</span></td>
                                <td className="r num">{amount(l.fee, decimalsOf(l.feeMint))} <span className="text-subtle">{sym(t, l.feeMint)}</span></td>
                                <td className="r num">{bps(l.priceImpactBps)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[11px] text-subtle">
        <span>{trades.length} trade{trades.length === 1 ? '' : 's'} shown · newest first</span>
        {q.hasNextPage ? <Button size="sm" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>Load more</Button> : <span>End of history</span>}
      </div>
    </div>
  );
}
