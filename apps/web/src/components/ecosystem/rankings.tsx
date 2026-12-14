/**
 * Ecosystem rankings.
 *   <EcosystemTable rows={EcosystemSummary[]} compact? />
 *   <MetricTh metric="volume24h" right />   — table header with the metric's definition popover
 */
'use client';

import Link from 'next/link';
import { METRICS, type EcosystemSummary, type MetricKey } from '@kintra/shared';
import { Avatar, IdentityBadge } from '@/components/domain';
import { cx, InfoPopover } from '@/components/ui';
import { sol } from '@/lib/format';
import { solMagnitude } from './util';

export function MetricTh({ metric, label, right, className }: { metric: MetricKey; label?: string; right?: boolean; className?: string }) {
  const d = METRICS[metric];
  return (
    <th scope="col" className={cx(right && 'r', className)}>
      <span className={cx('inline-flex items-center gap-1', right && 'justify-end')}>
        {label ?? d.label}
        <InfoPopover label={`Definition: ${d.label}`}>
          <p className="mb-1 font-semibold normal-case tracking-normal text-fg">{d.label}</p>
          <p className="normal-case tracking-normal">{d.definition}</p>
          <p className="mt-2 normal-case tracking-normal text-subtle">Source: {d.source} · Window: {d.window}</p>
        </InfoPopover>
      </span>
    </th>
  );
}

function InfoTh({ label, children, right }: { label: string; children: React.ReactNode; right?: boolean }) {
  return (
    <th scope="col" className={cx(right && 'r')}>
      <span className={cx('inline-flex items-center gap-1', right && 'justify-end')}>
        {label}
        <InfoPopover label={`About: ${label}`}><div className="normal-case tracking-normal">{children}</div></InfoPopover>
      </span>
    </th>
  );
}

export function EcosystemTable({ rows, compact, caption = 'Ecosystem rankings' }: { rows: EcosystemSummary[]; compact?: boolean; caption?: string }) {
  const maxVol = Math.max(1e-9, ...rows.map((r) => solMagnitude(r.volume24hLamports)));
  return (
    <div className="overflow-x-auto">
      <table className={cx('data-table', compact ? 'min-w-[560px]' : 'min-w-[980px]')}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="w-10">#</th>
            <th scope="col">Human</th>
            <InfoTh label="Coins" right>Community coins linked to this human, in any relationship status (official, unofficial, pending, revoked or expired).</InfoTh>
            <InfoTh label="Official" right>Coins whose relationship is backed by a live, scoped authorization signed by the verified profile authority. Identity verification alone does not make a coin official.</InfoTh>
            {!compact && <InfoTh label="Collabs" right>Human-to-human collaborations recorded on-chain (proposed or active).</InfoTh>}
            <MetricTh metric="ecosystemVolume" label="24h volume" right />
            {!compact && <MetricTh metric="liquidity" right />}
            {!compact && <MetricTh metric="marketCap" right />}
            <MetricTh metric="activeTraders" label="Traders" right />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const w = Math.round((solMagnitude(r.volume24hLamports) / maxVol) * 100);
            return (
              <tr key={r.human.id}>
                <td className="num text-subtle">{r.rank}</td>
                <td>
                  <Link href={`/ecosystems/${r.human.slug}`} className="group flex min-w-0 items-center gap-2.5">
                    <Avatar seed={r.human.avatarSeed} name={r.human.displayName} size={compact ? 26 : 32} />
                    <span className="min-w-0">
                      <span className="display block truncate text-[16px] text-fg group-hover:text-iris-strong">{r.human.displayName}</span>
                      {!compact && <span className="block text-[10.5px] uppercase tracking-[0.12em] text-subtle">{r.human.category}</span>}
                    </span>
                  </Link>
                  {!compact && <div className="mt-1"><IdentityBadge status={r.human.identityStatus} explain={false} /></div>}
                </td>
                <td className="r num">{r.coinCount}</td>
                <td className="r num"><span className={r.officialCoinCount > 0 ? 'text-iris-strong' : 'text-subtle'}>{r.officialCoinCount}</span></td>
                {!compact && <td className="r num">{r.collaborationCount}</td>}
                <td className="r">
                  <div className="num">{sol(r.volume24hLamports)} <span className="text-[10px] text-subtle">SOL</span></div>
                  <div className="ml-auto mt-1 h-[3px] w-20 overflow-hidden rounded-full bg-surface-4" aria-hidden><div className="h-full bg-iris/70" style={{ width: `${w}%` }} /></div>
                </td>
                {!compact && <td className="r num">{sol(r.liquidityLamports)}</td>}
                {!compact && <td className="r num">{sol(r.marketCapLamports)}</td>}
                <td className="r num">{r.traders24h.toLocaleString()}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
