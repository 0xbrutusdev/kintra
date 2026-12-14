/**
 * The ONE path by which this app signs and submits a transaction.
 *
 *   const tx = useTxFlow();
 *   const outcome = await tx.run({
 *     title: 'Buy LUMEN',
 *     unsigned,                      // server-prepared (trades, launches, authorizations) …
 *     // instructions: [...],        // … or locally built (faucet, transfers)
 *     review: <QuoteBreakdown … />,  // optional extra context shown above the instructions
 *     onConfirmed: (sig) => api('tradeVerify', { body: { signature: sig } }),
 *   });
 *   if (outcome.status === 'CONFIRMED') …
 *
 * What it guarantees (spec 08 §4–5, 12 §2):
 *  - the instructions shown are decoded from the transaction itself, never from a server summary;
 *  - a server-prepared transaction is rejected unless its fee payer is this wallet, its cluster is
 *    the connected cluster and the bytes to sign equal our own canonical serialization;
 *  - it is simulated before the wallet is asked to sign, and a failing simulation blocks signing;
 *  - nothing is reported complete on submission: the outcome is read back from the cluster and
 *    always resolves to CONFIRMED, FAILED, EXPIRED or UNKNOWN (with a no-blind-retry warning).
 */
'use client';

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertOctagon, ArrowRight, Check, CircleHelp, Lock, ShieldCheck } from 'lucide-react';
import {
  base64, classifyFailure, describeInstruction, FAILURE_CLASSES, NATIVE_MINT, txSignBytes, zSimTransaction,
  type FailureClass, type Instruction, type SimTransaction, type SimulationView, type TxLifecycle, type UnsignedTx,
} from '@kintra/shared';
import { api, ApiError } from '@/lib/api';
import { amount, sol } from '@/lib/format';
import { useWallet } from '@/lib/wallet';
import { Badge, Button, Callout, CopyKey, cx, Modal, Spinner } from '../ui';

export interface TxRequest {
  title: string;
  description?: ReactNode;
  unsigned?: UnsignedTx;
  instructions?: Instruction[];
  review?: ReactNode;
  confirmLabel?: string;
  /** runs after the cluster confirms; use it to call the matching /verify endpoint */
  onConfirmed?: (signature: string) => Promise<unknown> | unknown;
}

export type TxOutcome =
  | { status: 'CONFIRMED'; signature: string; /** whatever onConfirmed returned (e.g. the verification) */ result?: unknown; resultError?: unknown }
  | { status: 'FAILED'; signature: string | null; failure: FailureClass; code: string; message: string }
  | { status: 'UNKNOWN'; signature: string }
  | { status: 'CANCELLED' };

interface Failure { failure: FailureClass; code: string; message: string }
interface State {
  req: TxRequest;
  phase: TxLifecycle;
  tx: SimTransaction | null;
  simulation: SimulationView | null;
  integrity: string | null;
  failure: Failure | null;
  signature: string | null;
}

const Ctx = createContext<{ run: (req: TxRequest) => Promise<TxOutcome> } | null>(null);

export function useTxFlow() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useTxFlow must be used inside <TxFlowProvider>');
  return v;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function toFailure(e: unknown): Failure {
  if (e instanceof ApiError) {
    const chainCode = (e.details as { chainCode?: string } | undefined)?.chainCode;
    const code = e.code === 'NETWORK' ? 'CHAIN_UNAVAILABLE' : chainCode ?? e.code;
    return { failure: classifyFailure(code), code, message: e.message };
  }
  return { failure: 'PROGRAM_ERROR', code: 'UNKNOWN', message: (e as Error)?.message ?? 'Unknown error' };
}

export function TxFlowProvider({ children }: { children: ReactNode }) {
  const wallet = useWallet();
  const qc = useQueryClient();
  const [state, setState] = useState<State | null>(null);
  const resolver = useRef<((o: TxOutcome) => void) | null>(null);
  const confirmedResult = useRef<{ result?: unknown; resultError?: unknown }>({});
  const patch = (p: Partial<State>) => setState((s) => (s ? { ...s, ...p } : s));

  const finish = useCallback((o: TxOutcome) => {
    resolver.current?.(o);
    resolver.current = null;
    setState(null);
  }, []);

  const run = useCallback(async (req: TxRequest): Promise<TxOutcome> => {
    if (!wallet.publicKey) { wallet.openConnect(); return { status: 'CANCELLED' }; }
    const promise = new Promise<TxOutcome>((res) => { resolver.current = res; });
    setState({ req, phase: 'SIMULATING', tx: null, simulation: null, integrity: null, failure: null, signature: null });
    try {
      const status = await api('rpcStatus');
      let tx: SimTransaction;
      let simulation: SimulationView;
      let integrity: string | null = null;
      if (req.unsigned) {
        const parsed = zSimTransaction.safeParse(req.unsigned.tx);
        if (!parsed.success) integrity = 'The transaction is malformed.';
        tx = req.unsigned.tx;
        if (!integrity && tx.feePayer !== wallet.publicKey) integrity = 'The transaction was built for a different wallet.';
        if (!integrity && tx.cluster !== status.cluster) integrity = `The transaction targets ${tx.cluster}, but you are connected to ${status.cluster}.`;
        if (!integrity && base64.encode(txSignBytes(tx)) !== req.unsigned.signBytesBase64) integrity = 'The bytes to sign do not match the transaction shown.';
        // re-simulate locally-visible state rather than trusting the embedded result
        simulation = integrity ? req.unsigned.simulation : await api('rpcSimulate', { body: { tx } });
      } else {
        tx = { version: 1, cluster: status.cluster, feePayer: wallet.publicKey, recentBlockhash: status.blockhash, instructions: req.instructions ?? [] };
        simulation = await api('rpcSimulate', { body: { tx } });
      }
      patch({ tx, simulation, integrity, phase: integrity || !simulation.ok ? 'SIMULATION_FAILED' : 'AWAITING_SIGNATURE' });
    } catch (e) {
      patch({ phase: 'SIMULATION_FAILED', failure: toFailure(e) });
    }
    return promise;
  }, [wallet]);

  const submit = useCallback(async () => {
    const s = state;
    if (!s?.tx || s.phase !== 'AWAITING_SIGNATURE') return;
    let signature: string | null = null;
    try {
      const signed = wallet.signTransaction(s.tx);
      signature = signed.signature;
      patch({ phase: 'SUBMITTED', signature });
      await api('rpcSend', { body: signed });
      patch({ phase: 'CONFIRMING' });
    } catch (e) {
      const f = toFailure(e);
      // A network error AFTER signing means we cannot know whether it landed.
      if (signature && f.code === 'CHAIN_UNAVAILABLE') { patch({ phase: 'CONFIRMING' }); }
      else { patch({ phase: f.failure === 'BLOCKHASH_EXPIRED' || f.failure === 'STALE_QUOTE' ? 'EXPIRED' : 'FAILED', failure: f }); return; }
    }
    // read the outcome back from the cluster
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        const st = await api('rpcSignature', { params: { signature: signature! } });
        if (st.state === 'CONFIRMED') {
          confirmedResult.current = {};
          try { confirmedResult.current.result = await s.req.onConfirmed?.(signature!); } catch (err) { confirmedResult.current.resultError = err; /* verification endpoints are idempotent; callers may retry */ }
          wallet.refreshBalances();
          void qc.invalidateQueries();
          patch({ phase: 'CONFIRMED' });
          return;
        }
        if (st.state === 'FAILED') {
          wallet.refreshBalances();
          const code = st.error?.code ?? 'PROGRAM_ERROR';
          patch({ phase: 'FAILED', failure: { failure: classifyFailure(code), code, message: st.error?.message ?? 'The transaction failed on-chain.' } });
          return;
        }
      } catch { /* transient: keep polling until the deadline */ }
      await sleep(450);
    }
    patch({ phase: 'UNKNOWN', failure: { failure: 'CONFIRMATION_TIMEOUT', code: 'CONFIRMATION_TIMEOUT', message: 'No confirmation within 30 seconds.' } });
  }, [state, wallet, qc]);

  const close = useCallback(() => {
    const s = state;
    if (!s) return;
    if (s.phase === 'CONFIRMED') finish({ status: 'CONFIRMED', signature: s.signature!, ...confirmedResult.current });
    else if (s.phase === 'UNKNOWN') finish({ status: 'UNKNOWN', signature: s.signature! });
    else if ((s.phase === 'FAILED' || s.phase === 'EXPIRED' || s.phase === 'SIMULATION_FAILED') && (s.failure || s.simulation?.error || s.integrity)) {
      const f = s.failure ?? (s.simulation?.error
        ? { failure: classifyFailure(s.simulation.error.code), code: s.simulation.error.code, message: s.simulation.error.message }
        : { failure: 'SIMULATION_ERROR' as FailureClass, code: 'TRANSACTION_MISMATCH', message: s.integrity ?? 'Integrity check failed' });
      finish({ status: 'FAILED', signature: s.signature, ...f });
    } else finish({ status: 'CANCELLED' });
  }, [state, finish]);

  const busy = state?.phase === 'SUBMITTED' || state?.phase === 'CONFIRMING';

  return (
    <Ctx.Provider value={{ run }}>
      {children}
      {state && (
        <Modal open onOpenChange={(o) => { if (!o && !busy) close(); }} title={state.req.title} description={state.req.description} dismissable={!busy} size="md">
          <TxBody state={state} me={wallet.publicKey} onSubmit={submit} onClose={close} />
        </Modal>
      )}
    </Ctx.Provider>
  );
}

const STEPS: { key: string; label: string; phases: TxLifecycle[] }[] = [
  { key: 'sim', label: 'Simulate', phases: ['SIMULATING', 'SIMULATION_FAILED'] },
  { key: 'sign', label: 'Sign', phases: ['AWAITING_SIGNATURE'] },
  { key: 'submit', label: 'Submit', phases: ['SUBMITTED'] },
  { key: 'confirm', label: 'Confirm', phases: ['CONFIRMING', 'CONFIRMED', 'FAILED', 'EXPIRED', 'UNKNOWN'] },
];

function Stepper({ phase }: { phase: TxLifecycle }) {
  const idx = STEPS.findIndex((s) => s.phases.includes(phase));
  const bad = phase === 'SIMULATION_FAILED' || phase === 'FAILED' || phase === 'EXPIRED';
  const unknown = phase === 'UNKNOWN';
  return (
    <ol className="mb-4 flex items-center gap-1.5" aria-label="Transaction progress">
      {STEPS.map((s, i) => {
        const done = i < idx || phase === 'CONFIRMED';
        const current = i === idx && phase !== 'CONFIRMED';
        return (
          <li key={s.key} className="flex flex-1 items-center gap-1.5" aria-current={current ? 'step' : undefined}>
            <span className={cx('flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] num',
              done ? 'border-up/50 bg-up-wash text-up' : current ? (bad ? 'border-down/60 bg-down-wash text-down' : unknown ? 'border-warn/60 bg-warn-wash text-warn' : 'border-iris bg-iris-wash text-iris-strong') : 'border-line-strong text-subtle')}>
              {done ? <Check className="size-3" /> : i + 1}
            </span>
            <span className={cx('text-[11px]', done || current ? 'text-fg' : 'text-subtle')}>{s.label}</span>
            {i < STEPS.length - 1 && <span className={cx('h-px flex-1', done ? 'bg-up/40' : 'bg-line-strong')} />}
          </li>
        );
      })}
    </ol>
  );
}

function TxBody({ state, me, onSubmit, onClose }: { state: State; me: string | null; onSubmit: () => void; onClose: () => void }) {
  const { phase, tx, simulation, integrity, failure, signature, req } = state;
  const simError = simulation?.error ?? null;
  const fail: Failure | null = failure ?? (simError ? { failure: classifyFailure(simError.code), code: simError.code, message: simError.message } : null);
  const fc = fail ? FAILURE_CLASSES[fail.failure] : null;
  const mine = (simulation?.balanceDeltas ?? []).filter((d) => d.owner === me && d.delta !== '0');
  const terminal = phase === 'CONFIRMED' || phase === 'FAILED' || phase === 'EXPIRED' || phase === 'UNKNOWN' || phase === 'SIMULATION_FAILED';

  return (
    <div>
      <Stepper phase={phase} />

      {phase === 'SIMULATING' && <div className="flex items-center gap-2 py-8 text-sm text-muted justify-center"><Spinner /> Building and simulating…</div>}

      {integrity && (
        <Callout tone="danger" title="Integrity check failed — signing is blocked" className="mb-3">
          {integrity} This can indicate a substituted transaction. Nothing was signed.
        </Callout>
      )}

      {tx && phase !== 'SIMULATING' && (
        <>
          {req.review && <div className="mb-3">{req.review}</div>}

          <div className="eyebrow mb-1.5 flex items-center gap-1.5"><Lock className="size-3" aria-hidden /> You are signing {tx.instructions.length} instruction{tx.instructions.length > 1 ? 's' : ''} · atomic</div>
          <ul className="mb-3 space-y-1.5">
            {tx.instructions.map((ix, i) => {
              const d = describeInstruction(ix);
              return (
                <li key={i} className="panel-raised px-3 py-2">
                  <details>
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="num text-[10px] text-subtle">{i + 1}</span>
                        <span className="truncate text-[13px] font-medium">{d.title}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {d.irreversible && <Badge tone="warn">Irreversible</Badge>}
                        <span className="num text-[10px] text-subtle">{d.program}</span>
                      </span>
                    </summary>
                    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-line pt-2 text-[11px]">
                      {d.details.map((x) => (
                        <div key={x.label} className="contents">
                          <dt className="text-subtle">{x.label}</dt>
                          <dd className="num break-all text-silver">{x.value}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                </li>
              );
            })}
          </ul>

          {simulation && (
            <div className="mb-3 rounded-md border border-line bg-surface-2 px-3 py-2.5">
              <div className="eyebrow mb-1.5 flex items-center gap-1.5">
                <ShieldCheck className="size-3" aria-hidden /> Simulated effect on your wallet <span className="num normal-case tracking-normal">· slot {simulation.slot.toLocaleString()}</span>
              </div>
              {simulation.ok ? (
                mine.length ? (
                  <ul className="space-y-1">
                    {mine.map((d, i) => {
                      const neg = d.delta.startsWith('-');
                      return (
                        <li key={i} className="flex items-center justify-between text-[13px]">
                          <span className="text-muted">{d.symbol}{d.mint === NATIVE_MINT && <span className="text-subtle"> (incl. network fee)</span>}</span>
                          <span className={cx('num', neg ? 'text-down' : 'text-up')}>{neg ? '−' : '+'}{amount(d.delta.replace('-', ''), d.decimals, { compact: false, maxFrac: 6 })}</span>
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="text-xs text-muted">No balance change for your wallet.</p>
              ) : (
                <p className="text-xs text-down">This transaction would fail, so it will not be sent for signature.</p>
              )}
              <div className="mt-2 flex items-center justify-between border-t border-line pt-2 text-[11px] text-subtle">
                <span>Network fee</span><span className="num">{sol(simulation.feeLamports, { maxFrac: 6 })} SOL</span>
              </div>
            </div>
          )}
        </>
      )}

      {fail && fc && phase !== 'CONFIRMED' && (
        <Callout tone={phase === 'UNKNOWN' ? 'warn' : 'danger'} title={fc.title} className="mb-3">
          {fc.hint}
          <div className="num mt-1 text-[10px] text-subtle">{fail.code} · {fail.message}</div>
        </Callout>
      )}

      {(phase === 'SUBMITTED' || phase === 'CONFIRMING') && (
        <div className="mb-3 flex items-center gap-2 rounded-md border border-iris/30 bg-iris-wash px-3 py-2.5 text-xs text-iris-strong" aria-live="polite">
          <Spinner className="text-iris-strong" />
          {phase === 'SUBMITTED' ? 'Submitting to the cluster…' : 'Submitted. Waiting for on-chain confirmation — not complete yet.'}
        </div>
      )}

      {phase === 'CONFIRMED' && (
        <div className="mb-3 flex items-center gap-2 rounded-md border border-up/30 bg-up-wash px-3 py-2.5 text-xs text-up" aria-live="polite">
          <Check className="size-4" aria-hidden /> Confirmed on-chain. Results below are read from the cluster.
        </div>
      )}
      {phase === 'UNKNOWN' && (
        <div className="mb-3 flex items-start gap-2 text-xs text-warn"><CircleHelp className="mt-0.5 size-4 shrink-0" aria-hidden /> Outcome unknown. It may still land. Check the signature before trying again.</div>
      )}

      {signature && (
        <div className="mb-3 flex items-center justify-between text-[11px] text-subtle"><span>Signature</span><CopyKey value={signature} chars={8} /></div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        {phase === 'AWAITING_SIGNATURE' && (
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="primary" onClick={onSubmit}>{req.confirmLabel ?? 'Sign & submit'} <ArrowRight className="size-3.5" aria-hidden /></Button>
          </>
        )}
        {terminal && (
          <Button variant={phase === 'CONFIRMED' ? 'primary' : 'secondary'} onClick={onClose}>
            {phase === 'CONFIRMED' ? 'Done' : fc?.retry === 'requote' ? 'Close & re-quote' : 'Close'}
          </Button>
        )}
        {phase === 'SIMULATION_FAILED' && !fail && !integrity && <span className="flex items-center gap-1.5 text-xs text-down"><AlertOctagon className="size-3.5" /> Simulation failed</span>}
      </div>
    </div>
  );
}
