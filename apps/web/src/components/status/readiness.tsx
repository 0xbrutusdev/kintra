/**
 * Mainnet-readiness gate (spec 14 "Production", spec 04 §6, spec 12 §4). Rendered honestly: nothing
 * here is ticked by the UI. Where the build itself can prove a gate is NOT met (e.g. `sim:` program
 * IDs), the evidence is computed from shared constants rather than hard-coded.
 */
'use client';

import { CircleDashed, OctagonX, Square } from 'lucide-react';
import { FEATURE_FLAGS, PROGRAMS, TRADING_ENABLED_CLUSTERS, type Cluster } from '@kintra/shared';
import { Badge } from '@/components/ui';

type GateState = 'NOT_MET' | 'NOT_STARTED' | 'PARTIAL' | 'PENDING';
const STATE_UI: Record<GateState, { label: string; tone: 'down' | 'neutral' | 'warn' | 'info' }> = {
  NOT_MET: { label: 'Not met', tone: 'down' },
  NOT_STARTED: { label: 'Not started', tone: 'neutral' },
  PARTIAL: { label: 'Partial', tone: 'warn' },
  PENDING: { label: 'Pending', tone: 'info' },
};

interface Gate { id: string; title: string; ref: string; state: GateState; evidence: string }

export function Readiness({ cluster }: { cluster?: Cluster }) {
  const programs = Object.entries(PROGRAMS);
  const placeholders = programs.filter(([, id]) => id.startsWith('sim:'));

  const groups: { title: string; gates: Gate[] }[] = [
    {
      title: 'Programs & authorities',
      gates: [
        { id: 'audit', title: 'Independent security audit completed and signed off', ref: '14 · 04 §6 · 12 §4', state: 'NOT_STARTED', evidence: 'No audit has been commissioned. The on-chain logic runs in a simulated cluster.' },
        { id: 'ids', title: 'Program IDs and IDL versions pinned and verified', ref: '14 · 04 §6', state: 'NOT_MET', evidence: `${placeholders.length} of ${programs.length} program identifiers are \`sim:\` placeholders (${placeholders.map(([k]) => k).join(', ')}).` },
        { id: 'bytecode', title: 'Deployed bytecode and upgrade authority verified; reproducible build', ref: '04 §6', state: 'NOT_STARTED', evidence: 'Nothing is deployed to a public cluster.' },
        { id: 'multisig', title: 'Multisig / timelock policy for upgrade and fee-config authorities', ref: '04 §6 · 11 §2', state: 'NOT_STARTED', evidence: 'Authorities are single localnet keys derived from public seeds.' },
        { id: 'publish', title: 'Authorities and program addresses publicly documented', ref: '04 §6', state: 'NOT_MET', evidence: 'There are no real addresses to publish yet.' },
        { id: 'soak', title: 'Testnet soak period completed', ref: '04 §6', state: 'NOT_STARTED', evidence: 'No devnet or staging deployment exists.' },
      ],
    },
    {
      title: 'Operations',
      gates: [
        { id: 'monitor', title: 'RPC and indexer monitoring with alerting enabled', ref: '14 · 12 §5', state: 'PARTIAL', evidence: 'This dashboard exposes the metrics; no alerting, paging or SLOs are configured.' },
        { id: 'backup', title: 'Backup and restore tested', ref: '14 · 12 §4', state: 'NOT_STARTED', evidence: 'No restore drill has been run.' },
        { id: 'runbook', title: 'Incident-response runbook approved (severity, on-call, pause authority)', ref: '14 · 12 §6', state: 'NOT_STARTED', evidence: 'No runbook has been written or approved.' },
        { id: 'recon', title: 'Fee reconciliation proven against a real fee path', ref: '12 §4 · 11 §1', state: 'PARTIAL', evidence: 'Ledger-vs-chain reconciliation runs against the simulated router only. The real FEAT/Meteora fee path has not been mapped.' },
        { id: 'rollout', title: 'Limited rollout with rollback / disable plan', ref: '12 §4', state: 'NOT_STARTED', evidence: `Trading may only be enabled on: ${TRADING_ENABLED_CLUSTERS.join(', ')}.` },
      ],
    },
    {
      title: 'Legal & governance',
      gates: [
        { id: 'legal', title: 'Legal review completed (securities, consumer protection, likeness rights)', ref: '14 · 12 §4', state: 'PENDING', evidence: 'Not yet engaged. Seed personas are fictional for this reason.' },
        { id: 'alloc', title: 'Community allocation: legal review and audited escrow', ref: '11 §5', state: 'NOT_STARTED', evidence: `Feature flag communityAllocation = ${String(FEATURE_FLAGS.communityAllocation)}.` },
        { id: 'params', title: 'Economic parameters (curves, fee splits) approved for mainnet', ref: '11 §1 · README', state: 'NOT_MET', evidence: 'All fees and curves are localnet defaults, versioned so they can be replaced.' },
        { id: 'gonogo', title: 'Explicit go/no-go approval for mainnet rollout', ref: '14', state: 'NOT_MET', evidence: 'No approval has been requested; the gates above are open.' },
      ],
    },
  ];
  const all = groups.flatMap((g) => g.gates);

  return (
    <section aria-labelledby="readiness-title" className="panel overflow-hidden">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line bg-surface-2/40 px-5 py-4">
        <div className="max-w-2xl">
          <div className="eyebrow mb-1.5">Release gate · spec 14 Production, 04 §6, 12 §4</div>
          <h2 id="readiness-title" className="display text-3xl">Mainnet readiness</h2>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            This build is a localnet simulation. It is not ready for real assets, and this list says exactly why. No item is checked here until there is
            external evidence for it — a dashboard cannot sign off on its own audit.
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <span className="inline-flex items-center gap-2 rounded-md border border-down/40 bg-down-wash px-3 py-1.5 text-sm font-semibold text-down"><OctagonX className="size-4" aria-hidden />NO-GO</span>
          <span className="num text-[11px] text-subtle">0 / {all.length} gates met · cluster {cluster ?? '—'}</span>
        </div>
      </header>
      <div className="grid gap-px bg-line lg:grid-cols-3">
        {groups.map((g) => (
          <div key={g.title} className="bg-surface-1 p-4">
            <h3 className="eyebrow mb-3">{g.title}</h3>
            <ul className="space-y-3" aria-label={g.title}>
              {g.gates.map((gate) => {
                const ui = STATE_UI[gate.state];
                return (
                  <li key={gate.id} className="flex gap-2.5">
                    {gate.state === 'PARTIAL' || gate.state === 'PENDING'
                      ? <CircleDashed className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden />
                      : <Square className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden />}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span className="text-[13px] leading-snug text-fg"><span className="sr-only">Not checked: </span>{gate.title}</span>
                        <Badge tone={ui.tone}>{ui.label}</Badge>
                      </div>
                      <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{gate.evidence}</p>
                      <p className="num mt-0.5 text-[10px] text-subtle">spec {gate.ref}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
