/**
 * Review console for platform operators (spec 01 §3, 09 §2/§5, 12). Claims, reports,
 * moderation and the append-only audit log. Every decision requires a reason and a confirm step.
 */
'use client';

import { useState } from 'react';
import { ShieldCheck, UserCog } from 'lucide-react';
import type { Session } from '@kintra/shared';
import { api, useApi } from '@/lib/api';
import { useWallet } from '@/lib/wallet';
import { WalletGate } from '@/components/domain';
import { Badge, Button, Callout, PageHeader, Segmented } from '@/components/ui';
import { AuditLog } from './audit-log';
import { ClaimsQueue } from './claims-queue';
import { ModerationPanel, ReportsPanel } from './reports-moderation';

type Tab = 'claims' | 'reports' | 'moderation' | 'audit';
const TABS: { value: Tab; label: string }[] = [
  { value: 'claims', label: 'Claims queue' },
  { value: 'reports', label: 'Reports' },
  { value: 'moderation', label: 'Moderation' },
  { value: 'audit', label: 'Audit log' },
];

export function AdminConsole() {
  return (
    <div>
      <PageHeader eyebrow="Platform operators" title="Review console" action={<Badge tone="warn" icon={<ShieldCheck />}>Operator only</Badge>}>
        Identity claims, abuse reports and coin moderation. Decisions need a written reason and are recorded in an append-only audit log.
      </PageHeader>
      <WalletGate requireSession title="Connect an operator wallet">
        <Gate />
      </WalletGate>
    </div>
  );
}

function Gate() {
  const w = useWallet();
  // The wallet context cannot refresh its session after a role change, so a localnet
  // operator grant is tracked here for this wallet (see final report: foundation gap).
  const [devSession, setDevSession] = useState<Session | null>(null);
  const isAdmin = w.isAdmin || (!!devSession && devSession.wallet === w.publicKey && devSession.roles.includes('ADMIN'));
  if (isAdmin) return <Console />;
  return <NotAdmin onGranted={setDevSession} />;
}

function NotAdmin({ onGranted }: { onGranted: (s: Session) => void }) {
  const w = useWallet();
  const status = useApi('rpcStatus');
  const localnet = status.data?.cluster === 'kintra-localnet';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const grant = async () => {
    setBusy(true);
    setError(null);
    try {
      await w.ensureSession();
      const s = await api('devOperatorSession');
      if (!s.roles.includes('ADMIN')) throw new Error('The API did not grant the ADMIN role.');
      onGranted(s);
      void w.refreshSession().catch(() => {});
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel mx-auto max-w-xl p-6 text-center">
      <UserCog className="mx-auto size-7 text-subtle" aria-hidden />
      <h2 className="display mt-3 text-2xl">Operator access required</h2>
      <p className="mt-2 text-xs leading-relaxed text-muted">This wallet&apos;s session does not have the ADMIN role. Claim decisions, report resolutions and moderation are restricted to platform operators.</p>
      {localnet ? (
        <div className="mt-5 space-y-3 text-left">
          <Callout tone="info" title="Localnet: use the operator persona">
            Switch to the <span className="text-fg">Platform operator</span> demo persona in the wallet menu, then sign in. Persona keys are public and exist only on the simulated cluster.
          </Callout>
          <div className="flex flex-wrap justify-center gap-2">
            {w.personaId !== 'operator' && <Button variant="primary" onClick={() => w.connectPersona('operator')}>Use operator persona</Button>}
            <Button onClick={() => void grant()} loading={busy}>Grant this session operator role (dev only)</Button>
          </div>
          <p className="text-center text-[10.5px] text-subtle">The dev grant calls a LOCALNET-ONLY endpoint that returns 404 on every other cluster.</p>
        </div>
      ) : status.isError ? (
        <p className="mt-4 text-xs text-down" role="alert">Could not determine the cluster: {status.error.message}</p>
      ) : null}
      {error && <p role="alert" className="mt-3 text-xs text-down">{error}</p>}
    </div>
  );
}

function Console() {
  const [tab, setTab] = useState<Tab>('claims');
  const [mint, setMint] = useState<string | null>(null);
  return (
    <div>
      <div className="mb-5 overflow-x-auto"><Segmented label="Review console sections" value={tab} onChange={setTab} options={TABS} /></div>
      <div role="tabpanel" aria-label={TABS.find((t) => t.value === tab)!.label}>
        {tab === 'claims' && <ClaimsQueue />}
        {tab === 'reports' && <ReportsPanel onModerate={(m) => { setMint(m); setTab('moderation'); }} />}
        {tab === 'moderation' && <ModerationPanel mint={mint} setMint={setMint} />}
        {tab === 'audit' && <AuditLog />}
      </div>
    </div>
  );
}
