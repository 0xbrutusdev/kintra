/**
 * Human profile sections:
 *   <LinkedCoins coins />            — grouped by relationship (official → unofficial → pending → revoked/expired)
 *   <Collaborations human collabs /> · <AuthorizationHistory items /> · <VaultSummary human /> · <Disclosures items />
 *   relationshipGroup(coin)          — the grouping rule (official ONLY when relationship.official)
 */
'use client';

import Link from 'next/link';
import { ArrowUpRight, CircleSlash, Gift } from 'lucide-react';
import { useState } from 'react';
import type { CoinSummary, CollaborationView, HumanDetail, AuthorizationView } from '@kintra/shared';
import { HumanChip, MarketStatusBadge, RelationshipBadge, TokenGlyph } from '@/components/domain';
import { Badge, CopyKey, cx, Delta, Empty, ProgressBar, Segmented } from '@/components/ui';
import { amount, bps, dateOnly, decimalsOf, priceSol, sol } from '@/lib/format';
import { MetricTh } from '@/components/ecosystem/rankings';
import { useWallet } from '@/lib/wallet';

export type RelGroup = 'official' | 'unofficial' | 'pending' | 'ended';
export function relationshipGroup(c: CoinSummary): RelGroup {
  if (c.relationship.official) return 'official';
  const s = c.relationship.status;
  if (s === 'AUTHORIZATION_PENDING') return 'pending';
  if (s === 'REVOKED' || s === 'EXPIRED') return 'ended';
  return 'unofficial'; // COMMUNITY_ASSOCIATED, or an "authorized" status with no live authorization
}
const GROUP_ORDER: RelGroup[] = ['official', 'unofficial', 'pending', 'ended'];
const GROUP_LABEL: Record<RelGroup, { title: string; note: string }> = {
  official: { title: 'Official', note: 'Backed by a live, scoped authorization signed by the verified profile authority. Revocable.' },
  unofficial: { title: 'Community · unofficial', note: 'Created by community members. The person has not authorized or endorsed these coins.' },
  pending: { title: 'Authorization pending', note: 'The creator asked for authorization. Until it is granted these coins are unofficial.' },
  ended: { title: 'Revoked or expired', note: 'A previous authorization was revoked or expired. Kept visible for the audit trail.' },
};

// ---------------------------------------------------------------- linked coins

export function LinkedCoins({ coins }: { coins: CoinSummary[] }) {
  const [filter, setFilter] = useState<'all' | RelGroup>('all');
  const counts = GROUP_ORDER.reduce((a, g) => ({ ...a, [g]: coins.filter((c) => relationshipGroup(c) === g).length }), {} as Record<RelGroup, number>);
  const groups = GROUP_ORDER.filter((g) => (filter === 'all' || filter === g) && counts[g] > 0);
  if (!coins.length) return <Empty title="No linked community coins yet">Anyone can launch an unofficial community coin for this profile, with a mandatory disclosure. Only the verified authority can make one official.</Empty>;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
        <Segmented label="Filter linked coins by relationship" size="sm" value={filter} onChange={setFilter} options={[
          { value: 'all', label: `All ${coins.length}` },
          { value: 'official', label: `Official ${counts.official}` },
          { value: 'unofficial', label: `Unofficial ${counts.unofficial}` },
          { value: 'pending', label: `Pending ${counts.pending}` },
          { value: 'ended', label: `Revoked/expired ${counts.ended}` },
        ]} />
      </div>
      {!groups.length ? <Empty title="No coins in this group" /> : (
        <div className="overflow-x-auto border-t border-line">
          <table className="data-table min-w-[900px]">
            <caption className="sr-only">Linked community coins grouped by relationship status</caption>
            <thead>
              <tr>
                <th scope="col">Coin</th>
                <th scope="col">Relationship</th>
                <MetricTh metric="priceSol" right />
                <MetricTh metric="change24h" label="24h" right />
                <MetricTh metric="volume24h" right />
                <MetricTh metric="liquidity" right />
                <MetricTh metric="bondingProgress" label="Progress" />
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g}>
                <tr className="!bg-transparent">
                  <th scope="rowgroup" colSpan={7} className={cx('!pt-4 !normal-case !tracking-normal', g === 'official' ? '!text-iris-strong' : g === 'ended' ? '!text-down' : '!text-silver')}>
                    <span className="text-[12px] font-semibold">{GROUP_LABEL[g].title}</span>
                    <span className="ml-2 text-[11px] font-normal text-subtle">{GROUP_LABEL[g].note}</span>
                  </th>
                </tr>
                {coins.filter((c) => relationshipGroup(c) === g).sort((a, b) => (BigInt(b.market.marketCapLamports) > BigInt(a.market.marketCapLamports) ? 1 : -1)).map((c) => (
                  <tr key={c.mint} className={cx(g === 'ended' && 'opacity-60 [&>td:first-child]:border-l-2 [&>td:first-child]:border-l-down/60', g === 'official' && '[&>td:first-child]:border-l-2 [&>td:first-child]:border-l-iris')}>
                    <td>
                      <Link href={`/coins/${c.mint}`} className="group flex items-center gap-2.5">
                        <TokenGlyph seed={c.imageSeed} symbol={c.symbol} size={30} />
                        <span className="min-w-0">
                          <span className={cx('block truncate text-[13px] font-medium text-fg group-hover:text-iris-strong', g === 'ended' && 'line-through decoration-down/60')}>{c.name}</span>
                          <span className="num text-[11px] text-subtle">${c.symbol}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="max-w-[260px]">
                      <RelationshipBadge relationship={c.relationship} />
                      <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-subtle">{c.relationship.disclosure}</p>
                    </td>
                    <td className="r num">{priceSol(c.market.priceLamportsX18)}</td>
                    <td className="r"><Delta bps={c.market.change24hBps} /></td>
                    <td className="r num">{sol(c.market.volume24hLamports)}</td>
                    <td className="r num">{sol(c.market.liquidityLamports)}</td>
                    <td className="w-36">
                      <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px] text-subtle"><MarketStatusBadge status={c.market.status} /><span className="num">{bps(c.market.progressBps, 0)}</span></div>
                      <ProgressBar bps={c.market.progressBps} tone={c.market.status === 'GRADUATED' ? 'up' : 'iris'} label={`${c.symbol} bonding progress`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- collaborations

export function Collaborations({ human, collabs }: { human: HumanDetail; collabs: CollaborationView[] }) {
  if (!collabs.length) return <Empty title="No collaborations">Collaborations are mutual links signed by the verified authorities of both humans.</Empty>;
  return (
    <ul className="divide-y divide-line">
      {collabs.map((c) => {
        const other = c.humanA.id === human.id ? c.humanB : c.humanA;
        return (
          <li key={c.id} className={cx('flex flex-wrap items-center gap-3 px-4 py-3', c.status === 'REVOKED' && 'opacity-60')}>
            <HumanChip human={other} size={30} showStatus className="min-w-0 flex-1" />
            <Badge tone={c.status === 'ACTIVE' ? 'iris' : c.status === 'PROPOSED' ? 'info' : 'down'} dashed={c.status === 'PROPOSED'} icon={c.status === 'REVOKED' ? <CircleSlash /> : undefined}>
              {c.status === 'ACTIVE' ? 'Active · both signed' : c.status === 'PROPOSED' ? 'Proposed · awaiting signature' : 'Revoked'}
            </Badge>
            <span className="text-[11px] text-subtle">{dateOnly(c.updatedAt)}</span>
            {c.note && <p className="basis-full text-xs text-muted">{c.note}</p>}
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------- authorizations

const SCOPE: Record<string, string> = { PROFILE_MANAGEMENT: 'Profile management', TOKEN_ASSOCIATION: 'Token association', REWARD_RECIPIENT: 'Reward recipient', COLLABORATION: 'Collaboration' };

export function AuthorizationHistory({ items }: { items: AuthorizationView[] }) {
  if (!items.length) return <Empty title="No authorizations granted">When the verified authority grants a scoped authorization it appears here permanently, including after revocation or expiry.</Empty>;
  const sorted = [...items].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-[760px]">
        <caption className="sr-only">Public authorization history, including revoked and expired authorizations</caption>
        <thead><tr><th scope="col">Scope</th><th scope="col">Token</th><th scope="col">Grantee</th><th scope="col">Status</th><th scope="col">Granted</th><th scope="col">Ends</th><th scope="col">Signature</th></tr></thead>
        <tbody>
          {sorted.map((a) => (
            <tr key={a.id} className={cx(a.status !== 'ACTIVE' && 'text-muted')}>
              <td className="text-[12.5px]">{SCOPE[a.scope] ?? a.scope}</td>
              <td>{a.mint ? <Link href={`/coins/${a.mint}`} className="num text-[12px] hover:text-iris-strong">${a.mintSymbol ?? '?'}</Link> : <span className="text-subtle">—</span>}</td>
              <td><CopyKey value={a.grantee} /></td>
              <td>
                <Badge tone={a.status === 'ACTIVE' ? 'iris' : a.status === 'REVOKED' ? 'down' : 'warn'} icon={a.status === 'REVOKED' ? <CircleSlash /> : undefined}>
                  {a.status === 'ACTIVE' ? 'Active' : a.status === 'REVOKED' ? 'Revoked' : 'Expired'}
                </Badge>
              </td>
              <td className="whitespace-nowrap text-[12px]">{dateOnly(a.createdAt)}</td>
              <td className="whitespace-nowrap text-[12px]">{a.revokedAt ? <>Revoked {dateOnly(a.revokedAt)}</> : a.expiresAt ? <>{a.status === 'EXPIRED' ? 'Expired' : 'Expires'} {dateOnly(a.expiresAt)}</> : <span className="text-subtle">No expiry</span>}</td>
              <td><CopyKey value={a.createdSignature} chars={5} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- vault

export function VaultSummary({ human }: { human: HumanDetail }) {
  const w = useWallet();
  const isAuthority = !!w.publicKey && w.publicKey === human.authority && human.identityStatus === 'IDENTITY_VERIFIED';
  const total = human.humanVault.reduce((s, b) => s + BigInt(b.lamportsEquivalent), 0n);
  return (
    <div className="space-y-3 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <div className="eyebrow">Accrued fee share</div>
          <div className="num mt-1 text-xl text-fg">{sol(total)} <span className="text-xs text-subtle">SOL equiv.</span></div>
        </div>
        <Gift className="size-5 text-subtle" aria-hidden />
      </div>
      {human.humanVault.length ? (
        <ul className="space-y-1.5 text-xs">
          {human.humanVault.map((b) => (
            <li key={b.mint} className="flex items-center justify-between gap-2">
              <span className="num text-muted">${b.symbol}</span>
              <span className="num text-fg">{amount(b.accrued, decimalsOf(b.mint))} <span className="text-subtle">accrued</span> · {amount(b.claimable, decimalsOf(b.mint))} <span className="text-subtle">claimable</span></span>
            </li>
          ))}
        </ul>
      ) : <p className="text-xs text-muted">No fees accrued yet.</p>}
      <p className="text-[11px] leading-relaxed text-subtle">
        The human share of trading fees accrues to a per-human vault. Only the verified profile authority can claim it
        {human.identityStatus !== 'IDENTITY_VERIFIED' && ' — this profile is not verified, so the balance stays in the vault until a claim is approved'}.
      </p>
      <Link href="/rewards" className={cx('inline-flex items-center gap-1 text-xs', isAuthority ? 'font-medium text-iris-strong' : 'text-muted hover:text-fg')}>
        {isAuthority ? 'You are the authority — claim in Rewards' : 'How rewards work'} <ArrowUpRight className="size-3" aria-hidden />
      </Link>
    </div>
  );
}

export function Disclosures({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-2 p-4 text-xs leading-relaxed text-muted">
      {items.map((d, i) => <li key={i} className="flex gap-2"><span className="mt-1.5 size-1 shrink-0 rounded-full bg-subtle" aria-hidden />{d}</li>)}
    </ul>
  );
}
