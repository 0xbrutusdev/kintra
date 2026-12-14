/**
 * Overview building blocks.
 *   <StatTile metric|def value />  · <TradeTape trades />  · <AttentionMovers rows />  · <WatchlistPanel overview />
 */
'use client';

import Link from 'next/link';
import { Star, X } from 'lucide-react';
import type { LeaderboardRow, MetricDef, MetricKey, Overview, Trade } from '@kintra/shared';
import { Avatar, HumanChip, Metric, SimulatedTag, TokenGlyph } from '@/components/domain';
import { cx, Delta, Empty, InfoPopover } from '@/components/ui';
import { priceSol, shortKey, sol, timeAgo } from '@/lib/format';
import { useWatchlist } from './watchlist';

// ---------- stats ----------

export function StatTile({ metric, def, value, sub, className }: { metric?: MetricKey; def?: MetricDef; value: React.ReactNode; sub?: React.ReactNode; className?: string }) {
  if (metric) return <Metric metric={metric} value={value} sub={sub} className={cx('px-4 py-3', className)} />;
  return (
    <Metric
      className={cx('px-4 py-3', className)}
      value={value}
      sub={sub}
      label={
        <span className="inline-flex items-center gap-1">
          {def!.label}
          <InfoPopover label={`Definition: ${def!.label}`}>
            <p className="mb-1 font-semibold text-fg">{def!.label}</p>
            <p>{def!.definition}</p>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-subtle">
              <dt>Source</dt><dd className="text-muted">{def!.source}</dd>
              <dt>Window</dt><dd className="text-muted">{def!.window}</dd>
            </dl>
          </InfoPopover>
        </span>
      }
    />
  );
}

export const LOCAL_DEFS = {
  humans: { label: 'Humans', definition: 'Human profiles in the registry, any identity status. Seed personas are fictional.', source: 'Human registry (indexed)', window: 'All time' },
  coins: { label: 'Community coins', definition: 'Community coins launched against a human profile, in any relationship status.', source: 'Ecosystem registry (indexed)', window: 'All time' },
  graduated: { label: 'Graduated', definition: 'Markets whose real quote reserve reached the graduation threshold. Graduation changes the fee schedule.', source: 'On-chain pool state (indexed)', window: 'All time' },
} satisfies Record<string, MetricDef>;

// ---------- trades ----------

export function TradeTape({ trades, freshSigs }: { trades: Trade[]; freshSigs?: Set<string> }) {
  if (!trades.length) return <Empty title="No confirmed trades yet">Trades appear here as soon as they are confirmed on-chain and indexed.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-[560px]">
        <caption className="sr-only">Recent confirmed trades, newest first</caption>
        <thead>
          <tr><th scope="col">Time</th><th scope="col">Side</th><th scope="col">Asset</th><th scope="col" className="r">SOL</th><th scope="col" className="r">Price (SOL)</th><th scope="col">Wallet</th></tr>
        </thead>
        <tbody aria-live="polite" aria-relevant="additions">
          {trades.map((t) => (
            <tr key={t.signature} className={cx(freshSigs?.has(t.signature) && (t.side === 'buy' ? 'animate-flash-up' : 'animate-flash-down'))}>
              <td className="whitespace-nowrap text-[11.5px] text-muted"><time dateTime={t.blockTime}>{timeAgo(t.blockTime)}</time></td>
              <td><span className={cx('text-[11px] font-semibold uppercase tracking-wide', t.side === 'buy' ? 'text-up' : 'text-down')}>{t.side === 'buy' ? '▲ Buy' : '▼ Sell'}</span></td>
              <td><Link href={`/coins/${t.mint}`} className="num text-[12.5px] text-fg hover:text-iris-strong">${t.symbol}</Link>{t.legs.length > 1 && <span className="ml-1.5 text-[10px] text-subtle">2-leg</span>}</td>
              <td className="r num">{t.lamportsAmount === '0' ? '—' : sol(t.lamportsAmount)}</td>
              <td className="r num">{priceSol(t.effectivePriceLamportsX18)}</td>
              <td className="num text-[11.5px] text-muted" title={t.wallet}>{shortKey(t.wallet)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- attention ----------

function pts(n: number | null) {
  if (n == null) return <span className="text-subtle">—</span>;
  return <span className={cx('num', n > 0 ? 'text-up' : n < 0 ? 'text-down' : 'text-muted')}>{n > 0 ? '+' : n < 0 ? '−' : ''}{Math.abs(n).toFixed(1)}</span>;
}

export function AttentionMovers({ rows }: { rows: LeaderboardRow[] }) {
  if (!rows.length) return <Empty title="No attention snapshots yet" />;
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => (
        <li key={r.human.id} className="flex items-center gap-3 px-4 py-2.5">
          <span className="num w-5 text-[11px] text-subtle">{r.rank}</span>
          <HumanChip human={r.human} size={26} className="min-w-0 flex-1" />
          {r.simulated && <SimulatedTag className="hidden sm:inline-flex" />}
          <div className="w-14 text-right">
            <div className="num text-[13px] text-fg">{Math.round(r.attention)}</div>
            <div className="text-[10px] text-subtle">attention</div>
          </div>
          <div className="w-14 text-right">
            <div className="text-[13px]">{pts(r.change24h)}</div>
            <div className="text-[10px] text-subtle">24h pts</div>
          </div>
          <div className="hidden w-14 text-right sm:block">
            <div className="num text-[13px] text-silver">{Math.round(r.confidence * 100)}%</div>
            <div className="text-[10px] text-subtle">confidence</div>
          </div>
        </li>
      ))}
    </ul>
  );
}

// ---------- watchlist ----------

export function WatchlistPanel({ overview }: { overview?: Overview }) {
  const { items, ready, remove } = useWatchlist();
  if (!ready) return <div className="space-y-2 p-4"><div className="skeleton h-8" /><div className="skeleton h-8" /></div>;
  if (!items.length) {
    return (
      <Empty title="Your watchlist is empty" icon={<Star />}>
        Tap the star on any human or coin card to pin it here. Your watchlist is stored only in this browser — it is never sent to KINTRA.
      </Empty>
    );
  }
  const humans = new Map((overview?.trendingHumans ?? []).map((h) => [h.slug, h]));
  const coins = new Map([...(overview?.trendingCoins ?? []), ...(overview?.newLaunches ?? [])].map((c) => [c.mint, c]));
  return (
    <ul className="divide-y divide-line">
      {items.map((i) => {
        const h = i.kind === 'human' ? humans.get(i.key) : undefined;
        const c = i.kind === 'coin' ? coins.get(i.key) : undefined;
        const m = h?.market ?? c?.market ?? null;
        const href = i.kind === 'human' ? `/humans/${i.key}` : `/coins/${i.key}`;
        return (
          <li key={`${i.kind}:${i.key}`} className="flex items-center gap-3 px-4 py-2">
            {i.kind === 'human' ? <Avatar seed={i.seed} name={i.label} size={26} /> : <TokenGlyph seed={i.seed} symbol={i.symbol ?? '?'} size={26} />}
            <Link href={href} className="min-w-0 flex-1">
              <span className={cx('block truncate text-fg hover:text-iris-strong', i.kind === 'human' ? 'display text-[16px]' : 'text-[13px] font-medium')}>{i.label}</span>
              <span className="block text-[10.5px] text-subtle">{i.kind === 'human' ? 'Human' : 'Community coin'}{i.symbol ? ` · $${i.symbol}` : ''}</span>
            </Link>
            {m ? (
              <div className="text-right">
                <div className="num text-[12.5px]">{priceSol(m.priceLamportsX18)} <span className="text-[10px] text-subtle">SOL</span></div>
                <div className="text-[11px]"><Delta bps={m.change24hBps} /></div>
              </div>
            ) : <span className="text-[10.5px] text-subtle">Open for live price</span>}
            <button type="button" onClick={() => remove(i.kind, i.key)} aria-label={`Remove ${i.label} from watchlist`} className="rounded-sm p-1 text-subtle hover:bg-surface-3 hover:text-fg">
              <X className="size-3.5" aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
