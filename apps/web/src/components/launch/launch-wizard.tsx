/**
 * Launch Studio (spec 07 §7): 10-step wizard with a persistent step rail and live preview.
 * Validation is driven by the debounced server launch quote; the draft autosaves; signing goes
 * exclusively through useTxFlow, and the coin is shown as published only after launchVerify
 * confirms it from chain data.
 */
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertCircle, ArrowLeft, ArrowRight, Check, CloudOff, Lock, Save } from 'lucide-react';
import { zHumanKey, zLaunchInput, type LaunchDraft, type LaunchInput, type LaunchQuote, type LaunchVerification } from '@kintra/shared';
import { api, ApiError, useApi } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { useWallet } from '@/lib/wallet';
import { useTxFlow, type TxOutcome } from '@/components/tx/tx-flow';
import { Button, Callout, cx, PageHeader } from '@/components/ui';
import { LaunchSummary, PreviewCard } from './launch-preview';
import {
  buildInput, defaultForm, formFromDraft, inputIdForField, previewInput, stepForField, STEPS, type FieldIssue, type LaunchForm, type StepNo,
} from './model';
import { randomSeed } from './model';
import { marketBlock, StepAllocation, StepCurve, StepFees, StepHuman, StepIdentity, StepPreview, StepSupply, type Errors } from './steps-config';
import { Published, StepPublish, StepSign, StepSimulate, type LaunchTx } from './steps-tx';

const saltKey = (draftId: string) => `kintra.launch.salt.${draftId}`;

/** Drop fields the partial draft schema would reject (e.g. an empty symbol) so autosave never fails on half-typed input. */
function sanitizeDraft(partial: Partial<LaunchInput>): Partial<LaunchInput> {
  const out: Record<string, unknown> = {};
  const shape = zLaunchInput.shape as Record<string, { safeParse: (v: unknown) => { success: boolean } }>;
  for (const [k, v] of Object.entries(partial)) {
    if (v === undefined) continue;
    if (shape[k]?.safeParse(v).success) out[k] = v;
  }
  return out as Partial<LaunchInput>;
}

interface QuoteState { q: LaunchQuote; key: string; placeholders: Set<string> }

export function LaunchWizard() {
  const router = useRouter();
  const params = useSearchParams();
  const draftParam = params.get('draft');
  const humanParam = params.get('human');
  const w = useWallet();
  const txflow = useTxFlow();

  const [form, setForm] = useState<LaunchForm>(() => defaultForm(humanParam && zHumanKey.safeParse(humanParam).success ? humanParam : ''));
  // randomise the glyph seed on the client only (avoids a hydration mismatch); a resumed draft overwrites it
  useEffect(() => { setForm((f) => (f.imageSeed === 'kintra-launch' ? { ...f, imageSeed: randomSeed() } : f)); }, []);
  const [step, setStep] = useState<StepNo>(1);
  const [furthest, setFurthest] = useState<StepNo>(1);
  const [attempted, setAttempted] = useState<Set<number>>(() => new Set());

  // draft
  const draftIdRef = useRef<string | null>(null);
  const lastSavedKey = useRef<string | null>(null);
  const [draftState, setDraftState] = useState<{ status: 'idle' | 'saving' | 'saved' | 'error'; at?: string; error?: string }>({ status: 'idle' });
  const [hydrating, setHydrating] = useState(false);
  const [resumeError, setResumeError] = useState<unknown>(null);
  const [launchedDraft, setLaunchedDraft] = useState<LaunchDraft | null>(null);

  // quote
  const saltRef = useRef<string | undefined>(undefined);
  const [quote, setQuote] = useState<QuoteState | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<unknown>(null);

  // transaction
  const [prepared, setPrepared] = useState<{ key: string; tx: LaunchTx } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [prepareError, setPrepareError] = useState<unknown>(null);
  const [signing, setSigning] = useState(false);
  const [outcome, setOutcome] = useState<TxOutcome | null>(null);
  const [verification, setVerification] = useState<LaunchVerification | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<unknown>(null);
  const [expired, setExpired] = useState(false);

  const set = useCallback((patch: Partial<LaunchForm>) => setForm((f) => ({ ...f, ...patch })), []);

  const built = useMemo(() => buildInput(form), [form]);
  const preview = useMemo(() => previewInput(built.partial), [built.partial]);
  const previewKey = preview ? JSON.stringify(preview.input) : null;
  const inputKey = built.input ? JSON.stringify(built.input) : null;

  const humanQ = useApi('getHuman', { params: { slug: form.humanSlug } }, { enabled: !!form.humanSlug });
  const human = form.humanSlug && humanQ.data?.slug === form.humanSlug ? humanQ.data : null;
  const studioQ = useApi('getStudio', {}, { enabled: !!w.session });

  const published = verification?.state === 'CONFIRMED' && verification.coin ? verification.coin : null;
  /** once a signature exists and the outcome is not a definite failure, the configuration is frozen */
  const locked = !!launchedDraft || !!published || outcome?.status === 'CONFIRMED' || (outcome?.status === 'UNKNOWN' && !expired);

  // ----- resume draft -----
  useEffect(() => {
    if (!draftParam || draftParam === draftIdRef.current || !w.ready || !w.publicKey) return;
    let cancelled = false;
    (async () => {
      setHydrating(true);
      setResumeError(null);
      try {
        await w.ensureSession();
        const d = await api('getLaunchDraft', { params: { id: draftParam } });
        if (cancelled) return;
        draftIdRef.current = d.id;
        const f = formFromDraft(d.input);
        setForm(f);
        lastSavedKey.current = JSON.stringify(sanitizeDraft(buildInput(f).partial));
        try { saltRef.current = sessionStorage.getItem(saltKey(d.id)) ?? undefined; } catch { /* storage unavailable */ }
        setDraftState({ status: 'saved', at: d.updatedAt });
        if (d.status === 'LAUNCHED') setLaunchedDraft(d);
      } catch (e) {
        if (!cancelled) setResumeError(e);
      } finally {
        if (!cancelled) setHydrating(false);
      }
    })();
    return () => { cancelled = true; };
    // ensureSession identity changes with the session; resuming is keyed on the draft id and wallet only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftParam, w.ready, w.publicKey]);

  // ----- autosave -----
  const draftPayload = useMemo(() => sanitizeDraft(built.partial), [built.partial]);
  const draftKey = JSON.stringify(draftPayload);

  const saveDraft = useCallback(async (): Promise<string> => {
    setDraftState((s) => ({ ...s, status: 'saving' }));
    try {
      await w.ensureSession();
      const d = await api('createLaunchDraft', { body: { id: draftIdRef.current ?? undefined, input: draftPayload } });
      const isNew = draftIdRef.current !== d.id;
      draftIdRef.current = d.id;
      lastSavedKey.current = draftKey;
      if (saltRef.current) { try { sessionStorage.setItem(saltKey(d.id), saltRef.current); } catch { /* ignore */ } }
      setDraftState({ status: 'saved', at: d.updatedAt });
      if (isNew) router.replace(`/launch?draft=${encodeURIComponent(d.id)}`, { scroll: false });
      return d.id;
    } catch (e) {
      setDraftState({ status: 'error', error: e instanceof Error ? e.message : 'Could not save draft' });
      throw e;
    }
  }, [w, draftPayload, draftKey, router]);

  useEffect(() => {
    if (!w.publicKey || !form.humanSlug || hydrating || locked || draftKey === lastSavedKey.current) return;
    const t = setTimeout(() => { void saveDraft().catch(() => {}); }, 1200);
    return () => clearTimeout(t);
  }, [draftKey, w.publicKey, form.humanSlug, hydrating, locked, saveDraft]);

  // ----- quote (debounced; salt passed back so the predicted mint stays stable) -----
  useEffect(() => {
    if (!preview || !previewKey || !w.publicKey || hydrating || locked) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setQuoting(true);
      try {
        const q = await api('launchQuote', { body: { wallet: w.publicKey!, input: preview.input, salt: saltRef.current }, signal: ctrl.signal });
        saltRef.current = q.salt;
        if (draftIdRef.current) { try { sessionStorage.setItem(saltKey(draftIdRef.current), q.salt); } catch { /* ignore */ } }
        setQuote({ q, key: previewKey, placeholders: preview.placeholders });
        setQuoteError(null);
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
        setQuoteError(e);
      } finally {
        if (!ctrl.signal.aborted) setQuoting(false);
      }
    }, 450);
    return () => { clearTimeout(t); ctrl.abort(); setQuoting(false); };
  }, [previewKey, preview, w.publicKey, hydrating, locked]);

  const freshQuote = quote && quote.key === previewKey ? quote : null;
  const liveQuote = freshQuote?.q ?? quote?.q ?? null; // stale quotes still drive the preview card, never validation

  // ----- issues -----
  /** eligibility problems known from the loaded human itself; shown immediately, like server issues */
  const contextIssues: FieldIssue[] = useMemo(() => {
    if (!human) return [];
    const out: FieldIssue[] = [];
    const block = marketBlock(human);
    if (block) out.push({ field: 'humanSlug', message: block });
    if (form.relationship === 'AUTHORIZED' && human.identityStatus === 'DISPUTED') out.push({ field: 'relationship', message: 'Identity is disputed: authorized launches are blocked.' });
    return out;
  }, [human, form.relationship]);

  const issues: FieldIssue[] = useMemo(() => {
    const server = freshQuote ? freshQuote.q.issues.filter((i) => !freshQuote.placeholders.has(i.field.split('.')[0]!)) : [];
    const seen = new Set<string>();
    return [...contextIssues, ...built.issues, ...server.map((i) => ({ field: i.field, message: i.message }))].filter((i) => {
      const k = `${i.field}|${i.message}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [contextIssues, built.issues, freshQuote]);
  const serverFields = useMemo(() => new Set([...(freshQuote?.q.issues.map((i) => i.field) ?? []), ...contextIssues.map((i) => i.field)]), [freshQuote, contextIssues]);

  const issuesByStep = useMemo(() => {
    const m = new Map<StepNo, FieldIssue[]>();
    for (const i of issues) {
      const s = stepForField(i.field);
      m.set(s, [...(m.get(s) ?? []), i]);
    }
    return m;
  }, [issues]);

  const visibleErrors = (s: StepNo): Errors => {
    const out: Errors = {};
    for (const i of issuesByStep.get(s) ?? []) {
      if (!attempted.has(s) && !serverFields.has(i.field)) continue;
      out[i.field] ??= i.message;
    }
    return out;
  };

  const firstBlocked = ([1, 2, 3, 4, 5, 6, 7] as StepNo[]).find((s) => (issuesByStep.get(s)?.length ?? 0) > 0) ?? null;
  const quoteReady = !!freshQuote && !quoting;
  const readyToBuild = !!built.input && !!freshQuote && freshQuote.q.valid && issues.length === 0 && !!w.publicKey;
  const preparedFresh = prepared && prepared.key === `${inputKey}|${saltRef.current}` ? prepared.tx : null;

  // ----- navigation -----
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    headingRef.current?.focus();
  }, [step]);

  const canVisit = (n: StepNo) => {
    if (n <= step) return true;
    if (firstBlocked !== null && n > firstBlocked) return false;
    if (n >= 8 && !readyToBuild) return false;
    if (n >= 9 && !preparedFresh) return false;
    if (n === 10 && !outcome) return false;
    return n <= furthest;
  };

  const go = (n: StepNo) => {
    setStep(n);
    setFurthest((f) => (n > f ? n : f));
  };

  const [nextHint, setNextHint] = useState<string | null>(null);
  const next = () => {
    setNextHint(null);
    setAttempted((a) => new Set(a).add(step));
    const own = issuesByStep.get(step) ?? [];
    if (own.length) {
      const id = inputIdForField(own[0]!.field);
      requestAnimationFrame(() => document.getElementById(id)?.focus());
      return;
    }
    if (step <= 7 && w.publicKey && !quoteReady) { setNextHint('Validating your configuration with the launch quote…'); return; }
    if (step === 7 && !readyToBuild) {
      setNextHint(!w.publicKey ? 'Connect a wallet to validate and launch.' : 'The launch quote is not valid yet. Review the issues above.');
      return;
    }
    if (step === 8 && !preparedFresh?.unsigned.simulation.ok) { setNextHint('Build a transaction with a passing simulation first.'); return; }
    if (step === 9 && !outcome) { setNextHint('Sign the launch transaction to continue.'); return; }
    if (step < 10) go((step + 1) as StepNo);
  };

  // ----- steps 8–10 -----
  const prepare = async () => {
    if (!built.input || !w.publicKey) return;
    setPreparing(true);
    setPrepareError(null);
    try {
      const draftId = draftIdRef.current && draftKey === lastSavedKey.current ? draftIdRef.current : await saveDraft();
      const salt = saltRef.current;
      if (!salt) throw new ApiError('VALIDATION_FAILED', 'Missing launch salt — wait for the launch quote to finish.', 400);
      const tx = await api('launchTransaction', { body: { wallet: w.publicKey, draftId, input: built.input, salt } });
      setPrepared({ key: `${inputKey}|${salt}`, tx });
      setOutcome(null);
      setVerification(null);
      setExpired(false);
    } catch (e) {
      setPrepareError(e);
    } finally {
      setPreparing(false);
    }
  };

  const sign = async () => {
    if (!preparedFresh || !freshQuote) return;
    setSigning(true);
    setVerification(null);
    setCheckError(null);
    try {
      const res = await txflow.run({
        title: `Launch ${form.symbol}`,
        description: 'Creates the mint and its bonding-curve pool in one atomic transaction.',
        unsigned: preparedFresh.unsigned,
        confirmLabel: 'Sign & launch',
        review: <LaunchSummary form={form} human={human} quote={freshQuote.q} compact />,
        onConfirmed: async (sig) => {
          const v = await api('launchVerify', { body: { signature: sig } });
          setVerification(v);
          return v;
        },
      });
      if (res.status === 'CANCELLED') return;
      setOutcome(res);
      if (res.status === 'CONFIRMED' || res.status === 'UNKNOWN') go(10);
    } finally {
      setSigning(false);
    }
  };

  const check = async () => {
    const sig = outcome && 'signature' in outcome ? outcome.signature : null;
    if (!sig) return;
    setChecking(true);
    setCheckError(null);
    try {
      const v = await api('launchVerify', { body: { signature: sig } });
      setVerification(v);
      if (v.state === 'NOT_FOUND' && preparedFresh) {
        const st = await api('rpcStatus');
        if (st.slot > preparedFresh.unsigned.lastValidSlot) setExpired(true);
      }
    } catch (e) {
      setCheckError(e);
    } finally {
      setChecking(false);
    }
  };

  const rebuild = () => {
    setPrepared(null);
    setOutcome(null);
    setVerification(null);
    setExpired(false);
    go(8);
  };

  const another = () => {
    draftIdRef.current = null;
    lastSavedKey.current = null;
    saltRef.current = undefined;
    setForm(defaultForm());
    setQuote(null);
    setPrepared(null);
    setOutcome(null);
    setVerification(null);
    setLaunchedDraft(null);
    setAttempted(new Set());
    setDraftState({ status: 'idle' });
    setStep(1);
    setFurthest(1);
    router.replace('/launch', { scroll: false });
  };

  // ----- render -----
  if (published) {
    return (
      <div>
        <PageHeader eyebrow="Launch Studio" title="Launched" />
        <Published coin={published} onAnother={another} />
      </div>
    );
  }

  const meta = STEPS[step - 1]!;
  const errs = visibleErrors(step);
  const stepIssueList = (issuesByStep.get(step) ?? []).filter((i) => attempted.has(step) || serverFields.has(i.field));

  return (
    <div>
      <PageHeader
        eyebrow="Launch Studio"
        title="Launch a community coin"
        action={<DraftStatus state={draftState} connected={!!w.publicKey} onConnect={w.openConnect} />}
      >
        Every coin is quoted in a human&apos;s token and carries a public relationship label. Costs and irreversible settings are shown before you sign.
      </PageHeader>

      {resumeError != null && <Callout tone="danger" title="Could not resume draft" className="mb-4">{(resumeError as Error).message}</Callout>}
      {launchedDraft && (
        <Callout tone="info" title="This draft has already been launched" className="mb-4">
          {launchedDraft.mint ? <a className="text-iris-strong hover:underline" href={`/coins/${launchedDraft.mint}`}>Open the coin page</a> : 'Its coin is being indexed.'}{' '}
          <button type="button" className="ml-2 text-iris-strong hover:underline" onClick={another}>Start a new launch</button>
        </Callout>
      )}
      {!w.publicKey && w.ready && (
        <Callout tone="iris" className="mb-4" title="Connect a wallet to validate, save and launch">
          You can explore the steps without one. <button type="button" onClick={w.openConnect} className="text-iris-strong underline">Connect wallet</button>
        </Callout>
      )}

      <div className="grid gap-5 lg:grid-cols-[210px_minmax(0,1fr)_320px]">
        {/* step rail */}
        <nav aria-label="Launch steps" className="lg:sticky lg:top-20 lg:self-start">
          <ol className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible">
            {STEPS.map((s) => {
              const has = (issuesByStep.get(s.n)?.length ?? 0) > 0 && (attempted.has(s.n) || s.n < step);
              const done = s.n < step && !has && s.n <= furthest;
              const current = s.n === step;
              const ok = canVisit(s.n);
              return (
                <li key={s.n} className="shrink-0">
                  <button
                    type="button"
                    onClick={() => ok && go(s.n)}
                    disabled={!ok}
                    aria-current={current ? 'step' : undefined}
                    className={cx('flex w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-[12.5px] transition-colors',
                      current ? 'bg-surface-3 text-fg' : ok ? 'text-silver hover:bg-surface-2' : 'text-subtle')}
                  >
                    <span className={cx('num flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px]',
                      has ? 'border-down/60 bg-down-wash text-down' : done ? 'border-up/50 bg-up-wash text-up' : current ? 'border-iris bg-iris-wash text-iris-strong' : 'border-line-strong')}>
                      {has ? <AlertCircle className="size-3" aria-hidden /> : done ? <Check className="size-3" aria-hidden /> : s.n}
                    </span>
                    <span className="whitespace-nowrap">{s.title}</span>
                    {s.n === 6 && <Lock className="ml-auto size-3 text-subtle" aria-label="Disabled" />}
                    {has && <span className="sr-only">(has issues)</span>}
                    {done && <span className="sr-only">(complete)</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        {/* step body */}
        <section aria-labelledby="launch-step-title" className="panel min-w-0 p-4 sm:p-6">
          <div className="eyebrow mb-1">Step {step} of {STEPS.length}</div>
          <h2 id="launch-step-title" ref={headingRef} tabIndex={-1} className="display mb-5 text-3xl outline-none">{meta.title}</h2>

          {hydrating && <p className="mb-4 text-xs text-muted">Restoring your draft…</p>}
          {locked && step <= 7 && <p className="mb-4 flex items-center gap-1.5 text-[11px] text-warn"><Lock className="size-3" aria-hidden /> Settings are locked while a signed launch is pending or complete.</p>}

          {stepIssueList.length > 0 && (
            <div className="mb-5 rounded-md border border-down/30 bg-down-wash p-3">
              <p className="text-[12.5px] font-semibold text-down">{stepIssueList.length === 1 ? '1 issue' : `${stepIssueList.length} issues`} on this step</p>
              <ul className="mt-1 space-y-0.5">
                {stepIssueList.map((i) => (
                  <li key={`${i.field}${i.message}`}>
                    <button type="button" className="text-left text-[12px] text-silver underline decoration-down/50 underline-offset-2 hover:text-fg"
                      onClick={() => document.getElementById(inputIdForField(i.field))?.focus()}>
                      {i.message}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <fieldset disabled={locked && step <= 7} className="min-w-0">
            {step === 1 && <StepHuman form={form} set={set} errors={errs} quote={liveQuote} human={human} studio={studioQ.data} signedIn={!!w.session} onSignIn={() => void w.ensureSession()} wallet={w.publicKey} />}
            {step === 2 && <StepIdentity form={form} set={set} errors={errs} quote={liveQuote} />}
            {step === 3 && <StepSupply />}
            {step === 4 && <StepCurve form={form} set={set} errors={errs} quote={liveQuote} humanSymbol={human?.symbol ?? 'human token'} />}
            {step === 5 && <StepFees form={form} set={set} errors={errs} quote={liveQuote} />}
            {step === 6 && <StepAllocation />}
            {step === 7 && (
              <StepPreview form={form} set={set} errors={errs} quote={freshQuote?.q ?? null} human={human}
                lamportsBalance={w.balances?.lamports ?? null}
                otherIssues={issues.filter((i) => stepForField(i.field) !== 7).map((i) => `Step ${stepForField(i.field)}: ${i.message}`)} />
            )}
          </fieldset>
          {step === 8 && <StepSimulate quote={freshQuote?.q ?? null} prepared={preparedFresh} preparing={preparing} error={prepareError} onPrepare={() => void prepare()} wallet={w.publicKey} canPrepare={readyToBuild && !locked} />}
          {step === 9 && <StepSign quote={freshQuote?.q ?? liveQuote} prepared={preparedFresh} outcome={outcome} onSign={() => void sign()} onRebuild={rebuild} signing={signing} />}
          {step === 10 && <StepPublish outcome={outcome} verification={verification} checking={checking} checkError={checkError} onCheck={() => void check()} canRebuild={expired} onRebuild={rebuild} />}

          {humanQ.isError && step === 1 && <Callout tone="danger" className="mt-4">Could not load this human: {humanQ.error.message}</Callout>}
          {quoteError != null && step <= 7 && <Callout tone="warn" className="mt-4" title="Launch quote unavailable">{(quoteError as Error).message} Validation will resume automatically.</Callout>}

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <Button variant="ghost" onClick={() => step > 1 && go((step - 1) as StepNo)} disabled={step === 1 || signing}>
              <ArrowLeft className="size-3.5" aria-hidden /> Back
            </Button>
            <div className="flex items-center gap-3">
              {quoting && step <= 7 && <span className="text-[11px] text-muted" aria-live="polite">Validating…</span>}
              {nextHint && <span role="alert" className="text-[11px] text-warn">{nextHint}</span>}
              {step < 10 && step !== 9 && (
                <Button variant="primary" onClick={next} disabled={step === 8 && !preparedFresh?.unsigned.simulation.ok}>
                  {step === 7 ? 'Continue to simulation' : step === 8 ? 'Continue to signing' : 'Next'} <ArrowRight className="size-3.5" aria-hidden />
                </Button>
              )}
            </div>
          </div>
        </section>

        {/* live preview */}
        <aside className="lg:sticky lg:top-20 lg:self-start">
          <PreviewCard form={form} human={human} quote={liveQuote} />
          {freshQuote && !freshQuote.q.valid && issues.length > 0 && (
            <p className="mt-2 text-[11px] text-subtle">{issues.length} unresolved issue{issues.length > 1 ? 's' : ''} — see the highlighted steps.</p>
          )}
        </aside>
      </div>
    </div>
  );
}

function DraftStatus({ state, connected, onConnect }: { state: { status: string; at?: string; error?: string }; connected: boolean; onConnect: () => void }) {
  if (!connected) return <button type="button" onClick={onConnect} className="flex items-center gap-1.5 text-[11px] text-muted hover:text-fg"><CloudOff className="size-3.5" aria-hidden /> Draft not saved — connect wallet</button>;
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-muted" aria-live="polite">
      <Save className="size-3.5" aria-hidden />
      {state.status === 'saving' ? 'Saving draft…'
        : state.status === 'saved' && state.at ? `Draft saved · ${timeAgo(state.at)}`
        : state.status === 'error' ? <span className="text-warn">Draft not saved: {state.error}</span>
        : 'Draft autosaves once a human is selected'}
    </span>
  );
}
