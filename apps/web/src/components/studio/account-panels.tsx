'use client';

import Link from 'next/link';
import { useState } from 'react';
import { FileCheck2, Gift, Rocket } from 'lucide-react';
import type { ClaimView, CoinSummary, Studio } from '@kintra/shared';
import { api, useApi } from '@/lib/api';
import { bps, dateOnly, dateTime, shortKey } from '@/lib/format';
import { CoinChip, HumanChip, IdentityBadge, MarketStatusBadge, RelationshipBadge } from '@/components/domain';
import { Button, CopyKey, Empty, ErrorState, Skeleton } from '@/components/ui';
import { AuthStatusBadge, ClaimStatusBadge, NoticeBox, SCOPE_COPY, Section, useStudioInvalidate, type Notice } from './shared';

// ---------- my claims ----------

export function ClaimsPanel({ studio }: { studio: Studio }) {
  if (studio.claims.length === 0) {
    return (
      <div className="panel">
        <Empty title="No claims submitted" icon={<FileCheck2 />} action={<Link href="/humans" className="text-xs text-iris-strong hover:underline">Find your profile</Link>}>
          To claim a profile, open it and choose “Claim this profile”. You will provide an evidence reference (never a raw identity document).
        </Empty>
      </div>
    );
  }
  return <div className="space-y-4">{[...studio.claims].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((c) => <ClaimCard key={c.id} claim={c} />)}</div>;
}

function ClaimCard({ claim }: { claim: ClaimView }) {
  const invalidate = useStudioInvalidate();
  const [appealing, setAppealing] = useState(false);
  const [statement, setStatement] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const fid = `appeal-${claim.id}`;

  const submit = async () => {
    if (statement.trim().length < 10) { setError('Explain your appeal in at least 10 characters.'); document.getElementById(fid)?.focus(); return; }
    setError(null);
    setBusy(true);
    try {
      await api('appealClaim', { params: { id: claim.id }, body: { statement: statement.trim() } });
      invalidate();
      setAppealing(false);
      setStatement('');
      setNotice({ tone: 'iris', title: 'Appeal submitted', body: 'A different reviewer will look at it. The decision and reason will appear in the timeline.' });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title={<span className="flex flex-wrap items-center gap-2"><HumanChip human={claim.human} size={22} /> <ClaimStatusBadge status={claim.status} /></span>}
      description={<>Profile now: <IdentityBadge status={claim.human.identityStatus} explain={false} /> · submitted {dateOnly(claim.createdAt)}{claim.representative && ' · as representative'}</>}
    >
      <NoticeBox notice={notice} onDismiss={() => setNotice(null)} />
      <div className="grid gap-5 lg:grid-cols-2">
        <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1.5 text-[12.5px]">
          <dt className="text-subtle">Evidence</dt><dd>{claim.evidenceCategory.replaceAll('_', ' ').toLowerCase()}</dd>
          <dt className="text-subtle">Reference</dt><dd className="num break-all text-silver">{claim.evidenceRef ?? '—'}</dd>
          <dt className="text-subtle">Statement</dt><dd className="text-silver">{claim.statement || '—'}</dd>
          {claim.decisionReason && (<><dt className="text-subtle">Decision reason</dt><dd className="text-fg">{claim.decisionReason}</dd></>)}
          {claim.status === 'APPROVED' && (<><dt className="text-subtle">Note</dt><dd className="text-muted">Approval verifies identity only. It is not an endorsement of any coin.</dd></>)}
        </dl>
        <div>
          <div className="eyebrow mb-2">Status timeline</div>
          <ol className="relative space-y-3 border-l border-line pl-4">
            {claim.history.map((h, i) => (
              <li key={i} className="relative">
                <span className="absolute -left-[21px] top-1 size-2.5 rounded-full border border-line-strong bg-surface-3" aria-hidden />
                <p className="text-[12.5px] text-fg">{h.action.replaceAll('_', ' ').toLowerCase()}</p>
                <p className="text-[11px] text-subtle">{dateTime(h.at)} · {h.actor.length > 20 ? shortKey(h.actor) : h.actor}</p>
                {h.note && <p className="mt-0.5 text-[12px] text-silver">{h.note}</p>}
              </li>
            ))}
          </ol>
        </div>
      </div>

      {claim.status === 'REJECTED' && (
        <div className="mt-5 border-t border-line pt-4">
          {!appealing ? (
            <Button size="sm" onClick={() => setAppealing(true)}>Appeal this decision</Button>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate className="space-y-2">
              <label htmlFor={fid} className="label">Appeal statement</label>
              <textarea id={fid} className="input min-h-24" maxLength={1000} value={statement} onChange={(e) => setStatement(e.target.value)}
                aria-invalid={error ? true : undefined} aria-describedby={error ? `${fid}-err` : `${fid}-hint`} />
              {error ? <p id={`${fid}-err`} role="alert" className="text-[11px] text-down">{error}</p>
                : <p id={`${fid}-hint`} className="text-[11px] text-subtle">10–1000 characters. Address the decision reason; add new evidence references if you have them.</p>}
              <div className="flex gap-2">
                <Button type="submit" variant="primary" size="sm" loading={busy}>Submit appeal</Button>
                <Button size="sm" variant="ghost" onClick={() => setAppealing(false)}>Cancel</Button>
              </div>
            </form>
          )}
        </div>
      )}
    </Section>
  );
}

// ---------- coins & authorizations received ----------

export function LaunchesPanel({ studio }: { studio: Studio }) {
  return (
    <div className="space-y-6">
      <Section title="Coins I created" description="Relationship labels are set by each human's authority, not by you. Request an association from the coin page."
        action={<Link href="/launch" className="inline-flex items-center gap-1.5 text-xs text-iris-strong hover:underline"><Rocket className="size-3.5" aria-hidden /> Launch a coin</Link>}>
        {studio.coinsCreated.length === 0 ? <p className="text-xs text-muted">You have not launched a coin yet.</p> : (
          <ul className="divide-y divide-line">
            {studio.coinsCreated.map((c) => <CreatedCoin key={c.mint} coin={c} />)}
          </ul>
        )}
      </Section>

      <Section title="Authorizations I received" description="Grants other humans' authorities made to this wallet. Only ACTIVE, unexpired grants can be used.">
        {studio.authorizationsReceived.length === 0 ? <p className="text-xs text-muted">None.</p> : (
          <div className="-mx-4 overflow-x-auto">
            <table className="data-table">
              <thead><tr><th>Human</th><th>Scope</th><th>Token</th><th>Expires</th><th>Status</th><th>ID</th></tr></thead>
              <tbody>
                {studio.authorizationsReceived.map((a) => (
                  <tr key={a.id}>
                    <td><Link href={`/humans/${a.humanSlug}`} className="text-[12.5px] hover:text-iris-strong">{a.humanSlug}</Link></td>
                    <td className="text-[12px]">{SCOPE_COPY[a.scope].label}</td>
                    <td className="text-[12px]">{a.mint ? <span className="num">{a.mintSymbol ?? shortKey(a.mint)}</span> : <span className="text-muted">Any token</span>}</td>
                    <td className="text-[12px] text-muted">{a.expiresAt ? dateOnly(a.expiresAt) : 'Never'}</td>
                    <td><AuthStatusBadge status={a.status} /></td>
                    <td><CopyKey value={a.id} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {studio.authorizationsReceived.some((a) => a.status === 'ACTIVE' && a.scope === 'TOKEN_ASSOCIATION') && (
          <p className="mt-3 text-[11.5px] text-muted">You can launch an <span className="text-fg">Authorized</span> coin with a live token-association grant: <Link href="/launch" className="text-iris-strong hover:underline">open Launch Studio</Link>.</p>
        )}
      </Section>

      <div className="panel flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-3">
          <Gift className="size-5 text-iris-strong" aria-hidden />
          <div>
            <p className="text-[13px] font-medium">Reward claims and history</p>
            <p className="text-[11.5px] text-muted">Creator fee shares and human-vault balances are read from the reward router on-chain.</p>
          </div>
        </div>
        <Link href="/rewards" className="inline-flex h-9 items-center rounded-sm border border-line-strong bg-surface-3 px-3.5 text-[13px] hover:bg-surface-4">Open Rewards</Link>
      </div>
    </div>
  );
}

function CreatedCoin({ coin }: { coin: CoinSummary }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-3">
        <CoinChip mint={coin.mint} symbol={coin.symbol} name={coin.name} imageSeed={coin.imageSeed} size={30} className="min-w-40 flex-1" />
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-subtle">for</span><HumanChip human={coin.human} size={18} />
          <RelationshipBadge relationship={coin.relationship} />
          <MarketStatusBadge status={coin.market.status} />
        </div>
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Fee configuration'}</Button>
      </div>
      {open && <FeeConfig poolAddress={coin.market.poolAddress} />}
    </li>
  );
}

function FeeConfig({ poolAddress }: { poolAddress: string }) {
  const q = useApi('getDistribution', { params: { marketId: poolAddress } });
  if (q.isLoading) return <Skeleton className="mt-3 h-24" />;
  if (q.isError) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  const d = q.data!;
  const Rows = ({ feeBps, rows }: { feeBps: number; rows: typeof d.recipients }) => (
    <tbody>
      {rows.map((r) => (
        <tr key={r.role}>
          <td className="text-[12px]">{r.role.toLowerCase()}</td>
          <td className="r num text-[12px]">{bps(r.bps)}</td>
          <td className="r num text-[12px]">{bps((feeBps * r.bps) / 10_000, 3)}</td>
          <td className="num break-all text-[11px] text-muted">{r.recipient ?? '—'}{r.note && <span className="block text-subtle">{r.note}</span>}</td>
        </tr>
      ))}
    </tbody>
  );
  return (
    <div className="mt-3 space-y-3 rounded-md border border-line bg-surface-2 p-3">
      <p className="text-[11.5px] text-muted">Distribution v{d.version} · effective slot {d.effectiveSlot.toLocaleString()} · fees in {d.feeAssetSymbol} · update authority {shortKey(d.updateAuthority)} · {d.timelocked ? 'timelocked' : 'not timelocked'}</p>
      <div className="grid gap-3 lg:grid-cols-2">
        <table className="data-table"><caption className="pb-1 text-left text-[11px] text-subtle">Bonding · {bps(d.feeBps)}</caption>
          <thead><tr><th>Role</th><th className="r">Share</th><th className="r">Of trade</th><th>Recipient</th></tr></thead><Rows feeBps={d.feeBps} rows={d.recipients} /></table>
        <table className="data-table"><caption className="pb-1 text-left text-[11px] text-subtle">After graduation · {bps(d.postGraduation.feeBps)}</caption>
          <thead><tr><th>Role</th><th className="r">Share</th><th className="r">Of trade</th><th>Recipient</th></tr></thead><Rows feeBps={d.postGraduation.feeBps} rows={d.postGraduation.recipients} /></table>
      </div>
      <p className="text-[11px] text-subtle">Rounding: {d.roundingPolicy} · Unclaimed: {d.unclaimedPolicy}</p>
    </div>
  );
}
