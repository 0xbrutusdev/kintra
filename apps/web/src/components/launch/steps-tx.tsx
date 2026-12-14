'use client';

import Link from 'next/link';
import { ArrowRight, CircleHelp, Lock, RotateCcw, ShieldCheck, XCircle } from 'lucide-react';
import {
  describeInstruction, NATIVE_MINT, type CoinSummary, type LaunchQuote, type LaunchVerification, type RouteResponse,
} from '@kintra/shared';
import { IdentityBadge, RelationshipBadge, TokenGlyph } from '@/components/domain';
import type { TxOutcome } from '@/components/tx/tx-flow';
import { Badge, Button, Callout, CopyKey, cx, ErrorState, Spinner } from '@/components/ui';
import { amount, shortKey, sol } from '@/lib/format';
import { CostTable, IrreversibleList } from './launch-preview';

export type LaunchTx = RouteResponse<'launchTransaction'>;

// ---------- 8. Simulate ----------

export function StepSimulate({ quote, prepared, preparing, error, onPrepare, wallet, canPrepare }: {
  quote: LaunchQuote | null; prepared: LaunchTx | null; preparing: boolean; error: unknown; onPrepare: () => void; wallet: string | null; canPrepare: boolean;
}) {
  const sim = prepared?.unsigned.simulation ?? null;
  const mine = (sim?.balanceDeltas ?? []).filter((d) => d.owner === wallet && d.delta !== '0');
  const mintMoved = prepared && quote?.mint && prepared.mint !== quote.mint;
  return (
    <div className="space-y-4">
      <p className="text-xs leading-relaxed text-muted">
        The server builds the exact launch transaction for your wallet and dry-runs it against the cluster. Nothing is signed or sent here.
        The signing dialog re-checks the bytes and simulates again before asking for your signature.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={prepared ? 'secondary' : 'primary'} onClick={onPrepare} loading={preparing} disabled={!canPrepare}>
          {prepared ? <><RotateCcw className="size-3.5" aria-hidden /> Rebuild & re-simulate</> : <>Build & simulate</>}
        </Button>
        {!canPrepare && <span className="text-[11px] text-warn">Resolve all issues on earlier steps first.</span>}
      </div>
      {!!error && <ErrorState error={error} />}

      {prepared && sim && (
        <div className="space-y-3" aria-live="polite">
          <div className={cx('flex items-center gap-2 rounded-md border px-3 py-2.5 text-xs', sim.ok ? 'border-up/30 bg-up-wash text-up' : 'border-down/30 bg-down-wash text-down')}>
            {sim.ok ? <ShieldCheck className="size-4" aria-hidden /> : <XCircle className="size-4" aria-hidden />}
            {sim.ok ? `Simulation succeeded at slot ${sim.slot.toLocaleString()}.` : `Simulation failed: ${sim.error?.message ?? 'unknown error'} (${sim.error?.code ?? '—'})`}
          </div>
          {mintMoved && <Callout tone="warn" title="Predicted mint changed">The quote predicted {shortKey(quote!.mint, 6)} but the transaction creates {shortKey(prepared.mint, 6)}. Review the addresses below before signing.</Callout>}
          <dl className="grid gap-x-4 gap-y-1 text-[12px] sm:grid-cols-[auto_1fr]">
            <dt className="text-subtle">Mint</dt><dd className="num break-all">{prepared.mint}</dd>
            <dt className="text-subtle">Pool</dt><dd className="num break-all">{prepared.poolAddress}</dd>
            <dt className="text-subtle">Valid until slot</dt><dd className="num">{prepared.unsigned.lastValidSlot.toLocaleString()}</dd>
          </dl>
          <div>
            <div className="eyebrow mb-1.5 flex items-center gap-1.5"><Lock className="size-3" aria-hidden /> Instructions (decoded from the transaction)</div>
            <ul className="space-y-1.5">
              {prepared.unsigned.tx.instructions.map((ix, i) => {
                const d = describeInstruction(ix);
                return (
                  <li key={i} className="panel-raised px-3 py-2">
                    <details>
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                        <span className="text-[13px] font-medium"><span className="num mr-2 text-[10px] text-subtle">{i + 1}</span>{d.title}</span>
                        {d.irreversible && <Badge tone="warn">Irreversible</Badge>}
                      </summary>
                      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-line pt-2 text-[11px]">
                        {d.details.map((x) => <div key={x.label} className="contents"><dt className="text-subtle">{x.label}</dt><dd className="num break-all text-silver">{x.value}</dd></div>)}
                      </dl>
                    </details>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="rounded-md border border-line bg-surface-2 px-3 py-2.5">
            <div className="eyebrow mb-1.5">Simulated effect on your wallet</div>
            {mine.length ? (
              <ul className="space-y-1">
                {mine.map((d, i) => {
                  const neg = d.delta.startsWith('-');
                  return (
                    <li key={i} className="flex justify-between text-[12.5px]">
                      <span className="text-muted">{d.symbol}{d.mint === NATIVE_MINT && <span className="text-subtle"> (incl. network fee)</span>}</span>
                      <span className={cx('num', neg ? 'text-down' : 'text-up')}>{neg ? '−' : '+'}{amount(d.delta.replace('-', ''), d.decimals, { compact: false, maxFrac: 6 })}</span>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="text-xs text-muted">No balance change for your wallet besides fees.</p>}
            <div className="mt-2 flex justify-between border-t border-line pt-2 text-[11px] text-subtle"><span>Network fee</span><span className="num">{sol(sim.feeLamports, { maxFrac: 6 })} SOL</span></div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- 9. Sign ----------

export function StepSign({ quote, prepared, outcome, onSign, onRebuild, signing }: {
  quote: LaunchQuote | null; prepared: LaunchTx | null; outcome: TxOutcome | null; onSign: () => void; onRebuild: () => void; signing: boolean;
}) {
  if (!prepared || !quote) return <p className="text-xs text-muted">Build and simulate the transaction first.</p>;
  const failed = outcome?.status === 'FAILED' ? outcome : null;
  return (
    <div className="space-y-4">
      <CostTable quote={quote} />
      <IrreversibleList items={quote.irreversible.length ? quote.irreversible : ['Token name, symbol and supply', 'Curve parameters and fee level', 'The human this coin is linked to']} />
      <p className="text-xs leading-relaxed text-muted">
        Your wallet will show the decoded instructions and a fresh simulation. The launch is one atomic transaction: either the mint, pool
        {quote.costs.initialBuyLamports !== '0' ? ' and your initial buy' : ''} are all created, or nothing happens.
      </p>
      {failed && (
        <Callout tone="danger" title="The launch did not go through">
          {failed.message} <span className="num text-[10px] text-subtle">({failed.code})</span>
          <div className="mt-2"><Button size="sm" onClick={onRebuild}><RotateCcw className="size-3.5" aria-hidden /> Rebuild transaction</Button></div>
        </Callout>
      )}
      {!prepared.unsigned.simulation.ok && <Callout tone="danger">The pre-simulation failed. Rebuild on the Simulate step before signing.</Callout>}
      <Button variant="primary" size="lg" onClick={onSign} loading={signing} disabled={!prepared.unsigned.simulation.ok || !!failed}>
        Review & sign launch <ArrowRight className="size-4" aria-hidden />
      </Button>
    </div>
  );
}

// ---------- 10. Confirm & publish ----------

export function StepPublish({ outcome, verification, checking, checkError, onCheck, canRebuild, onRebuild }: {
  outcome: TxOutcome | null; verification: LaunchVerification | null; checking: boolean; checkError: unknown;
  onCheck: () => void; canRebuild: boolean; onRebuild: () => void;
}) {
  if (!outcome) return <p className="text-xs text-muted">Sign the launch transaction first.</p>;
  const sig = outcome.status === 'CONFIRMED' || outcome.status === 'UNKNOWN' ? outcome.signature : outcome.status === 'FAILED' ? outcome.signature : null;
  return (
    <div className="space-y-4" aria-live="polite">
      {sig && <div className="flex items-center justify-between text-[12px] text-muted"><span>Signature</span><CopyKey value={sig} chars={8} /></div>}

      {verification?.state === 'FAILED' && (
        <Callout tone="danger" title="Launch failed on-chain">
          {verification.error?.message ?? 'The transaction failed.'} Nothing was created. You can rebuild a fresh transaction.
          <div className="mt-2"><Button size="sm" onClick={onRebuild}><RotateCcw className="size-3.5" aria-hidden /> Rebuild transaction</Button></div>
        </Callout>
      )}

      {outcome.status === 'UNKNOWN' && verification?.state !== 'CONFIRMED' && verification?.state !== 'FAILED' && (
        <Callout tone="warn" title="Outcome unknown — do not launch again yet">
          The transaction may still land. Launching again now could create a second coin. Check its status first; once the
          transaction&apos;s validity window has passed without it landing, rebuilding is safe.
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" onClick={onCheck} loading={checking}><CircleHelp className="size-3.5" aria-hidden /> Check status</Button>
            {canRebuild && <Button size="sm" onClick={onRebuild}><RotateCcw className="size-3.5" aria-hidden /> Expired — rebuild safely</Button>}
          </div>
        </Callout>
      )}

      {outcome.status === 'CONFIRMED' && verification?.state !== 'CONFIRMED' && verification?.state !== 'FAILED' && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 rounded-md border border-iris/30 bg-iris-wash px-3 py-2.5 text-xs text-iris-strong">
            <Spinner className="text-iris-strong" /> Confirmed on-chain. Verifying the launch from chain data before publishing…
          </div>
          <Button size="sm" onClick={onCheck} loading={checking}>Check verification again</Button>
          <p className="text-[11px] text-subtle">Verification is idempotent: checking again never creates a duplicate launch.</p>
        </div>
      )}

      {outcome.status === 'FAILED' && <Callout tone="danger" title="Launch not completed">{outcome.message}</Callout>}
      {!!checkError && <ErrorState error={checkError} />}
    </div>
  );
}

export function Published({ coin, onAnother }: { coin: CoinSummary; onAnother: () => void }) {
  return (
    <div className="panel relative overflow-hidden p-6 sm:p-10">
      <svg aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-[420px] text-iris/30" viewBox="0 0 200 200">
        <circle cx="100" cy="100" r="40" fill="none" stroke="currentColor" strokeWidth="0.5" />
        <circle cx="100" cy="100" r="66" fill="none" stroke="currentColor" strokeWidth="0.5" strokeDasharray="2 4" />
        <circle cx="100" cy="100" r="92" fill="none" stroke="currentColor" strokeWidth="0.4" />
        <g className="origin-center motion-safe:animate-[spin_18s_linear_infinite]" style={{ transformBox: 'view-box' }}>
          <circle cx="100" cy="34" r="2.4" fill="var(--color-iris-strong)" />
        </g>
        <g className="origin-center motion-safe:animate-[spin_30s_linear_infinite_reverse]" style={{ transformBox: 'view-box' }}>
          <circle cx="192" cy="100" r="1.8" fill="var(--color-silver)" />
        </g>
      </svg>
      <div className="relative max-w-xl animate-rise">
        <div className="eyebrow mb-3">Published · verified from chain data</div>
        <div className="flex items-center gap-4">
          <TokenGlyph seed={coin.imageSeed} symbol={coin.symbol} size={72} />
          <div>
            <h2 className="display text-4xl">{coin.name}</h2>
            <p className="num text-sm text-muted">{coin.symbol}</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-subtle">Linked to {coin.human.displayName}</span>
          <IdentityBadge status={coin.human.identityStatus} />
          <RelationshipBadge relationship={coin.relationship} />
        </div>
        <p className="mt-2 text-[12px] text-muted">{coin.relationship.disclosure}</p>
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12px]">
          <dt className="text-subtle">Mint</dt><dd><CopyKey value={coin.mint} chars={8} /></dd>
          <dt className="text-subtle">Pool</dt><dd><CopyKey value={coin.market.poolAddress} chars={8} /></dd>
          <dt className="text-subtle">Signature</dt><dd><CopyKey value={coin.createdSignature} chars={8} /></dd>
        </dl>
        <div className="mt-6 flex flex-wrap gap-2">
          <Link href={`/coins/${coin.mint}`} className="inline-flex h-11 items-center gap-2 rounded-sm bg-iris px-5 text-sm font-semibold text-ink hover:bg-iris-strong">
            Open coin page <ArrowRight className="size-4" aria-hidden />
          </Link>
          <Link href="/studio" className="inline-flex h-11 items-center rounded-sm border border-line-strong bg-surface-3 px-5 text-sm hover:bg-surface-4">Creator Studio</Link>
          <Button size="lg" variant="ghost" onClick={onAnother}>Launch another</Button>
        </div>
      </div>
    </div>
  );
}
