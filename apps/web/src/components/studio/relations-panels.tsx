'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowLeftRight, Check, Inbox, Send, X } from 'lucide-react';
import { RELATIONSHIP_COPY, type AssociationRequest, type HumanSummary, type Studio } from '@kintra/shared';
import { api } from '@/lib/api';
import { dateOnly, shortKey, timeAgo } from '@/lib/format';
import { HumanChip } from '@/components/domain';
import { Badge, Button, CopyKey, Empty, type Tone } from '@/components/ui';
import { HumanSearch } from '@/components/launch/human-search';
import { CollabStatusBadge, ConfirmDialog, NoticeBox, Section, useStudioInvalidate, usePreparedAction } from './shared';

const REQ_TONE: Record<AssociationRequest['status'], Tone> = { PENDING: 'info', APPROVED: 'up', REJECTED: 'down', WITHDRAWN: 'neutral' };

/** The requested status is described in words — a request is never rendered with an official-looking badge. */
function Requested({ status }: { status: AssociationRequest['requestedStatus'] }) {
  return <span className="text-[12px] text-silver">requests <span className="font-medium text-fg">{RELATIONSHIP_COPY[status]!.label.toLowerCase()}</span></span>;
}

// ---------- association requests ----------

export function RequestsPanel({ studio, me }: { studio: Studio; me: string }) {
  const action = usePreparedAction();
  const invalidate = useStudioInvalidate();
  const [reject, setReject] = useState<AssociationRequest | null>(null);
  const [withdraw, setWithdraw] = useState<AssociationRequest | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const incoming = [...studio.incomingRequests].sort((a, b) => Number(b.status === 'PENDING') - Number(a.status === 'PENDING') || b.createdAt.localeCompare(a.createdAt));
  const outgoing = [...studio.outgoingRequests].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const decide = async (r: AssociationRequest, decision: 'REJECT' | 'WITHDRAW') => {
    setBusy(r.id);
    action.setNotice(null);
    try {
      await api('decideAssociationRequest', { params: { id: r.id }, body: { decision } });
      invalidate();
      action.setNotice({ tone: 'info', title: decision === 'REJECT' ? 'Request rejected' : 'Request withdrawn', body: `${r.mintSymbol} keeps its current relationship label.` });
    } catch (e) {
      action.setNotice({ tone: 'danger', title: 'Could not record the decision', body: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const approve = (r: AssociationRequest) => action.run(`req:${r.id}`, {
    title: `Approve ${r.mintSymbol} association`,
    description: 'One atomic transaction: grant a scoped authorization to the requester, then set the coin relationship.',
    prepare: async () => (await api('decideAssociationRequest', { params: { id: r.id }, body: { decision: 'APPROVE' } })).unsigned,
    review: (
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
        <dt className="text-subtle">Human</dt><dd>{r.human.displayName}</dd>
        <dt className="text-subtle">Coin</dt><dd className="num">{r.mintSymbol} · {shortKey(r.mint, 6)}</dd>
        <dt className="text-subtle">Grantee</dt><dd className="num break-all">{r.requesterWallet}</dd>
        <dt className="text-subtle">New label</dt><dd>{RELATIONSHIP_COPY[r.requestedStatus]!.label}</dd>
      </dl>
    ),
    confirmLabel: 'Sign approval',
    success: `${r.mintSymbol} association approved`,
    successBody: 'Confirmed on-chain. The coin now shows the relationship you approved; you can revoke it from Linked tokens at any time.',
  });

  return (
    <div className="space-y-6">
      <NoticeBox notice={action.notice} onDismiss={() => action.setNotice(null)} />
      <Section title="Incoming requests" description="Coin creators asking one of your humans to authorize their coin. Approving signs an authorization and the relationship change together; rejecting changes nothing on-chain.">
        {incoming.length === 0 ? <Empty title="No incoming requests" icon={<Inbox />} /> : (
          <ul className="divide-y divide-line">
            {incoming.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/coins/${r.mint}`} className="num text-[13px] font-medium hover:text-iris-strong">{r.mintSymbol}</Link>
                    <Requested status={r.requestedStatus} />
                    <span className="text-[12px] text-muted">for</span>
                    <HumanChip human={r.human} size={18} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                    <span>from <CopyKey value={r.requesterWallet} /></span> · <span>{timeAgo(r.createdAt)}</span>
                    <Badge tone={REQ_TONE[r.status]}>{r.status.toLowerCase()}</Badge>
                    {r.decidedAt && <span>decided {dateOnly(r.decidedAt)}</span>}
                  </div>
                  {r.note && <p className="text-[12px] leading-relaxed text-silver">“{r.note}”</p>}
                </div>
                {r.status === 'PENDING' && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="primary" onClick={() => void approve(r)} loading={action.busy === `req:${r.id}`}><Check className="size-3" aria-hidden /> Approve</Button>
                    <Button size="sm" variant="danger" onClick={() => setReject(r)} loading={busy === r.id}><X className="size-3" aria-hidden /> Reject</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Outgoing requests" description="Association requests you sent as a coin creator. Request one from a coin page you created.">
        {outgoing.length === 0 ? <Empty title="No outgoing requests" icon={<Send />} /> : (
          <ul className="divide-y divide-line">
            {outgoing.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/coins/${r.mint}`} className="num text-[13px] font-medium hover:text-iris-strong">{r.mintSymbol}</Link>
                    <Requested status={r.requestedStatus} />
                    <span className="text-[12px] text-muted">from</span>
                    <HumanChip human={r.human} size={18} />
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-muted">
                    <Badge tone={REQ_TONE[r.status]}>{r.status.toLowerCase()}</Badge> sent {timeAgo(r.createdAt)}
                  </div>
                </div>
                {r.status === 'PENDING' && r.requesterWallet === me && (
                  <Button size="sm" onClick={() => setWithdraw(r)} loading={busy === r.id}>Withdraw</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <ConfirmDialog open={!!reject} onOpenChange={(o) => { if (!o) setReject(null); }} title={`Reject ${reject?.mintSymbol ?? ''} request?`} confirmLabel="Reject request"
        onConfirm={() => { const r = reject!; setReject(null); void decide(r, 'REJECT'); }}>
        <p>The coin stays <span className="text-fg">Community · unofficial</span>. The requester is notified and may ask again later.</p>
      </ConfirmDialog>
      <ConfirmDialog open={!!withdraw} onOpenChange={(o) => { if (!o) setWithdraw(null); }} title="Withdraw this request?" confirmLabel="Withdraw" tone="primary"
        onConfirm={() => { const r = withdraw!; setWithdraw(null); void decide(r, 'WITHDRAW'); }}>
        <p>The human&apos;s authority will no longer see it. You can send a new request later.</p>
      </ConfirmDialog>
    </div>
  );
}

// ---------- collaborations ----------

export function CollaborationsPanel({ studio, me }: { studio: Studio; me: string }) {
  const action = usePreparedAction();
  const mine = new Set(studio.humans.map((h) => h.slug));
  const [revoke, setRevoke] = useState<string | null>(null);
  const list = [...studio.collaborations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return (
    <div className="space-y-6">
      <NoticeBox notice={action.notice} onDismiss={() => action.setNotice(null)} />
      {studio.humans.length > 0 ? <ProposeCollaboration humans={studio.humans} action={action} />
        : <p className="text-xs text-muted">Only a verified profile authority can propose collaborations.</p>}

      <Section title="Collaborations" description="Human-to-human links. A proposal becomes active only when the other human's authority approves it on-chain; either side can revoke. Revoked links stay visible in ecosystem history.">
        {list.length === 0 ? <Empty title="No collaborations yet" icon={<ArrowLeftRight />} /> : (
          <ul className="divide-y divide-line">
            {list.map((c) => {
              const canApprove = c.status === 'PROPOSED' && mine.has(c.humanB.slug) && c.proposedBy !== me;
              const canRevoke = c.status !== 'REVOKED' && (mine.has(c.humanA.slug) || mine.has(c.humanB.slug));
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <HumanChip human={c.humanA} size={20} />
                      <ArrowLeftRight className="size-3.5 text-subtle" aria-label="collaborates with" />
                      <HumanChip human={c.humanB} size={20} />
                      <CollabStatusBadge status={c.status} />
                    </div>
                    {c.note && <p className="text-[12px] text-silver">“{c.note}”</p>}
                    <p className="text-[11px] text-subtle">proposed by {c.proposedBy === me ? 'you' : shortKey(c.proposedBy)} · updated {timeAgo(c.updatedAt)}{c.status === 'PROPOSED' && !canApprove && ' · awaiting the other authority'}</p>
                  </div>
                  <div className="flex gap-2">
                    {canApprove && (
                      <Button size="sm" variant="primary" loading={action.busy === `collab-approve:${c.id}`} onClick={() => void action.run(`collab-approve:${c.id}`, {
                        title: 'Approve collaboration',
                        prepare: async () => (await api('approveCollaboration', { params: { id: c.id } })).unsigned,
                        review: <p className="text-[12px] text-muted">{c.humanA.displayName} ↔ {c.humanB.displayName}{c.note ? ` — “${c.note}”` : ''}</p>,
                        success: 'Collaboration active',
                      })}>Approve</Button>
                    )}
                    {canRevoke && <Button size="sm" variant="danger" loading={action.busy === `collab-revoke:${c.id}`} onClick={() => setRevoke(c.id)}>Revoke</Button>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <ConfirmDialog open={!!revoke} onOpenChange={(o) => { if (!o) setRevoke(null); }} title="Revoke this collaboration?" confirmLabel="Continue to signing"
        onConfirm={() => {
          const id = revoke!;
          setRevoke(null);
          void action.run(`collab-revoke:${id}`, {
            title: 'Revoke collaboration',
            prepare: async () => (await api('revokeCollaboration', { params: { id } })).unsigned,
            success: 'Collaboration revoked',
          });
        }}>
        <p>The link is marked revoked on-chain for both humans. It remains in the ecosystem graph&apos;s history as a revoked edge.</p>
      </ConfirmDialog>
    </div>
  );
}

function ProposeCollaboration({ humans, action }: { humans: HumanSummary[]; action: ReturnType<typeof usePreparedAction> }) {
  const [a, setA] = useState(humans[0]!.slug);
  const [b, setB] = useState<HumanSummary | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const humanA = humans.find((h) => h.slug === a)!;

  const submit = async () => {
    if (!b) { setError('Choose the other human.'); document.getElementById('collab-b')?.focus(); return; }
    setError(null);
    const out = await action.run('collab-propose', {
      title: 'Propose collaboration',
      description: `Signed by ${humanA.displayName}'s authority. ${b.displayName}'s authority must approve before it becomes active.`,
      prepare: async () => (await api('createCollaboration', { body: { humanSlugA: a, humanSlugB: b.slug, note: note.trim() } })).unsigned,
      review: <p className="text-[12px] text-muted">{humanA.displayName} ↔ {b.displayName}{note.trim() ? ` — “${note.trim()}”` : ''}</p>,
      success: 'Collaboration proposed',
      successBody: `Waiting for ${b.displayName}'s authority to approve.`,
    });
    if (out?.status === 'CONFIRMED') { setB(null); setNote(''); }
  };

  return (
    <Section title="Propose a collaboration">
      <form className="grid gap-4 lg:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <div className="space-y-4">
          <div>
            <label htmlFor="collab-a" className="label">Your human</label>
            <select id="collab-a" className="input" value={a} onChange={(e) => { setA(e.target.value); if (b?.slug === e.target.value) setB(null); }}>
              {humans.map((h) => <option key={h.slug} value={h.slug}>{h.displayName}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="collab-note" className="label">Note <span className="text-subtle">(public, max 600)</span></label>
            <textarea id="collab-note" className="input min-h-20" maxLength={600} value={note} onChange={(e) => setNote(e.target.value)} />
            <p className="mt-1 text-[11px] text-subtle">{note.length}/600</p>
          </div>
          {b && <p className="text-[12px] text-silver">Proposing with <span className="font-medium text-fg">{b.displayName}</span>. <button type="button" className="text-iris-strong underline" onClick={() => setB(null)}>Change</button></p>}
          {error && <p role="alert" className="text-[11px] text-down">{error}</p>}
          <Button type="submit" variant="primary" loading={action.busy === 'collab-propose'}>Review & sign proposal</Button>
        </div>
        <HumanSearch inputId="collab-b" label="Other human" selected={b?.slug ?? null} exclude={[a]} onSelect={setB} invalid={!!error}
          blockedReason={(h) => h.identityStatus !== 'IDENTITY_VERIFIED' ? 'Not verified — there is no authority to approve a collaboration.' : null} />
      </form>
    </Section>
  );
}
