'use client';

import { CheckCircle2, Clock, Scale } from 'lucide-react';
import type { RewardsView } from '@kintra/shared';
import { Badge, InfoPopover } from '@/components/ui';
import { amount, dateTime, decimalsOf, shortKey, timeAgo } from '@/lib/format';

type Recon = RewardsView['reconciliation'];

export const RECON_COPY: Record<Recon['status'], { label: string; tone: 'up' | 'warn' | 'info'; text: string }> = {
  MATCHED: { label: 'Ledger matches chain', tone: 'up', text: 'Every accrual and claim in KINTRA’s append-only ledger adds up to the entitlement held by the on-chain reward router.' },
  VARIANCE: { label: 'Variance detected', tone: 'warn', text: 'The ledger and the chain disagree for at least one asset. Claims are always built from the on-chain entitlement, never from the ledger, while the difference is investigated.' },
  PENDING: { label: 'Reconciliation pending', tone: 'info', text: 'Recent events have not been reconciled yet. Claimable amounts are still read directly from the chain.' },
};

export function ReconciliationBadge({ recon }: { recon: Recon }) {
  const c = RECON_COPY[recon.status];
  const Icon = recon.status === 'MATCHED' ? CheckCircle2 : recon.status === 'VARIANCE' ? Scale : Clock;
  return (
    <span className="inline-flex items-center gap-1">
      <Badge tone={c.tone} icon={<Icon />}>{recon.status} · {c.label}</Badge>
      <InfoPopover label="About reconciliation">
        <p className="mb-1 font-semibold text-fg">Ledger vs chain</p>
        <p>{c.text}</p>
        <p className="mt-2 text-subtle">{recon.checkedAt ? `Last checked ${timeAgo(recon.checkedAt)}` : 'Not checked yet'}</p>
      </InfoPopover>
    </span>
  );
}

export function ReconciliationPanel({ recon, symbolOf }: { recon: Recon; symbolOf?: (mint: string) => string | undefined }) {
  const c = RECON_COPY[recon.status];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ReconciliationBadge recon={recon} />
        <span className="text-[11px] text-subtle">{recon.checkedAt ? <>checked <span title={recon.checkedAt}>{dateTime(recon.checkedAt)}</span></> : 'never checked'}</span>
      </div>
      <p className="text-xs leading-relaxed text-muted">{c.text}</p>
      {recon.status === 'VARIANCE' && recon.variance.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-warn/30">
          <table className="data-table text-xs">
            <caption className="sr-only">Reconciliation variance by asset</caption>
            <thead><tr><th scope="col">Asset</th><th scope="col" className="r">Ledger</th><th scope="col" className="r">Chain</th><th scope="col" className="r">Difference</th></tr></thead>
            <tbody>
              {recon.variance.map((v) => {
                const d = decimalsOf(v.mint);
                const diff = BigInt(v.ledger) - BigInt(v.chain);
                return (
                  <tr key={v.mint}>
                    <td className="num">{symbolOf?.(v.mint) ?? shortKey(v.mint)}</td>
                    <td className="r num">{amount(v.ledger, d, { compact: false })}</td>
                    <td className="r num">{amount(v.chain, d, { compact: false })}</td>
                    <td className="r num text-warn">{diff > 0n ? '+' : diff < 0n ? '−' : ''}{amount(diff < 0n ? -diff : diff, d, { compact: false })}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
