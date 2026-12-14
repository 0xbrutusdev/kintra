/**
 * Profile actions (spec 07 §4, spec 09 §2/§5): Claim · Report · Request official association.
 *   <ProfileActions human={HumanDetail} />
 * Claim and association requests need a signed-in wallet (ensureSession); reports work without one.
 * Evidence is a link or reference only — identity documents are never uploaded here.
 */
'use client';

import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Flag, Handshake, KeyRound } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent } from 'react';
import {
  RELATIONSHIP_COPY,
  type AssociationRequest, type ClaimView, type HumanDetail, type ReportView,
} from '@kintra/shared';
import { api, ApiError } from '@/lib/api';
import { dateTime, shortKey } from '@/lib/format';
import { useWallet } from '@/lib/wallet';
import { RelationshipBadge, TokenGlyph } from '@/components/domain';
import { Badge, Button, Callout, Field, Modal } from '@/components/ui';

type EvidenceCategory = 'SOCIAL_ACCOUNT_PROOF' | 'DOMAIN_PROOF' | 'REPRESENTATIVE_LETTER' | 'VIDEO_ATTESTATION' | 'OTHER';
const EVIDENCE: { value: EvidenceCategory; label: string; hint: string }[] = [
  { value: 'SOCIAL_ACCOUNT_PROOF', label: 'Social account proof', hint: 'Link to a public post from the person\'s account that contains your wallet address.' },
  { value: 'DOMAIN_PROOF', label: 'Domain proof', hint: 'A URL or DNS TXT record on a domain the person controls that contains your wallet address.' },
  { value: 'REPRESENTATIVE_LETTER', label: 'Representative letter', hint: 'A reference (ticket id or link) to a letter of authority held by your agency or management.' },
  { value: 'VIDEO_ATTESTATION', label: 'Video attestation', hint: 'A link to a public video in which the person reads out your wallet address.' },
  { value: 'OTHER', label: 'Other', hint: 'Describe the evidence and where reviewers can find it.' },
];

type ReportType = 'IMPERSONATION' | 'UNAUTHORIZED_ASSOCIATION' | 'IDENTITY_DISPUTE' | 'RIGHTS_COMPLAINT' | 'COMPROMISED_WALLET' | 'OTHER';
const REPORT_TYPES: { value: ReportType; label: string }[] = [
  { value: 'IMPERSONATION', label: 'Impersonation' },
  { value: 'UNAUTHORIZED_ASSOCIATION', label: 'Unauthorized token association' },
  { value: 'IDENTITY_DISPUTE', label: 'Identity dispute' },
  { value: 'RIGHTS_COMPLAINT', label: 'Trademark / publicity-rights complaint' },
  { value: 'COMPROMISED_WALLET', label: 'Compromised authority wallet' },
  { value: 'OTHER', label: 'Other' },
];

function errorText(e: unknown, conflict?: string): string {
  if (e instanceof ApiError) {
    if (e.code === 'CONFLICT' && conflict) return conflict;
    if (e.code === 'UNAUTHENTICATED') return 'Sign in with your wallet to continue.';
    return e.message;
  }
  return (e as Error)?.message ?? 'Something went wrong.';
}

/** Stable idempotency key per modal session so a retried submit is not duplicated. */
function useIdemKey(open: boolean) {
  const [k, setK] = useState('');
  useEffect(() => { if (open) setK(crypto.randomUUID()); }, [open]);
  return k;
}

// ---------------------------------------------------------------- claim

export function ClaimModal({ human, open, onOpenChange }: { human: HumanDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const w = useWallet();
  const qc = useQueryClient();
  const id = useId();
  const idem = useIdemKey(open);
  const [category, setCategory] = useState<EvidenceCategory>('SOCIAL_ACCOUNT_PROOF');
  const [ref, setRef] = useState('');
  const [statement, setStatement] = useState('');
  const [representative, setRepresentative] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ClaimView | null>(null);

  useEffect(() => { if (open) { setError(null); setDone(null); } }, [open]);
  const refError = ref && ref.trim().length < 3 ? 'At least 3 characters.' : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (ref.trim().length < 3) { setError('Add a link or reference reviewers can check.'); return; }
    setBusy(true); setError(null);
    try {
      await w.ensureSession();
      const claim = await api('createClaim', {
        params: { slug: human.slug },
        body: { evidenceCategory: category, evidenceRef: ref.trim(), statement: statement.trim(), representative },
        idempotencyKey: idem,
      });
      setDone(claim);
      void qc.invalidateQueries({ queryKey: ['getHuman'] });
    } catch (err) {
      setError(errorText(err, 'A claim for this profile is already open. Track it in Studio; only one active claim is allowed at a time.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={`Claim ${human.displayName}`} description="Prove that you are this person, or their authorised representative." size="lg">
      {!w.publicKey ? (
        <div className="space-y-4">
          <Callout tone="info" title="Connect a wallet first">The wallet you claim with becomes the profile authority if the claim is approved. It signs a one-time message to prove control — no funds move.</Callout>
          <Button variant="primary" onClick={() => { onOpenChange(false); w.openConnect(); }}>Connect wallet</Button>
        </div>
      ) : done ? (
        <div className="space-y-4" role="status">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 size-5 text-up" aria-hidden />
            <div>
              <p className="font-semibold text-fg">Claim submitted</p>
              <p className="mt-1 text-xs text-muted">Reviewers check the evidence under the published policy. Identity is not verified until the claim is approved and recorded on-chain.</p>
            </div>
          </div>
          <dl className="panel-raised grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 p-3 text-xs">
            <dt className="text-subtle">Status</dt><dd><Badge tone="info">{done.status.replace('_', ' ')}</Badge></dd>
            <dt className="text-subtle">Claim id</dt><dd className="num text-muted">{done.id}</dd>
            <dt className="text-subtle">Claimant</dt><dd className="num text-muted">{shortKey(done.claimantWallet, 6)}</dd>
            <dt className="text-subtle">Submitted</dt><dd className="text-muted">{dateTime(done.createdAt)}</dd>
          </dl>
          <div className="flex gap-2"><Button onClick={() => onOpenChange(false)}>Close</Button><Link href="/studio" className="inline-flex h-9 items-center rounded-sm px-3.5 text-[13px] text-muted hover:bg-surface-2 hover:text-fg">Track in Studio →</Link></div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Callout tone="warn" title="Never upload identity documents">
            Provide a link or a reference reviewers can check (a public post, a DNS record, a ticket number). Passports, ID cards and other personal documents are not accepted here.
          </Callout>
          <Field label="Evidence category" htmlFor={`${id}-cat`} hint={EVIDENCE.find((x) => x.value === category)!.hint}>
            <select id={`${id}-cat`} className="input" value={category} onChange={(e) => setCategory(e.target.value as EvidenceCategory)} autoFocus>
              {EVIDENCE.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
            </select>
          </Field>
          <Field label="Evidence reference (link or reference — not a document)" htmlFor={`${id}-ref`} error={refError} hint={`Include your wallet address ${shortKey(w.publicKey, 4)} in the public proof.`}>
            <input id={`${id}-ref`} className="input" required minLength={3} maxLength={500} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="https://… or ticket reference" aria-invalid={!!refError} />
          </Field>
          <Field label="Statement" htmlFor={`${id}-st`} hint={`${statement.length}/1000 · Explain who you are and how the evidence proves control.`}>
            <textarea id={`${id}-st`} className="input min-h-24" maxLength={1000} value={statement} onChange={(e) => setStatement(e.target.value)} />
          </Field>
          <label className="flex items-start gap-2.5 text-xs text-silver">
            <input type="checkbox" className="mt-0.5 accent-[var(--color-iris)]" checked={representative} onChange={(e) => setRepresentative(e.target.checked)} />
            <span>I am claiming as an authorised representative (agency, manager or estate), not as the person themselves. Representative authority is reviewed separately.</span>
          </label>
          <p className="text-[11px] text-subtle">Submitting asks your wallet to sign a sign-in message if you are not signed in. It does not move funds. Verification confirms who controls the profile — it never endorses any linked coin.</p>
          {error && <Callout tone="danger">{error}</Callout>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={!w.ready}><KeyRound className="size-3.5" aria-hidden />Sign in &amp; submit claim</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- report

export function ReportModal({ human, open, onOpenChange, mint }: { human: HumanDetail; open: boolean; onOpenChange: (o: boolean) => void; mint?: string }) {
  const id = useId();
  const idem = useIdemKey(open);
  const [type, setType] = useState<ReportType>('IMPERSONATION');
  const [coin, setCoin] = useState<string>(mint ?? '');
  const [details, setDetails] = useState('');
  const [contact, setContact] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ReportView | null>(null);
  useEffect(() => { if (open) { setError(null); setDone(null); setCoin(mint ?? ''); } }, [open, mint]);
  const tooShort = details.trim().length > 0 && details.trim().length < 10;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (details.trim().length < 10) { setError('Please describe the problem in at least 10 characters.'); return; }
    setBusy(true); setError(null);
    try {
      const r = await api('createReport', {
        body: { type, humanSlug: human.slug, mint: coin || undefined, details: details.trim(), contact: contact.trim() || undefined },
        idempotencyKey: idem,
      });
      setDone(r);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={`Report a problem · ${human.displayName}`} description="Reports go to the review team and are audited. You do not need a wallet." size="lg">
      {done ? (
        <div className="space-y-4" role="status">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 size-5 text-up" aria-hidden />
            <div><p className="font-semibold text-fg">Report received</p><p className="mt-1 text-xs text-muted">Reference <span className="num">{done.id}</span> · status {done.status.toLowerCase()}. Keep the reference if you added contact details.</p></div>
          </div>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="What is the problem?" htmlFor={`${id}-type`}>
            <select id={`${id}-type`} className="input" value={type} onChange={(e) => setType(e.target.value as ReportType)} autoFocus>
              {REPORT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </Field>
          {human.linkedCoins.length > 0 && (
            <Field label="Concerning a specific coin (optional)" htmlFor={`${id}-coin`}>
              <select id={`${id}-coin`} className="input" value={coin} onChange={(e) => setCoin(e.target.value)}>
                <option value="">The profile itself</option>
                {human.linkedCoins.map((c) => <option key={c.mint} value={c.mint}>{c.name} (${c.symbol}) — {RELATIONSHIP_COPY[c.relationship.status]?.short}</option>)}
              </select>
            </Field>
          )}
          <Field label="Details" htmlFor={`${id}-details`} error={tooShort ? 'At least 10 characters.' : null} hint={`${details.length}/2000 · Links to evidence help. Do not include identity documents.`}>
            <textarea id={`${id}-details`} className="input min-h-28" required minLength={10} maxLength={2000} value={details} onChange={(e) => setDetails(e.target.value)} aria-invalid={tooShort} />
          </Field>
          <Field label="Contact (optional)" htmlFor={`${id}-contact`} hint="Email or handle, only if you want a reply. Visible to reviewers only.">
            <input id={`${id}-contact`} className="input" maxLength={200} value={contact} onChange={(e) => setContact(e.target.value)} autoComplete="email" />
          </Field>
          {error && <Callout tone="danger">{error}</Callout>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="danger" loading={busy}><Flag className="size-3.5" aria-hidden />Submit report</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- association request

export function AssociationModal({ human, open, onOpenChange }: { human: HumanDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const w = useWallet();
  const id = useId();
  const idem = useIdemKey(open);
  const mine = human.linkedCoins.filter((c) => c.creatorWallet === w.publicKey && !c.relationship.official);
  const [mint, setMint] = useState('');
  const [status, setStatus] = useState<'AUTHORIZED' | 'OFFICIAL_PARTNERSHIP'>('AUTHORIZED');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<AssociationRequest | null>(null);
  useEffect(() => { if (open) { setError(null); setDone(null); setMint((m) => m || mine[0]?.mint || ''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = mine.find((c) => c.mint === mint);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!mint) { setError('Choose one of your coins.'); return; }
    setBusy(true); setError(null);
    try {
      await w.ensureSession();
      setDone(await api('createAssociationRequest', { params: { slug: human.slug }, body: { mint, requestedStatus: status, note: note.trim() }, idempotencyKey: idem }));
    } catch (err) {
      setError(errorText(err, 'There is already an open request for this coin.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Request official association" description={`Ask ${human.displayName}'s verified authority to authorize one of your coins.`} size="lg">
      {done ? (
        <div className="space-y-4" role="status">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 size-5 text-up" aria-hidden />
            <div>
              <p className="font-semibold text-fg">Request sent · {done.status.toLowerCase()}</p>
              <p className="mt-1 text-xs text-muted">${done.mintSymbol} stays unofficial until the verified authority approves and signs an on-chain authorization. You can follow or withdraw it in Studio.</p>
            </div>
          </div>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Callout tone="info" title="Only the person can make it official">
            The human&apos;s verified authority wallet must approve and sign a scoped, revocable authorization. Until then your coin keeps its current label
            ({RELATIONSHIP_COPY.COMMUNITY_ASSOCIATED!.label}).
            {human.identityStatus !== 'IDENTITY_VERIFIED' && ' This profile has no verified authority yet, so nobody can approve the request until a claim is verified.'}
          </Callout>
          <fieldset>
            <legend className="label">Your coin</legend>
            <div className="space-y-1.5">
              {mine.map((c) => (
                <label key={c.mint} className="panel-raised flex cursor-pointer items-center gap-3 px-3 py-2 has-[:checked]:border-iris/60">
                  <input type="radio" name={`${id}-mint`} value={c.mint} checked={mint === c.mint} onChange={() => setMint(c.mint)} className="accent-[var(--color-iris)]" />
                  <TokenGlyph seed={c.imageSeed} symbol={c.symbol} size={26} />
                  <span className="min-w-0 flex-1"><span className="block truncate text-[13px] text-fg">{c.name}</span><span className="num text-[11px] text-subtle">${c.symbol}</span></span>
                  <RelationshipBadge relationship={c.relationship} short explain={false} />
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Requested status" htmlFor={`${id}-status`} hint={RELATIONSHIP_COPY[status]!.disclosure}>
            <select id={`${id}-status`} className="input" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="AUTHORIZED">{RELATIONSHIP_COPY.AUTHORIZED!.label} — scoped authorization for this token</option>
              <option value="OFFICIAL_PARTNERSHIP">{RELATIONSHIP_COPY.OFFICIAL_PARTNERSHIP!.label}</option>
            </select>
          </Field>
          <Field label="Note to the authority" htmlFor={`${id}-note`} hint={`${note.length}/600`}>
            <textarea id={`${id}-note`} className="input min-h-24" maxLength={600} value={note} onChange={(e) => setNote(e.target.value)} placeholder={selected ? `Why should ${human.displayName} authorize $${selected.symbol}?` : ''} />
          </Field>
          {error && <Callout tone="danger">{error}</Callout>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={!mint}><Handshake className="size-3.5" aria-hidden />Sign in &amp; send request</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- bar

export function ProfileActions({ human }: { human: HumanDetail }) {
  const w = useWallet();
  const [open, setOpen] = useState<'claim' | 'report' | 'assoc' | null>(null);
  const verified = human.identityStatus === 'IDENTITY_VERIFIED';
  const claimable = !verified && human.identityStatus !== 'REVIEW_PENDING';
  const eligible = !!w.publicKey && human.linkedCoins.some((c) => c.creatorWallet === w.publicKey && !c.relationship.official);
  const set = (k: typeof open) => (o: boolean) => setOpen(o ? k : null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!verified && (
        <Button variant="primary" onClick={() => setOpen('claim')} disabled={!claimable} title={claimable ? undefined : 'A claim is already under review'}>
          <KeyRound className="size-3.5" aria-hidden />{claimable ? 'Claim this profile' : 'Claim under review'}
        </Button>
      )}
      {eligible && <Button onClick={() => setOpen('assoc')}><Handshake className="size-3.5" aria-hidden />Request official association</Button>}
      <Button variant="ghost" onClick={() => setOpen('report')}><Flag className="size-3.5" aria-hidden />Report</Button>
      <ClaimModal human={human} open={open === 'claim'} onOpenChange={set('claim')} />
      <ReportModal human={human} open={open === 'report'} onOpenChange={set('report')} />
      {eligible && <AssociationModal human={human} open={open === 'assoc'} onOpenChange={set('assoc')} />}
    </div>
  );
}
