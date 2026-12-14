'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import type { AuthorizationView, ClaimView, CollaborationView, UnsignedTx } from '@kintra/shared';
import { useTxFlow, type TxOutcome } from '@/components/tx/tx-flow';
import { Badge, Button, Callout, Modal, type Tone } from '@/components/ui';

/** Refresh everything Studio-related after a confirmed transaction or decision. */
export function useStudioInvalidate() {
  const qc = useQueryClient();
  return useCallback(() => {
    for (const k of ['getStudio', 'getHuman', 'listAuthorizations', 'listCollaborations', 'getCoin', 'listCoins', 'getEcosystemGraph']) {
      void qc.invalidateQueries({ queryKey: [k] });
    }
  }, [qc]);
}

export interface Notice { tone: 'iris' | 'danger' | 'warn' | 'info'; title: string; body?: ReactNode }

/**
 * Prepare a server-built transaction, then hand it to the tx flow. Tracks which action is busy
 * and turns the outcome into a notice. The outcome is read from the cluster by the tx flow.
 */
export function usePreparedAction() {
  const tx = useTxFlow();
  const invalidate = useStudioInvalidate();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const run = useCallback(async (key: string, opts: {
    prepare: () => Promise<UnsignedTx | null>;
    title: string;
    description?: ReactNode;
    review?: ReactNode;
    confirmLabel?: string;
    success: string;
    successBody?: ReactNode;
  }): Promise<TxOutcome | null> => {
    setBusy(key);
    setNotice(null);
    try {
      const unsigned = await opts.prepare();
      if (!unsigned) { invalidate(); setNotice({ tone: 'iris', title: opts.success, body: opts.successBody }); return null; }
      const out = await tx.run({ title: opts.title, description: opts.description, unsigned, review: opts.review, confirmLabel: opts.confirmLabel });
      if (out.status === 'CONFIRMED') { invalidate(); setNotice({ tone: 'iris', title: opts.success, body: opts.successBody ?? 'Confirmed on-chain. The status below is re-read from the indexer.' }); }
      else if (out.status === 'FAILED') setNotice({ tone: 'danger', title: 'Transaction failed', body: `${out.message} (${out.code})` });
      else if (out.status === 'UNKNOWN') setNotice({ tone: 'warn', title: 'Outcome unknown', body: 'It may still land. Wait for the status below to update before trying again.' });
      return out;
    } catch (e) {
      setNotice({ tone: 'danger', title: 'Could not prepare the transaction', body: (e as Error).message });
      return null;
    } finally {
      setBusy(null);
    }
  }, [tx, invalidate]);

  return { run, busy, notice, setNotice };
}

export function NoticeBox({ notice, onDismiss }: { notice: Notice | null; onDismiss?: () => void }) {
  if (!notice) return null;
  return (
    <div aria-live="polite" className="mb-4">
      <Callout tone={notice.tone} title={notice.title}>
        {notice.body}
        {onDismiss && <button type="button" onClick={onDismiss} className="ml-2 text-[11px] text-subtle underline">Dismiss</button>}
      </Callout>
    </div>
  );
}

export function ConfirmDialog({ open, onOpenChange, title, children, confirmLabel, tone = 'danger', onConfirm, busy }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; children: ReactNode; confirmLabel: string;
  tone?: 'danger' | 'primary'; onConfirm: () => void; busy?: boolean;
}) {
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={title} size="md">
      <div className="space-y-3 text-[13px] leading-relaxed text-silver">{children}</div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={onConfirm} loading={busy}>{confirmLabel}</Button>
      </div>
    </Modal>
  );
}

const AUTH_TONE: Record<AuthorizationView['status'], Tone> = { ACTIVE: 'up', REVOKED: 'down', EXPIRED: 'warn' };
export function AuthStatusBadge({ status }: { status: AuthorizationView['status'] }) {
  return <Badge tone={AUTH_TONE[status]} icon={status === 'ACTIVE' ? <Check /> : undefined}>{status.toLowerCase()}</Badge>;
}

const CLAIM_TONE: Record<ClaimView['status'], Tone> = { SUBMITTED: 'info', IN_REVIEW: 'info', APPROVED: 'silver', REJECTED: 'down', APPEALED: 'warn', WITHDRAWN: 'neutral' };
export function ClaimStatusBadge({ status }: { status: ClaimView['status'] }) {
  return <Badge tone={CLAIM_TONE[status]}>{status.replace('_', ' ').toLowerCase()}</Badge>;
}

const COLLAB_TONE: Record<CollaborationView['status'], Tone> = { PROPOSED: 'info', ACTIVE: 'up', REVOKED: 'down' };
export function CollabStatusBadge({ status }: { status: CollaborationView['status'] }) {
  return <Badge tone={COLLAB_TONE[status]} dashed={status === 'PROPOSED'}>{status.toLowerCase()}</Badge>;
}

export const SCOPE_COPY: Record<AuthorizationView['scope'], { label: string; help: string }> = {
  PROFILE_MANAGEMENT: { label: 'Profile management', help: 'May edit profile metadata on your behalf. Cannot authorize tokens.' },
  TOKEN_ASSOCIATION: { label: 'Token association', help: 'May launch or link a coin as AUTHORIZED for this profile (optionally one specific token).' },
  REWARD_RECIPIENT: { label: 'Reward recipient', help: 'May receive human-vault reward claims you direct to it.' },
  COLLABORATION: { label: 'Collaboration', help: 'May propose and approve collaborations with other humans for this profile.' },
};

export function Section({ title, description, action, children }: { title: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <h3 className="text-[13.5px] font-semibold">{title}</h3>
          {description && <p className="mt-0.5 max-w-2xl text-[11.5px] leading-relaxed text-muted">{description}</p>}
        </div>
        {action}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

export const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
