'use client';

import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, Link2, Wallet } from 'lucide-react';
import { channels, type Portfolio } from '@kintra/shared';
import { useApiMeta } from '@/lib/api';
import { useChannel } from '@/lib/realtime';
import { useWallet } from '@/lib/wallet';
import { priceSol, sol, tokens } from '@/lib/format';
import { Freshness, Metric, TokenGlyph, Avatar, WalletGate } from '@/components/domain';
import { Badge, Callout, Card, CardHeader, CopyKey, Delta, Empty, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { MetricHeader } from '@/components/pulse/bits';
import { Allocation } from './allocation';
import { TradeHistory } from './trade-history';

export function PortfolioView() {
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Your wallet" title="Portfolio">
        Balances are read from the chain, not from KINTRA&apos;s database, and valued at each token&apos;s current effective SOL price.
      </PageHeader>
      <Card>
        <WalletGate title="Connect a wallet to see your portfolio">
          <PortfolioBody />
        </WalletGate>
      </Card>
    </div>
  );
}

function PortfolioBody() {
  const w = useWallet();
  const wallet = w.publicKey!;
  const qc = useQueryClient();
  const q = useApiMeta('getPortfolio', { params: { wallet } }, { refetchInterval: 15_000 });
  useChannel(channels.trades, (e) => {
    if (e.type === 'trade' && e.payload.wallet === wallet) {
      void qc.invalidateQueries({ queryKey: ['getPortfolio'] });
      void qc.invalidateQueries({ queryKey: ['listTrades'] });
    }
  });

  if (q.isLoading) return <div className="grid gap-3 p-5 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}<Skeleton className="h-64 sm:col-span-3" /></div>;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const p = q.data.data;
  return <Loaded p={p} asOf={q.data.meta.asOf} slot={q.data.meta.slot} />;
}

function Loaded({ p, asOf, slot }: { p: Portfolio; asOf: string; slot: number | null }) {
  const holdingsValue = p.holdings.reduce((t, h) => t + BigInt(h.valueLamports), 0n);
  const lamports = BigInt(p.lamports);
  const total = lamports + holdingsValue;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div className="flex items-center gap-2 text-xs text-muted"><Wallet className="size-3.5" aria-hidden /><span>Wallet</span><CopyKey value={p.wallet} chars={6} /></div>
        <Freshness asOf={asOf} slot={slot} />
      </div>
      <div className="grid gap-px border-b border-line bg-line sm:grid-cols-3">
        <div className="bg-surface-1 px-5 py-4">
          <Metric label="Total value (SOL)" value={sol(total)} size="lg" sub="SOL balance + token balances × current effective SOL price" />
        </div>
        <div className="bg-surface-1 px-5 py-4"><Metric label="SOL balance" value={sol(lamports)} size="lg" sub="Native lamports on the cluster" /></div>
        <div className="bg-surface-1 px-5 py-4"><Metric metric="priceSol" label="Token holdings (SOL)" value={sol(holdingsValue)} size="lg" sub={`${p.holdings.length} token${p.holdings.length === 1 ? '' : 's'} · spot valuation, not realisable liquidity`} /></div>
      </div>
      {p.totalValueLamports !== total.toString() && p.totalValueLamports !== holdingsValue.toString() && (
        <Callout tone="warn" className="m-4" title="Valuation mismatch">The API reported a total of {sol(p.totalValueLamports)} SOL, which differs from the sum of the balances shown. Figures below are computed from the per-asset chain balances.</Callout>
      )}

      <div className="grid gap-px bg-line lg:grid-cols-[1fr_320px]">
        <section aria-labelledby="holdings-title" className="min-w-0 bg-surface-1">
          <CardHeader title={<span id="holdings-title">Holdings</span>} action={<span className="inline-flex items-center gap-1 text-[11px] text-subtle"><Link2 className="size-3" aria-hidden />read from chain token accounts</span>} />
          {p.holdings.length === 0 ? (
            <Empty title="No tokens yet" icon={<ArrowRightLeft />} action={<Link href="/markets" className="text-xs text-iris-strong hover:underline">Browse markets</Link>}>This wallet holds no human tokens or community coins.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table min-w-[720px]">
                <caption className="sr-only">Token holdings valued in SOL</caption>
                <thead>
                  <tr>
                    <th scope="col">Token</th>
                    <th scope="col">Kind</th>
                    <th scope="col">Human</th>
                    <th scope="col" className="r">Amount</th>
                    <th scope="col" className="r"><MetricHeader metric="priceSol" /></th>
                    <th scope="col" className="r">Value (SOL)</th>
                    <th scope="col" className="r"><MetricHeader metric="change24h" /></th>
                    <th scope="col"><span className="sr-only">Trade</span></th>
                  </tr>
                </thead>
                <tbody>
                  {p.holdings.map((h) => {
                    const href = h.kind === 'COMMUNITY' ? `/coins/${h.mint}` : `/humans/${h.humanSlug}`;
                    return (
                      <tr key={h.mint}>
                        <td>
                          <div className="flex items-center gap-2.5">
                            {h.kind === 'HUMAN' ? <Avatar seed={h.imageSeed} name={h.name} size={26} /> : <TokenGlyph seed={h.imageSeed} symbol={h.symbol} size={26} />}
                            <div className="min-w-0">
                              <div className="truncate text-[13px] font-medium text-fg">{h.name}</div>
                              <div className="num text-[11px] text-subtle">{h.symbol}</div>
                            </div>
                          </div>
                        </td>
                        <td><Badge tone={h.kind === 'HUMAN' ? 'silver' : 'neutral'}>{h.kind === 'HUMAN' ? 'Human token' : 'Community coin'}</Badge></td>
                        <td><Link href={`/humans/${h.humanSlug}`} className="text-xs text-muted hover:text-iris-strong">{h.humanSlug}</Link></td>
                        <td className="r num">{tokens(h.amount)}</td>
                        <td className="r num">{priceSol(h.priceLamportsX18)}</td>
                        <td className="r num text-fg">{sol(h.valueLamports)}</td>
                        <td className="r"><Delta bps={h.change24hBps} /></td>
                        <td className="r"><Link href={href} className="inline-flex items-center gap-1 rounded-sm border border-line-strong px-2 py-1 text-[11px] text-silver hover:bg-surface-3 hover:text-fg" aria-label={`Trade ${h.symbol}`}><ArrowRightLeft className="size-3" aria-hidden />Trade</Link></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section aria-labelledby="alloc-title" className="bg-surface-1 px-4 pb-4">
          <CardHeader className="px-0" title={<span id="alloc-title">Allocation</span>} eyebrow="by SOL value" />
          <Allocation slices={[{ key: 'sol', label: 'SOL', lamports }, ...p.holdings.map((h) => ({ key: h.mint, label: h.symbol, lamports: BigInt(h.valueLamports) }))]} />
          <p className="mt-3 text-[11px] leading-relaxed text-subtle">Valuations use spot effective SOL prices. Selling would move the price; shallow pools return less than the value shown.</p>
        </section>
      </div>

      <section aria-labelledby="trades-title" className="border-t border-line">
        <CardHeader title={<span id="trades-title">Trade history</span>} eyebrow="Confirmed and failed transactions from this wallet" />
        <TradeHistory wallet={p.wallet} />
      </section>
    </div>
  );
}
