/**
 * Creator Studio (spec 07 §9, spec 09): everything the signed-in wallet manages.
 * Every on-chain change is server-prepared and signed through useTxFlow; Studio data is
 * invalidated after each confirmed transaction so updated relationship status is re-read.
 */
'use client';

import { useState } from 'react';
import { useApi } from '@/lib/api';
import { useWallet } from '@/lib/wallet';
import { WalletGate } from '@/components/domain';
import { Badge, ErrorState, PageHeader, Segmented, Skeleton } from '@/components/ui';
import { ClaimsPanel, LaunchesPanel } from './account-panels';
import { HumansPanel } from './humans-panel';
import { CollaborationsPanel, RequestsPanel } from './relations-panels';

type Tab = 'humans' | 'requests' | 'collabs' | 'claims' | 'launches';
const TAB_LABEL: Record<Tab, string> = { humans: 'My humans', requests: 'Association requests', collabs: 'Collaborations', claims: 'My claims', launches: 'Coins and grants' };

export function StudioConsole() {
  return (
    <div>
      <PageHeader eyebrow="Creator Studio" title="Studio">
        Manage profiles you control, scoped authorizations, association approvals, collaborations, claims and the coins you launched.
      </PageHeader>
      <WalletGate requireSession title="Connect to open Studio">
        <StudioBody />
      </WalletGate>
    </div>
  );
}

function StudioBody() {
  const w = useWallet();
  const q = useApi('getStudio', {}, { enabled: !!w.session, refetchInterval: 15_000 });
  const [tab, setTab] = useState<Tab>('humans');

  if (q.isLoading) return <div className="space-y-3"><Skeleton className="h-10 w-96" /><Skeleton className="h-48" /><Skeleton className="h-48" /></div>;
  if (q.isError) return <div className="panel"><ErrorState error={q.error} retry={() => void q.refetch()} /></div>;
  const s = q.data!;
  const pending = s.incomingRequests.filter((r) => r.status === 'PENDING').length;
  const proposals = s.collaborations.filter((c) => c.status === 'PROPOSED' && c.proposedBy !== s.wallet && s.humans.some((h) => h.slug === c.humanB.slug)).length;

  const count = (n: number) => (n > 0 ? <Badge tone="iris" className="ml-1.5">{n}</Badge> : null);
  const options = [
    { value: 'humans' as const, label: <>My humans{count(s.humans.length)}</> },
    { value: 'requests' as const, label: <>Association requests{count(pending)}</> },
    { value: 'collabs' as const, label: <>Collaborations{count(proposals)}</> },
    { value: 'claims' as const, label: <>My claims{count(s.claims.filter((c) => c.status === 'REJECTED').length)}</> },
    { value: 'launches' as const, label: <>Coins &amp; grants</> },
  ];

  return (
    <div>
      <div className="mb-5 overflow-x-auto">
        <Segmented label="Studio sections" value={tab} onChange={setTab} options={options} />
      </div>
      <div role="tabpanel" aria-label={TAB_LABEL[tab]} key={tab} className="animate-fade-in">
        {tab === 'humans' && <HumansPanel studio={s} />}
        {tab === 'requests' && <RequestsPanel studio={s} me={s.wallet} />}
        {tab === 'collabs' && <CollaborationsPanel studio={s} me={s.wallet} />}
        {tab === 'claims' && <ClaimsPanel studio={s} />}
        {tab === 'launches' && <LaunchesPanel studio={s} />}
      </div>
    </div>
  );
}
