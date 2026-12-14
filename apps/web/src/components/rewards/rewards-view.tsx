'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Gift, Lock, Scale, ShieldCheck } from 'lucide-react';
import { FEATURE_FLAGS, type RewardBalance, type RewardsView as RewardsData } from '@kintra/shared';
import { api, ApiError, useApiMeta } from '@/lib/api';
import { useWallet } from '@/lib/wallet';
import { amount, decimalsOf, sol } from '@/lib/format';
import { useTxFlow } from '@/components/tx/tx-flow';
import { Freshness, HumanChip, IdentityBadge, Metric, WalletGate } from '@/components/domain';
import { Badge, Button, Card, CardHeader, Empty, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { MetricHeader } from '@/components/pulse/bits';
import { DistributionLookup } from './distribution-lookup';
import { FeeFlow } from './fee-flow';
import { LedgerHistory } from './ledger-history';
import { ReconciliationBadge, ReconciliationPanel } from './reconciliation';

export function RewardsView() {
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Fee shares" title="Rewards">
        Fee shares you can claim, read from the on-chain reward router. KINTRA&apos;s ledger is reconciled against the chain, and claims are always built from on-chain entitlement.
      </PageHeader>

      <Card>
        <WalletGate title="Connect a wallet to see your rewards">
          <RewardsBody />
        </WalletGate>
      </Card>

      <Card aria-labelledby="fees-title">
        <CardHeader eyebrow="Explainer" title={<span id="fees-title">How fees flow</span>} />
        <div className="px-4 pb-4"><FeeFlow /></div>
      </Card>

      <Card aria-labelledby="dist-title">
        <CardHeader eyebrow="Transparency" title={<span id="dist-title">Distribution lookup</span>} />
        <div className="px-4 pb-4">
          <p className="mb-3 max-w-3xl text-xs leading-relaxed text-muted">Every pool has a versioned distribution configuration: who receives which share of its fees, from which slot, under which rounding and update rules — before and after graduation.</p>
          <DistributionLookup />
        </div>
      </Card>

      <Card aria-labelledby="alloc-title">
        <CardHeader eyebrow="Later phase" title={<span id="alloc-title">Community allocation</span>} action={<Badge tone="neutral" icon={<Lock />}>{FEATURE_FLAGS.communityAllocation ? 'Enabled' : 'Not available'}</Badge>} />
        <div className="px-4 pb-4 text-xs leading-relaxed text-muted">
          <p><span className="font-medium text-silver">Not available — requires legal review and audited escrow (spec 11 §5).</span> Contribution windows, caps, vesting and refunds will not be offered until a jurisdiction-specific legal review and an audited escrow design are complete. An allocation will never be marketed as an investment return or a guaranteed profit.</p>
        </div>
      </Card>
    </div>
  );
}

function RewardsBody() {
  const w = useWallet();
  const wallet = w.publicKey!;
  const q = useApiMeta('getRewards', { params: { wallet } }, { refetchInterval: 20_000 });
  if (q.isLoading) return <div className="space-y-3 p-5"><Skeleton className="h-20" /><Skeleton className="h-40" /></div>;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={() => void q.refetch()} />;
  return <Loaded r={q.data.data} wallet={wallet} asOf={q.data.meta.asOf} slot={q.data.meta.slot} />;
}

function Loaded({ r, wallet, asOf, slot }: { r: RewardsData; wallet: string; asOf: string; slot: number | null }) {
  const symbols = new Map<string, string>();
  [...r.balances, ...r.humanVaults.flatMap((v) => v.balances)].forEach((b) => symbols.set(b.mint, b.symbol));

  return (
    <div>
      <div className="grid gap-px border-b border-line bg-line sm:grid-cols-[1fr_1fr_1.4fr]">
        <div className="bg-surface-1 px-5 py-4"><Metric metric="claimable" label="Total claimable (SOL equiv.)" value={sol(r.totalClaimableLamportsEquivalent)} size="lg" sub="Valued at current effective SOL prices" /></div>
        <div className="bg-surface-1 px-5 py-4"><Metric label="Assets with rewards" value={r.balances.length} size="lg" sub={`${r.humanVaults.length} human vault${r.humanVaults.length === 1 ? '' : 's'} linked`} /></div>
        <div className="flex flex-col justify-center gap-1.5 bg-surface-1 px-5 py-4">
          <span className="eyebrow">Reconciliation · ledger vs chain</span>
          <ReconciliationBadge recon={r.reconciliation} />
          <Freshness asOf={asOf} slot={slot} />
        </div>
      </div>

      <section aria-labelledby="claim-title" className="border-b border-line">
        <CardHeader title={<span id="claim-title">Your claimable balances</span>} eyebrow="Per asset · from on-chain entitlement" />
        <BalanceTable balances={r.balances} wallet={wallet} canClaim emptyText="This wallet has no fee shares yet. Creators earn a share of their community coin's trading fees." />
      </section>

      <section aria-labelledby="vault-title" className="border-b border-line">
        <CardHeader title={<span id="vault-title">Human vaults</span>} eyebrow="Fee share accrued for a human" action={<ShieldCheck className="size-4 text-subtle" aria-hidden />} />
        <p className="px-4 pb-3 text-xs leading-relaxed text-muted">The HUMAN share of every fee accrues to a per-human vault. Only the verified human authority can claim it — not coin creators, not traders, not KINTRA.</p>
        {r.humanVaults.length === 0 ? (
          <p className="px-4 pb-4 text-xs text-subtle">No human vaults are linked to this wallet.</p>
        ) : (
          <div className="space-y-3 px-4 pb-4">
            {r.humanVaults.map((v) => (
              <div key={v.human.id} className="panel-raised overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2"><HumanChip human={v.human} /><IdentityBadge status={v.human.identityStatus} /></div>
                  {v.canClaim ? <Badge tone="up" icon={<ShieldCheck />}>You are the verified authority</Badge> : <Badge tone="neutral" icon={<Lock />}>View only</Badge>}
                </div>
                {!v.canClaim && (
                  <p className="border-b border-line px-3 py-2 text-[11px] leading-relaxed text-muted">Claiming is disabled: only the verified human authority wallet for {v.human.displayName} can claim this vault. Connecting a different wallet, launching a coin or holding tokens does not grant that right.</p>
                )}
                <BalanceTable balances={v.balances} wallet={wallet} humanSlug={v.human.slug} canClaim={v.canClaim} emptyText="Nothing accrued yet." />
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="recon-title" className="border-b border-line px-4 pb-4">
        <CardHeader className="px-0" title={<span id="recon-title" className="inline-flex items-center gap-1.5"><Scale className="size-3.5" aria-hidden />Reconciliation</span>} eyebrow="Ledger vs chain" />
        <ReconciliationPanel recon={r.reconciliation} symbolOf={(m) => symbols.get(m)} />
      </section>

      <section aria-labelledby="ledger-title">
        <CardHeader title={<span id="ledger-title">Ledger history</span>} eyebrow="Append-only · accruals and claims" />
        <LedgerHistory wallet={wallet} />
      </section>
    </div>
  );
}

function BalanceTable({ balances, wallet, humanSlug, canClaim, emptyText }: { balances: RewardBalance[]; wallet: string; humanSlug?: string; canClaim: boolean; emptyText: string }) {
  if (balances.length === 0) return <Empty title="Nothing to claim" icon={<Gift />}>{emptyText}</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="data-table min-w-[640px]">
        <caption className="sr-only">Reward balances per asset</caption>
        <thead>
          <tr>
            <th scope="col">Asset</th><th scope="col" className="r">Accrued</th><th scope="col" className="r">Claimed</th>
            <th scope="col" className="r"><MetricHeader metric="claimable" /></th><th scope="col" className="r">SOL equiv.</th><th scope="col"><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        <tbody>{balances.map((b) => <BalanceRow key={b.mint} b={b} wallet={wallet} humanSlug={humanSlug} canClaim={canClaim} />)}</tbody>
      </table>
    </div>
  );
}

function BalanceRow({ b, wallet, humanSlug, canClaim }: { b: RewardBalance; wallet: string; humanSlug?: string; canClaim: boolean }) {
  const tx = useTxFlow();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const d = decimalsOf(b.mint);
  const zero = BigInt(b.claimable) === 0n;

  const claim = async () => {
    setBusy(true); setError(null); setDone(null);
    try {
      const unsigned = await api('rewardClaimTransaction', { body: { wallet, mint: b.mint, humanSlug } });
      const out = await tx.run({
        title: `Claim ${b.symbol}${humanSlug ? ' from human vault' : ''}`,
        description: 'The amount is read from the on-chain reward router. A claim can never exceed the accrued balance, and a duplicate claim is rejected.',
        unsigned,
        confirmLabel: 'Sign claim',
        review: (
          <div className="rounded-md border border-line bg-surface-2 px-3 py-2 text-xs">
            <div className="flex justify-between"><span className="text-muted">Claimable now</span><span className="num">{amount(b.claimable, d, { compact: false })} {b.symbol}</span></div>
            <div className="flex justify-between"><span className="text-muted">≈ SOL</span><span className="num">{sol(b.lamportsEquivalent)}</span></div>
          </div>
        ),
        onConfirmed: async () => {
          await Promise.all(['getRewards', 'getRewardHistory', 'getPortfolio'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
        },
      });
      if (out.status === 'CONFIRMED') setDone('Claim confirmed on-chain.');
      else if (out.status === 'FAILED') setError(out.message);
      else if (out.status === 'UNKNOWN') setError('Outcome not confirmed yet. Do not claim again — it is being reconciled.');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <tr>
      <td><span className="num text-[13px] text-fg">{b.symbol}</span></td>
      <td className="r num text-muted">{amount(b.accrued, d)}</td>
      <td className="r num text-muted">{amount(b.claimed, d)}</td>
      <td className="r num text-fg">{amount(b.claimable, d)}</td>
      <td className="r num">{sol(b.lamportsEquivalent)}</td>
      <td className="r">
        <div className="flex flex-col items-end gap-1">
          <Button size="sm" variant={canClaim && !zero ? 'primary' : 'secondary'} disabled={!canClaim || zero} loading={busy} onClick={() => void claim()} aria-label={`Claim ${b.symbol}`}>
            {canClaim ? 'Claim' : <><Lock className="size-3" aria-hidden />Authority only</>}
          </Button>
          {error && <span role="alert" className="max-w-56 text-right text-[11px] text-down">{error}</span>}
          {done && <span role="status" className="text-[11px] text-up">{done}</span>}
        </div>
      </td>
    </tr>
  );
}
