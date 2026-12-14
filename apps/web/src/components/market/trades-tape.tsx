/**
 * Live trade tape for one mint: confirmed trades from `listTrades`, with new trades from
 * channels.coin(mint) prepended (deduplicated by signature). New rows animate in via CSS
 * (`animate-rise`), which the global reduced-motion rules neutralise.
 */
'use client';

import { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { channels, type Trade } from '@kintra/shared';
import { useApi } from '@/lib/api';
import { priceSol, shortKey, sol, timeAgo, tokens } from '@/lib/format';
import { useChannel } from '@/lib/realtime';
import { Card, CardHeader, cx, Empty, ErrorState, Skeleton } from '@/components/ui';
import { Freshness } from '@/components/domain';
import { useNow } from './hooks';

const MAX_ROWS = 50;

export function TradesTape({ mint, symbol, className, maxHeight = 520 }: { mint: string; symbol: string; className?: string; maxHeight?: number }) {
  const initial = useApi('listTrades', { query: { mint, limit: 30 } }, { refetchInterval: 30_000 });
  const [live, setLive] = useState<Trade[]>([]);
  const now = useNow(5000);

  useChannel(channels.coin(mint), (e) => {
    if (e.type !== 'trade' || e.payload.mint !== mint || e.payload.status !== 'CONFIRMED') return;
    setLive((l) => (l.some((t) => t.signature === e.payload.signature) ? l : [e.payload, ...l].slice(0, MAX_ROWS)));
  });

  const liveSigs = useMemo(() => new Set(live.map((t) => t.signature)), [live]);
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: Trade[] = [];
    for (const t of [...live, ...(initial.data?.items ?? [])]) {
      if (seen.has(t.signature) || t.status !== 'CONFIRMED') continue;
      seen.add(t.signature);
      out.push(t);
    }
    return out.sort((a, b) => b.slot - a.slot).slice(0, MAX_ROWS);
  }, [live, initial.data]);

  return (
    <Card className={cx('flex flex-col overflow-hidden', className)}>
      <CardHeader eyebrow="Tape" title="Recent trades" action={<Freshness slot={rows[0]?.slot ?? null} />} />
      {initial.isLoading ? (
        <div className="space-y-2 px-4 pb-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-6" />)}</div>
      ) : initial.isError && !rows.length ? (
        <ErrorState error={initial.error} retry={() => void initial.refetch()} />
      ) : !rows.length ? (
        <Empty title="No trades yet">The first confirmed trade will appear here live.</Empty>
      ) : (
        <div className="overflow-auto" style={{ maxHeight }}>
          <table className="data-table !text-[12px]">
            <caption className="sr-only">Recent confirmed trades for {symbol}, newest first</caption>
            <thead className="sticky top-0 z-[1] bg-surface-1">
              <tr>
                <th scope="col">Side</th>
                <th scope="col" className="r">{symbol}</th>
                <th scope="col" className="r">SOL</th>
                <th scope="col" className="r hidden sm:table-cell">Price</th>
                <th scope="col" className="hidden md:table-cell">Wallet</th>
                <th scope="col" className="r">Time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const buy = t.side === 'buy';
                const tokenAmt = buy ? t.outputAmount : t.inputAmount;
                return (
                  <tr key={t.signature} className={cx(liveSigs.has(t.signature) && 'animate-rise')}>
                    <td className="!py-1.5">
                      <span className={cx('inline-flex items-center gap-0.5 font-medium', buy ? 'text-up' : 'text-down')}>
                        {buy ? <ArrowUpRight className="size-3" aria-hidden /> : <ArrowDownRight className="size-3" aria-hidden />}
                        {buy ? 'Buy' : 'Sell'}
                      </span>
                    </td>
                    <td className="r num !py-1.5">{tokens(tokenAmt)}</td>
                    <td className="r num !py-1.5 text-silver">{sol(t.lamportsAmount)}</td>
                    <td className="r num !py-1.5 hidden text-muted sm:table-cell">{priceSol(t.effectivePriceLamportsX18)}</td>
                    <td className="num !py-1.5 hidden text-muted md:table-cell" title={t.wallet}>{shortKey(t.wallet)}</td>
                    <td className="r !py-1.5 text-[11px] text-subtle whitespace-nowrap"><time dateTime={t.blockTime}>{timeAgo(t.blockTime, now)}</time></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
