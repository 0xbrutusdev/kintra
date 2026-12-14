'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { Button, Callout, Modal } from '@/components/ui';

const newKey = () => crypto.randomUUID();

/**
 * Two-step operator decision: write a reason (min 3 chars, required), then confirm.
 * One idempotency key is generated per dialog opening, so double-clicks and retries of the
 * same user action never create duplicate decisions.
 */
export function ReasonDialog({ open, onOpenChange, title, subject, actionLabel, danger, reasonLabel = 'Reason (recorded in the audit log)', consequences, onSubmit }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  subject?: ReactNode;
  actionLabel: string;
  danger?: boolean;
  reasonLabel?: string;
  consequences?: ReactNode;
  onSubmit: (reason: string, idempotencyKey: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [phase, setPhase] = useState<'edit' | 'confirm'>('edit');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string>('');

  useEffect(() => {
    if (open) { key.current = newKey(); setReason(''); setPhase('edit'); setError(null); setBusy(false); }
  }, [open]);

  const review = () => {
    if (reason.trim().length < 3) { setError('A reason of at least 3 characters is required.'); document.getElementById('reason-input')?.focus(); return; }
    if (reason.trim().length > 1000) { setError('Keep the reason under 1000 characters.'); return; }
    setError(null);
    setPhase('confirm');
  };

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(reason.trim(), key.current);
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
      setPhase('edit');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }} title={title} dismissable={!busy}>
      {subject && <div className="mb-4 rounded-md border border-line bg-surface-2 p-3 text-[12.5px]">{subject}</div>}
      {phase === 'edit' ? (
        <form onSubmit={(e) => { e.preventDefault(); review(); }} noValidate className="space-y-3">
          <div>
            <label htmlFor="reason-input" className="label">{reasonLabel}</label>
            <textarea id="reason-input" autoFocus className="input min-h-24" maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
              aria-invalid={error ? true : undefined} aria-describedby={error ? 'reason-err' : 'reason-hint'} />
            {error ? <p id="reason-err" role="alert" className="mt-1.5 text-[11px] text-down">{error}</p>
              : <p id="reason-hint" className="mt-1.5 text-[11px] text-subtle">Required, 3–1000 characters. Visible to other operators and, for claims, to the claimant.</p>}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary">Review decision</Button>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          <Callout tone={danger ? 'danger' : 'warn'} title={`Confirm: ${actionLabel}`}>
            {consequences ?? 'This decision is recorded permanently in the append-only audit log.'}
          </Callout>
          <div>
            <div className="eyebrow mb-1">Reason</div>
            <p className="whitespace-pre-wrap rounded-md border border-line bg-surface-2 p-2.5 text-[12.5px] text-silver">{reason.trim()}</p>
          </div>
          <p className="flex items-center gap-1.5 text-[11px] text-subtle"><ShieldAlert className="size-3" aria-hidden /> Recorded with your operator wallet and a timestamp. It cannot be edited afterwards.</p>
          <div className="flex justify-between gap-2">
            <Button variant="ghost" onClick={() => setPhase('edit')} disabled={busy}><ArrowLeft className="size-3.5" aria-hidden /> Edit reason</Button>
            <Button variant={danger ? 'danger' : 'primary'} onClick={() => void submit()} loading={busy}>{actionLabel}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
