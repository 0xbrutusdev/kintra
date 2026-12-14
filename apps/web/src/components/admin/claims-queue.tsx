'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, Inbox, Link2 } from 'lucide-react';
import type { AdminAction, ClaimView } from '@kintra/shared';
import { api, useApi } from '@/lib/api';
import { dateTime, shortKey, timeAgo } from '@/lib/format';
import { HumanChip, IdentityBadge } from '@/components/domain';
import { Badge, Button, Callout, CopyKey, Empty, ErrorState, Segmented, Skeleton, type Tone } from '@/components/ui';
import { ReasonDialog } from './reason-dialog';

type Decision = 'START_REVIEW' | 'APPROVE' | 'REJECT' | 'MARK_DISPUTED';
const FILTERS = ['SUBMITTED', 'IN_REVIEW', 'APPEALED', 'APPROVED', 'REJECTED', 'ALL'] as const;
type Filter = (typeof FILTERS)[number];

const STATUS_TONE: Record<ClaimView['status'], Tone> = { SUBMITTED: 'info', IN_REVIEW: 'info', APPROVED: 'silver', REJECTED: 'down', APPEALED: 'warn', WITHDRAWN: 'neutral' };

const DECISIONS: Record<Decision, { label: string; danger?: boolean; consequences: string }> = {
  START_REVIEW: { label: 'Start review', consequences: 'Moves the claim to IN REVIEW and assigns it to you. The claimant sees the status change.' },
  APPROVE: { label: 'Approve', consequences: 'Sets the on-chain identity state to IDENTITY_VERIFIED and makes the claimant wallet the profile authority. Verification is not an endorsement of any coin.' },
  REJECT: { label: 'Reject', danger: true, consequences: 'Rejects the claim. The claimant sees your reason and may appeal.' },
  MARK_DISPUTED: { label: 'Mark disputed', danger: true, consequences: 'Marks the profile identity DISPUTED. Authorized launches are blocked and all relationship labels are shown with caution until resolved.' },
};

function allowed(status: ClaimView['status']): Decision[] {
  switch (status) {
    case 'SUBMITTED': case 'APPEALED': return ['START_REVIEW', 'APPROVE', 'REJECT', 'MARK_DISPUTED'];
    case 'IN_REVIEW': return ['APPROVE', 'REJECT', 'MARK_DISPUTED'];
    case 'APPROVED': return ['MARK_DISPUTED'];
    default: return [];
  }
}

export function ClaimsQueue() {
  const [filter, setFilter] = useState<Filter>('SUBMITTED');
  const q = useApi('adminListClaims', { query: { status: filter === 'ALL' ? undefined : filter } }, { refetchInterval: 20_000 });
  // decision signatures live in the audit log (ClaimView carries none)
  const audit = useApi('adminListActions', { query: { limit: 100 } });

  return (
    <div className="space-y-4">
      <Segmented label="Claim status filter" value={filter} onChange={setFilter} size="sm"
        options={FILTERS.map((f) => ({ value: f, label: f === 'ALL' ? 'All' : f.replace('_', ' ').toLowerCase() }))} />
      {q.isLoading ? <Skeleton className="h-40" /> : q.isError ? <div className="panel"><ErrorState error={q.error} retry={() => void q.refetch()} /></div>
        : q.data!.length === 0 ? <div className="panel"><Empty title="Queue is empty" icon={<Inbox />}>No claims with this status.</Empty></div>
        : <ul className="space-y-3">{q.data!.map((c) => <ClaimRow key={c.id} claim={c} actions={(audit.data?.items ?? []).filter((a) => a.entityId === c.id)} />)}</ul>}
    </div>
  );
}

function ClaimRow({ claim, actions }: { claim: ClaimView; actions: AdminAction[] }) {
  const qc = useQueryClient();
  const [revealed, setRevealed] = useState(false);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const signed = actions.filter((a) => a.signature);

  return (
    <li className="panel p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <HumanChip human={claim.human} size={24} />
            <IdentityBadge status={claim.human.identityStatus} />
            <Badge tone={STATUS_TONE[claim.status]}>claim {claim.status.replace('_', ' ').toLowerCase()}</Badge>
            {claim.representative && <Badge tone="warn">representative</Badge>}
          </div>
          <p className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted">
            claimant <CopyKey value={claim.claimantWallet} /> · submitted {timeAgo(claim.createdAt)} · id <span className="num">{claim.id}</span>
            {claim.reviewedBy && <> · reviewer <span className="num">{shortKey(claim.reviewedBy)}</span></>}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {allowed(claim.status).map((d) => (
            <Button key={d} size="sm" variant={d === 'APPROVE' ? 'primary' : DECISIONS[d].danger ? 'danger' : 'secondary'} onClick={() => { setResult(null); setDecision(d); }}>
              {DECISIONS[d].label}
            </Button>
          ))}
        </div>
      </div>

      <div className="mt-4 grid gap-5 lg:grid-cols-2">
        <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1.5 text-[12.5px]">
          <dt className="text-subtle">Evidence category</dt><dd>{claim.evidenceCategory.replaceAll('_', ' ').toLowerCase()}</dd>
          <dt className="text-subtle">Evidence reference</dt>
          <dd>
            {revealed ? (
              <span className="flex flex-wrap items-center gap-2">
                <span className="num break-all text-silver">{claim.evidenceRef ?? '— (not returned)'}</span>
                <Button size="sm" variant="ghost" onClick={() => setRevealed(false)}><EyeOff className="size-3" aria-hidden /> Hide</Button>
              </span>
            ) : (
              <Button size="sm" onClick={() => setRevealed(true)}><Eye className="size-3" aria-hidden /> Reveal sensitive reference</Button>
            )}
            <span className="mt-1 block text-[10.5px] text-subtle">Sensitive. Access to evidence references is logged; reveal only while reviewing. Never copy identity documents into reasons.</span>
          </dd>
          <dt className="text-subtle">Statement</dt><dd className="whitespace-pre-wrap text-silver">{claim.statement || '—'}</dd>
          {claim.decisionReason && (<><dt className="text-subtle">Last reason</dt><dd className="text-fg">{claim.decisionReason}</dd></>)}
          {signed.length > 0 && (
            <>
              <dt className="text-subtle">Chain signatures</dt>
              <dd className="space-y-0.5">{signed.map((a) => <span key={a.id} className="flex items-center gap-1.5 text-[11px]"><Link2 className="size-3 text-subtle" aria-hidden />{a.action.toLowerCase()} <CopyKey value={a.signature!} chars={8} /></span>)}</dd>
            </>
          )}
        </dl>
        <div>
          <div className="eyebrow mb-2">History</div>
          <ol className="space-y-2 border-l border-line pl-3">
            {claim.history.map((h, i) => (
              <li key={i} className="text-[12px]">
                <span className="text-fg">{h.action.replaceAll('_', ' ').toLowerCase()}</span>
                <span className="text-subtle"> · {dateTime(h.at)} · {h.actor.length > 20 ? shortKey(h.actor) : h.actor}</span>
                {h.note && <p className="text-silver">{h.note}</p>}
              </li>
            ))}
          </ol>
        </div>
      </div>

      {result && <Callout tone="iris" className="mt-4">{result}</Callout>}

      <ReasonDialog
        open={!!decision}
        onOpenChange={(o) => { if (!o) setDecision(null); }}
        title={decision ? `${DECISIONS[decision].label} claim` : ''}
        actionLabel={decision ? DECISIONS[decision].label : ''}
        danger={decision ? DECISIONS[decision].danger : false}
        consequences={decision ? DECISIONS[decision].consequences : undefined}
        subject={<span className="flex flex-wrap items-center gap-2">{claim.human.displayName} · claimant <span className="num">{shortKey(claim.claimantWallet, 6)}</span> · {claim.status.toLowerCase()}</span>}
        onSubmit={async (reason, idempotencyKey) => {
          const d = decision!;
          const updated = await api('adminDecideClaim', { params: { id: claim.id }, body: { decision: d, reason }, idempotencyKey });
          await Promise.all([
            qc.invalidateQueries({ queryKey: ['adminListClaims'] }),
            qc.invalidateQueries({ queryKey: ['adminListActions'] }),
            qc.invalidateQueries({ queryKey: ['getHuman'] }),
          ]);
          setResult(`${DECISIONS[d].label} recorded. Claim is now ${updated.status.replace('_', ' ').toLowerCase()}; profile identity: ${updated.human.identityStatus.replace('_', ' ').toLowerCase()}.${d === 'APPROVE' ? ' The on-chain signature appears under “Chain signatures” once the audit log refreshes.' : ''}`);
        }}
      />
    </li>
  );
}
