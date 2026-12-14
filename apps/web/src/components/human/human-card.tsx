/**
 * Human cards for the overview and the /humans directory.
 *   <HumanCard human={HumanSummary} />   — editorial grid card
 *   <HumanRow human={HumanSummary} />    — dense list row (render inside <HumanList>)
 * Identity status and linked-coin relationship counts are always shown separately:
 * a verified identity never implies that any linked coin is endorsed.
 */
'use client';

import Link from 'next/link';
import { Handshake, Users } from 'lucide-react';
import type { HumanSummary } from '@kintra/shared';
import { Avatar, IdentityBadge, SimulatedTag } from '@/components/domain';
import { cx, Delta, Tip } from '@/components/ui';
import { priceSol, sol } from '@/lib/format';
import { StarButton } from '@/components/overview/watchlist';

export function CoinCounts({ total, official, className }: { total: number; official: number; className?: string }) {
  const other = Math.max(0, total - official);
  return (
    <Tip content="Official = backed by a live, scoped authorization signed by the verified profile authority. Everything else is unofficial, pending, revoked or expired.">
      <span className={cx('inline-flex items-center gap-2 text-[11.5px] text-muted', className)} tabIndex={0}>
        <span className="inline-flex items-center gap-1"><Handshake className="size-3 text-iris-strong" aria-hidden /><span className="num text-fg">{official}</span> official</span>
        <span className="text-subtle" aria-hidden>·</span>
        <span className="inline-flex items-center gap-1"><Users className="size-3 text-subtle" aria-hidden /><span className="num text-fg">{other}</span> not official</span>
        <span className="sr-only">of {total} linked coins</span>
      </span>
    </Tip>
  );
}

function Category({ c }: { c: string }) {
  return <span className="eyebrow text-[10px]">{c}</span>;
}

export function HumanCard({ human: h, rank, className }: { human: HumanSummary; rank?: number; className?: string }) {
  const m = h.market;
  return (
    <article className={cx('group panel relative flex flex-col overflow-hidden transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-glow focus-within:border-line-strong', className)}>
      <div className="relative flex items-start gap-3.5 p-4 pb-3">
        <Avatar seed={h.avatarSeed} name={h.displayName} size={56} ring />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {rank != null && <span className="num text-[11px] text-subtle">#{rank}</span>}
            <Category c={h.category} />
          </div>
          <h3 className="display mt-1 truncate text-[24px] leading-tight text-fg">
            <Link href={`/humans/${h.slug}`} className="after:absolute after:inset-0 after:content-[''] focus-visible:outline-none group-hover:text-iris-strong transition-colors">
              {h.displayName}
            </Link>
          </h3>
          <div className="relative z-[1] mt-1.5"><IdentityBadge status={h.identityStatus} /></div>
        </div>
        <StarButton className="relative z-[1] -mr-1 -mt-1" item={{ kind: 'human', key: h.slug, label: h.displayName, seed: h.avatarSeed, symbol: h.symbol }} />
      </div>
      <p className="mb-3 line-clamp-2 px-4 text-xs leading-relaxed text-muted">{h.bio}</p>
      <dl className="mt-auto grid grid-cols-2 gap-x-3 gap-y-2 border-t border-line px-4 py-3">
        <div className="min-w-0">
          <dt className="eyebrow text-[9.5px]">{h.symbol ? `$${h.symbol}` : 'Human token'}</dt>
          <dd className="num mt-0.5 flex items-baseline gap-1.5 text-[13px] text-fg">
            {m ? <>{priceSol(m.priceLamportsX18)}<span className="text-[10px] text-subtle">SOL</span></> : <span className="text-subtle">No market</span>}
          </dd>
          {m && <dd className="mt-0.5 text-[11px]"><Delta bps={m.change24hBps} /> <span className="text-subtle">24h</span></dd>}
        </div>
        <div className="min-w-0 text-right">
          <dt className="eyebrow text-[9.5px]">Ecosystem vol 24h</dt>
          <dd className="num mt-0.5 text-[13px] text-fg">{sol(h.ecosystemVolume24hLamports)} <span className="text-[10px] text-subtle">SOL</span></dd>
          {h.attention && (
            <dd className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-muted">
              Attention <span className="num text-fg">{Math.round(h.attention.attention)}</span>
              {h.attention.simulated && <span className="sr-only">(simulated)</span>}
            </dd>
          )}
        </div>
      </dl>
      <div className="relative z-[1] flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface-2/40 px-4 py-2">
        <CoinCounts total={h.coinCount} official={h.officialCoinCount} />
        {h.isFictional && <span className="text-[10px] text-subtle">Fictional demo persona</span>}
      </div>
    </article>
  );
}

export function HumanList({ children, sortLabel }: { children: React.ReactNode; sortLabel?: string }) {
  return (
    <div className="panel overflow-x-auto">
      <table className="data-table min-w-[860px]">
        <caption className="sr-only">Humans{sortLabel ? `, sorted by ${sortLabel}` : ''}</caption>
        <thead>
          <tr>
            <th scope="col" className="w-8"><span className="sr-only">Watch</span></th>
            <th scope="col">Human</th>
            <th scope="col">Identity</th>
            <th scope="col" className="r">Price (SOL)</th>
            <th scope="col" className="r">24h</th>
            <th scope="col" className="r">Market cap</th>
            <th scope="col" className="r">Ecosystem vol</th>
            <th scope="col" className="r">Attention</th>
            <th scope="col">Linked coins</th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function HumanRow({ human: h }: { human: HumanSummary }) {
  const m = h.market;
  return (
    <tr>
      <td><StarButton item={{ kind: 'human', key: h.slug, label: h.displayName, seed: h.avatarSeed, symbol: h.symbol }} /></td>
      <td>
        <Link href={`/humans/${h.slug}`} className="group flex items-center gap-2.5">
          <Avatar seed={h.avatarSeed} name={h.displayName} size={32} />
          <span className="min-w-0">
            <span className="display block truncate text-[17px] text-fg group-hover:text-iris-strong">{h.displayName}</span>
            <span className="block text-[10.5px] uppercase tracking-[0.12em] text-subtle">{h.category}{h.symbol ? ` · $${h.symbol}` : ''}</span>
          </span>
        </Link>
      </td>
      <td><IdentityBadge status={h.identityStatus} /></td>
      <td className="r num">{m ? priceSol(m.priceLamportsX18) : '—'}</td>
      <td className="r">{m ? <Delta bps={m.change24hBps} /> : '—'}</td>
      <td className="r num">{m ? sol(m.marketCapLamports) : '—'}</td>
      <td className="r num">{sol(h.ecosystemVolume24hLamports)}</td>
      <td className="r num">
        {h.attention ? (
          <span className="inline-flex items-center gap-1.5">{Math.round(h.attention.attention)}{h.attention.simulated && <SimulatedTag className="!px-1">Sim</SimulatedTag>}</span>
        ) : '—'}
      </td>
      <td><CoinCounts total={h.coinCount} official={h.officialCoinCount} /></td>
    </tr>
  );
}

export function HumanCardSkeleton() {
  return (
    <div className="panel p-4">
      <div className="flex gap-3.5"><div className="skeleton size-14 rounded-full" /><div className="flex-1 space-y-2"><div className="skeleton h-3 w-16" /><div className="skeleton h-6 w-40" /><div className="skeleton h-4 w-28" /></div></div>
      <div className="skeleton mt-4 h-8" />
      <div className="skeleton mt-4 h-10" />
    </div>
  );
}


