/**
 * Community coin presentation for the overview.
 *   <CoinRow coin={CoinSummary} />  — compact row with relationship label + market data
 * The relationship badge carries the API disclosure; "official" styling only via relationship.official.
 */
'use client';

import Link from 'next/link';
import type { CoinSummary } from '@kintra/shared';
import { HumanChip, MarketStatusBadge, RelationshipBadge, TokenGlyph } from '@/components/domain';
import { cx, Delta, ProgressBar } from '@/components/ui';
import { bps, priceSol, sol, timeAgo } from '@/lib/format';
import { StarButton } from './watchlist';

export function CoinRow({ coin: c, showAge, className, fresh }: { coin: CoinSummary; showAge?: boolean; className?: string; fresh?: boolean }) {
  const m = c.market;
  return (
    <li className={cx('group relative flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-surface-2', fresh && 'animate-rise bg-iris-wash/40', className)}>
      <TokenGlyph seed={c.imageSeed} symbol={c.symbol} size={34} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <Link href={`/coins/${c.mint}`} className="truncate text-[13px] font-medium text-fg hover:text-iris-strong">{c.name}</Link>
          <span className="num shrink-0 text-[11px] text-subtle">${c.symbol}</span>
          {c.moderation === 'FLAGGED' && <span className="text-[10px] text-warn">flagged</span>}
        </div>
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <HumanChip human={c.human} size={16} className="[&_span]:text-[11.5px]" />
          <RelationshipBadge relationship={c.relationship} short />
          {showAge && <span className="text-[10.5px] text-subtle">{timeAgo(c.createdAt)}</span>}
        </div>
      </div>
      <div className="hidden w-24 shrink-0 sm:block">
        <div className="flex items-center justify-between text-[10px] text-subtle"><MarketStatusBadge status={m.status} /><span className="num">{bps(m.progressBps, 0)}</span></div>
        <ProgressBar bps={m.progressBps} className="mt-1.5" tone={m.status === 'GRADUATED' ? 'up' : 'iris'} label={`${c.symbol} bonding progress`} />
      </div>
      <div className="w-[92px] shrink-0 text-right">
        <div className="num text-[13px] text-fg">{priceSol(m.priceLamportsX18)}</div>
        <div className="text-[11px]"><Delta bps={m.change24hBps} /></div>
      </div>
      <div className="hidden w-20 shrink-0 text-right md:block">
        <div className="num text-[12px] text-silver">{sol(m.marketCapLamports)}</div>
        <div className="text-[10px] text-subtle">mcap SOL</div>
      </div>
      <StarButton item={{ kind: 'coin', key: c.mint, label: c.name, seed: c.imageSeed, symbol: c.symbol }} />
    </li>
  );
}
