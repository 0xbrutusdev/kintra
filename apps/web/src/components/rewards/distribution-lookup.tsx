'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { Lock, LockOpen, Search } from 'lucide-react';
import { isValidPubkey, type Distribution } from '@kintra/shared';
import { useApi } from '@/lib/api';
import { bps } from '@/lib/format';
import { MarketStatusBadge } from '@/components/domain';
import { Badge, Button, Callout, CopyKey, ErrorState, Field, Skeleton } from '@/components/ui';
import { ROLE_UI } from './fee-flow';

/** Paste a pool address or pick one → GET /rewards/distributions/:marketId. */
export function DistributionLookup() {
  const [input, setInput] = useState('');
  const [pool, setPool] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const humans = useApi('listHumans', { query: { sort: 'marketCap', limit: 20 } }, { staleTime: 60_000 });
  const coins = useApi('listCoins', { query: { sort: 'marketCap', limit: 30 } }, { staleTime: 60_000 });
  const dist = useApi('getDistribution', { params: { marketId: pool ?? '' } }, { enabled: !!pool });

  const options = [
    ...(humans.data?.items ?? []).filter((h) => h.market).map((h) => ({ pool: h.market!.poolAddress, label: `${h.symbol ?? h.displayName} · human market` })),
    ...(coins.data?.items ?? []).map((c) => ({ pool: c.market.poolAddress, label: `${c.symbol} · community coin (${c.human.displayName})` })),
  ];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = input.trim();
    if (!isValidPubkey(v)) { setErr('Enter a valid base58 pool address.'); return; }
    setErr(null);
    setPool(v);
  };

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <Field label="Pick a market" htmlFor="dist-pick">
          <select id="dist-pick" className="input" value={options.some((o) => o.pool === pool) ? pool! : ''} onChange={(e) => { if (e.target.value) { setPool(e.target.value); setInput(e.target.value); setErr(null); } }}>
            <option value="">{humans.isLoading || coins.isLoading ? 'Loading markets…' : 'Select a market'}</option>
            {options.map((o) => <option key={o.pool} value={o.pool}>{o.label}</option>)}
          </select>
        </Field>
        <Field label="…or paste a pool address" htmlFor="dist-pool" error={err}>
          <input id="dist-pool" className="input num" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Pool address (base58)" spellCheck={false} autoComplete="off" />
        </Field>
        <Button type="submit" variant="secondary" className="md:mb-0"><Search className="size-3.5" aria-hidden />Look up</Button>
      </form>

      {pool && (dist.isLoading ? <Skeleton className="h-48" /> : dist.error || !dist.data ? <ErrorState error={dist.error} retry={() => void dist.refetch()} /> : <DistributionCard d={dist.data} />)}
    </div>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (<><dt className="text-subtle">{k}</dt><dd className="min-w-0 text-silver">{children}</dd></>);
}

function Recipients({ title, feeBps, recipients }: { title: string; feeBps: number; recipients: Distribution['recipients'] }) {
  const sum = recipients.reduce((t, r) => t + r.bps, 0);
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-2"><h4 className="eyebrow">{title}</h4><span className="num text-[11px] text-muted">fee {bps(feeBps)}</span></div>
      <table className="data-table text-xs">
        <caption className="sr-only">{title} recipients</caption>
        <thead><tr><th scope="col">Role</th><th scope="col">Recipient</th><th scope="col" className="r">Share</th></tr></thead>
        <tbody>
          {recipients.map((r) => (
            <tr key={r.role}>
              <td><span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-[2px]" style={{ background: ROLE_UI[r.role].color }} />{ROLE_UI[r.role].label}</span><div className="mt-0.5 text-[10.5px] text-subtle">{r.note}</div></td>
              <td>{r.recipient ? <CopyKey value={r.recipient} /> : <span className="text-subtle">vault / unset</span>}</td>
              <td className="r num">{r.bps.toLocaleString()} bps</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={2} className="text-[11px] text-subtle">Sum (must equal 10,000)</td><td className={`r num ${sum === 10_000 ? 'text-up' : 'text-down'}`}>{sum.toLocaleString()}{sum === 10_000 ? ' ✓' : ' ✗'}</td></tr></tfoot>
      </table>
    </div>
  );
}

function DistributionCard({ d }: { d: Distribution }) {
  return (
    <article className="panel-raised space-y-4 p-4" aria-label="Distribution configuration">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="iris">Version {d.version}</Badge>
        <Badge>{d.kind === 'HUMAN' ? 'Human market' : 'Community coin'}</Badge>
        <MarketStatusBadge status={d.status} />
        {d.timelocked ? <Badge tone="up" icon={<Lock />}>Timelocked updates</Badge> : <Badge tone="warn" icon={<LockOpen />}>Not timelocked</Badge>}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[auto_1fr_auto_1fr]">
        <Row k="Pool"><CopyKey value={d.pool} chars={6} /></Row>
        <Row k="Effective slot"><span className="num">{d.effectiveSlot.toLocaleString()}</span></Row>
        <Row k="Fee asset"><span className="num">{d.feeAssetSymbol}</span> <CopyKey value={d.feeAssetMint} /></Row>
        <Row k="Denominator"><span className="num">{d.denominatorBps.toLocaleString()} bps</span></Row>
        <Row k="Update authority"><CopyKey value={d.updateAuthority} chars={6} /></Row>
        <Row k="Rounding">{d.roundingPolicy}</Row>
      </dl>
      <div className="grid gap-4 md:grid-cols-2">
        <Recipients title={d.status === 'GRADUATED' ? 'Bonding (historical)' : 'Bonding (current)'} feeBps={d.feeBps} recipients={d.recipients} />
        <Recipients title={d.status === 'GRADUATED' ? 'After graduation (current)' : 'After graduation'} feeBps={d.postGraduation.feeBps} recipients={d.postGraduation.recipients} />
      </div>
      <Callout tone="info" title="Unclaimed rewards">{d.unclaimedPolicy}</Callout>
    </article>
  );
}
