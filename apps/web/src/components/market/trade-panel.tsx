/**
 * Buy / sell panel for a human token (1-leg SOL route) or a community coin
 * (2-leg SOL → human token → coin route, quoted and executed atomically by the API).
 *
 *   <TradePanel mint={mint} symbol="LUMEN" kind="COMMUNITY" humanSymbol="MIRA" />
 *
 * Invariants:
 *  - amounts are parsed with `parseUnits` (excess precision is rejected, never rounded) and
 *    stay bigint; quick-fill percentages are computed in bigint from the chain balance;
 *  - a quote is only submittable while fresh: it auto-refreshes on expiry and after pool moves;
 *  - signing goes exclusively through useTxFlow().run (integrity check, simulation, read-back);
 *  - the receipt shows what the chain says was received, next to the quoted minimum.
 */
'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, CheckCircle2, CircleHelp, Clock, PauseCircle, RefreshCw, Settings2, ShieldAlert, Wallet, XCircle } from 'lucide-react';
import {
  channels, classifyFailure, DEFAULT_SLIPPAGE_BPS, FAILURE_CLASSES, MathError, MAX_SLIPPAGE_BPS, NATIVE_MINT, NETWORK_FEE_LAMPORTS,
  parseUnits, SOL_DECIMALS, TOKEN_DECIMALS, formatUnits,
  type FailureClass, type Quote, type TradeVerification, type UnsignedTx,
} from '@kintra/shared';
import { api, ApiError, useApi } from '@/lib/api';
import { amount, bps, shortKey } from '@/lib/format';
import { useChannel } from '@/lib/realtime';
import { useWallet } from '@/lib/wallet';
import { useTxFlow } from '@/components/tx/tx-flow';
import { Button, Callout, CopyKey, cx, Spinner } from '@/components/ui';
import { QuoteBreakdown, ImpactTag, QuoteWarnings } from './quote-breakdown';
import { absRaw, useDebounced, useNow } from './hooks';

type Side = 'buy' | 'sell';

export interface TradePanelProps {
  mint: string;
  symbol: string;
  kind: 'HUMAN' | 'COMMUNITY';
  humanSymbol?: string | null;
  /**
   * optional: receive the live quote and its expiry deadline (epoch ms on the client clock),
   * e.g. to render the full breakdown elsewhere. Called only when the quote changes.
   */
  onQuote?: (quote: Quote | null, expiresAtMs: number | null) => void;
  /** 'inline' (default) shows the full breakdown inside the panel; 'external' shows a compact summary */
  breakdown?: 'inline' | 'external';
  className?: string;
}

/** Dispatch to switch a mounted TradePanel's side and focus its amount input (sticky mobile bar). */
export const TRADE_SIDE_EVENT = 'kintra:trade-side';
export function requestTradeSide(mint: string, side: Side) {
  window.dispatchEvent(new CustomEvent(TRADE_SIDE_EVENT, { detail: { mint, side } }));
}

const BUY_CHIPS = ['0.1', '0.5', '1', '5'] as const;
const SELL_PCTS = [25n, 50n, 100n] as const;
const SLIPPAGE_PRESETS = [50, 100, 200] as const;

const QUOTE_ERROR_COPY: Partial<Record<string, string>> = {
  INSUFFICIENT_LIQUIDITY: 'Not enough liquidity in the route for this amount. Try a smaller size.',
  AMOUNT_TOO_SMALL: 'Amount is too small — the output would round to zero after fees.',
  ROUTE_UNAVAILABLE: 'No route is available for this market right now.',
  MARKET_PAUSED: 'Trading on this market (or the human market it routes through) is paused.',
  TRADING_DISABLED: 'Trading is disabled on this cluster.',
  SLIPPAGE_OUT_OF_RANGE: `Slippage must be between 0% and ${bps(MAX_SLIPPAGE_BPS, 0)}.`,
  VALIDATION_FAILED: 'The quote request was rejected as invalid.',
  NETWORK: 'Could not reach the API to fetch a quote.',
};

type Result =
  | { kind: 'confirmed'; signature: string; quote: Quote; verification: TradeVerification | null }
  | { kind: 'failed'; failure: FailureClass; code: string; message: string; signature: string | null }
  | { kind: 'unknown'; signature: string; quote: Quote }
  | { kind: 'cancelled' };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Parse a percent string ("0.75") into bps, bigint-exact. */
function parsePercentToBps(s: string): number | 'invalid' {
  try {
    const v = parseUnits(s, 2);
    if (v > BigInt(MAX_SLIPPAGE_BPS)) return 'invalid';
    return Number(v);
  } catch { return 'invalid'; }
}

export function TradePanel({ mint, symbol, kind, humanSymbol, onQuote, breakdown = 'inline', className }: TradePanelProps) {
  const uid = useId();
  const w = useWallet();
  const txFlow = useTxFlow();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);

  const [side, setSide] = useState<Side>('buy');
  const [amountStr, setAmountStr] = useState('');
  const [slippageBps, setSlippageBps] = useState<number>(DEFAULT_SLIPPAGE_BPS);
  const [customSlip, setCustomSlip] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [poolMoved, setPoolMoved] = useState(false);

  const status = useApi('rpcStatus', {}, { refetchInterval: 20_000, staleTime: 10_000 });
  const market = useApi('getMarket', { params: { mint } }, { refetchInterval: 15_000 });

  const inputMint = side === 'buy' ? NATIVE_MINT : mint;
  const outputMint = side === 'buy' ? mint : NATIVE_MINT;
  const inputDecimals = side === 'buy' ? SOL_DECIMALS : TOKEN_DECIMALS;
  const inputSymbol = side === 'buy' ? 'SOL' : symbol;
  const outputSymbol = side === 'buy' ? symbol : 'SOL';

  // ---- balances (from chain via rpcAccounts) ----
  const solBalance = w.balances ? BigInt(w.balances.lamports) : null;
  const tokenBalance = w.balances ? BigInt(w.balances.tokens.find((t) => t.mint === mint)?.amount ?? '0') : null;
  const inputBalance = side === 'buy' ? solBalance : tokenBalance;

  // ---- amount parsing ----
  const parsed = useMemo((): { raw: bigint | null; error: string | null } => {
    const s = amountStr.trim();
    if (!s) return { raw: null, error: null };
    try {
      const raw = parseUnits(s, inputDecimals);
      if (raw === 0n) return { raw: null, error: 'Enter an amount greater than zero.' };
      return { raw, error: null };
    } catch (e) {
      const msg = e instanceof MathError ? e.message : 'Not a valid number.';
      return { raw: null, error: msg.startsWith('too many') ? `${inputSymbol} supports at most ${inputDecimals} decimal places.` : 'Use digits and an optional decimal point, e.g. 1.25' };
    }
  }, [amountStr, inputDecimals, inputSymbol]);

  const tradingEnabled = status.data?.tradingEnabled ?? true;
  const paused = market.data?.status === 'PAUSED';
  const canQuote = tradingEnabled && !paused && parsed.raw !== null;

  const req = useMemo(() => (parsed.raw !== null ? { side, raw: parsed.raw.toString(), slippageBps } : null), [side, parsed.raw, slippageBps]);
  const debounced = useDebounced(req, 300);
  const settled = !!req && !!debounced && req.side === debounced.side && req.raw === debounced.raw && req.slippageBps === debounced.slippageBps;

  const quoteKey = ['tradeQuote', mint, debounced?.side ?? null, debounced?.raw ?? null, debounced?.slippageBps ?? null] as const;
  const quoteQ = useQuery<Quote, ApiError>({
    queryKey: quoteKey,
    queryFn: ({ signal }) => api('tradeQuote', {
      body: {
        inputMint: debounced!.side === 'buy' ? NATIVE_MINT : mint,
        outputMint: debounced!.side === 'buy' ? mint : NATIVE_MINT,
        amount: debounced!.raw,
        side: debounced!.side,
        slippageBps: debounced!.slippageBps,
      },
      signal,
    }),
    enabled: canQuote && !!debounced && settled,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  // an errored refresh must not leave the previous (now unverifiable) quote on screen
  const quote = settled && canQuote && !quoteQ.isError ? quoteQ.data ?? null : null;

  // ---- expiry countdown, on the client clock (TTL from the server, start = receipt time) ----
  const now = useNow(500);
  const expiresInMs = useMemo(() => {
    if (!quote) return null;
    const ttl = Date.parse(quote.expiresAt) - Date.parse(quote.quotedAt);
    return quoteQ.dataUpdatedAt + ttl - now;
  }, [quote, quoteQ.dataUpdatedAt, now]);
  const ttlMs = quote ? Date.parse(quote.expiresAt) - Date.parse(quote.quotedAt) : 1;
  const expired = expiresInMs !== null && expiresInMs <= 0;
  const stale = !quote || expired || quoteQ.isFetching || poolMoved || !settled;

  // auto-refresh an expired quote (not while a submission is in flight)
  useEffect(() => {
    if (expired && !quoteQ.isFetching && !quoteQ.isError && !submitting && canQuote) void quoteQ.refetch();
  }, [expired, quoteQ, submitting, canQuote]);

  // pool moved (a trade on ANY pool of our route landed after the quote slot) → re-quote, at most every 3s
  const lastMoveRefetch = useRef(0);
  const moveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useChannel([channels.trades, channels.coin(mint)], (e) => {
    const q = quoteQ.data;
    if (!q || submitting) return;
    const pools = new Set(q.routeLegs.map((l) => l.pool));
    if (e.type === 'trade') { if (!e.payload.legs.some((l) => pools.has(l.pool))) return; }
    else if (e.type === 'market') { if (!pools.has(e.payload.poolAddress)) return; }
    else return;
    if (e.slot !== null && e.slot <= q.quoteSlot) return;
    setPoolMoved(true);
    if (moveTimer.current) return; // a trailing refresh is already scheduled
    const wait = Math.max(0, 3000 - (Date.now() - lastMoveRefetch.current));
    moveTimer.current = setTimeout(() => {
      moveTimer.current = null;
      lastMoveRefetch.current = Date.now();
      void quoteQ.refetch();
    }, wait);
  });
  useEffect(() => () => { if (moveTimer.current) clearTimeout(moveTimer.current); }, []);
  useEffect(() => { setPoolMoved(false); }, [quoteQ.dataUpdatedAt]);

  const deadline = quote ? quoteQ.dataUpdatedAt + ttlMs : null;
  useEffect(() => { onQuote?.(quote, deadline); }, [quote, deadline, onQuote]);
  useEffect(() => () => onQuote?.(null, null), [onQuote]);

  // external request to switch side (sticky mobile trade bar)
  useEffect(() => {
    const h = (ev: Event) => {
      const d = (ev as CustomEvent<{ mint: string; side: Side }>).detail;
      if (d?.mint !== mint) return;
      setSide(d.side);
      setAmountStr('');
      setResult(null);
      setTimeout(() => inputRef.current?.focus(), 50);
    };
    window.addEventListener(TRADE_SIDE_EVENT, h);
    return () => window.removeEventListener(TRADE_SIDE_EVENT, h);
  }, [mint]);

  // ---- balance pre-check (advisory; the simulation remains the authority) ----
  const networkFee = quote ? BigInt(quote.networkFeeEstimate) : NETWORK_FEE_LAMPORTS;
  const insufficient = useMemo(() => {
    if (parsed.raw === null || solBalance === null) return null;
    if (side === 'buy' && parsed.raw + networkFee > solBalance) return `Your SOL balance (${amount(solBalance, SOL_DECIMALS, { compact: false, maxFrac: 4 })}) does not cover this amount plus the network fee.`;
    if (side === 'sell' && tokenBalance !== null && parsed.raw > tokenBalance) return `You hold ${amount(tokenBalance, TOKEN_DECIMALS, { compact: false })} ${symbol}.`;
    if (side === 'sell' && networkFee > solBalance) return 'You need a little SOL to pay the network fee.';
    return null;
  }, [parsed.raw, solBalance, tokenBalance, side, networkFee, symbol]);

  const slipWarn = slippageBps > 500;

  const switchSide = (s: Side) => { setSide(s); setAmountStr(''); setResult(null); setSubmitError(null); };

  const fillPct = (pct: bigint) => {
    if (tokenBalance === null) return;
    const raw = (tokenBalance * pct) / 100n;
    setAmountStr(formatUnits(raw, TOKEN_DECIMALS));
    setResult(null);
  };

  // ---- submit ----
  const submit = useCallback(async () => {
    if (!quote || !w.publicKey) return;
    setSubmitting(true);
    setSubmitError(null);
    setResult(null);
    const wallet = w.publicKey;
    try {
      let q: Quote = quote;
      let unsigned: UnsignedTx;
      try {
        unsigned = await api('tradeTransaction', { body: { quoteId: q.quoteId, wallet } });
      } catch (e) {
        // re-quote automatically ONCE when the quote went stale server-side
        if (e instanceof ApiError && (e.code === 'QUOTE_EXPIRED' || e.code === 'QUOTE_NOT_FOUND')) {
          const r = await quoteQ.refetch();
          if (!r.data) throw r.error ?? e;
          q = r.data;
          unsigned = await api('tradeTransaction', { body: { quoteId: q.quoteId, wallet } });
        } else throw e;
      }

      let verification: TradeVerification | null = null;
      const outcome = await txFlow.run({
        title: `${q.side === 'buy' ? 'Buy' : 'Sell'} ${symbol}`,
        description: q.routeLegs.length > 1
          ? `Atomic ${q.routeLegs.length}-leg route via ${q.intermediateSymbol ?? humanSymbol ?? 'the human token'}. Localnet simulation — no real assets.`
          : 'Single-pool route. Localnet simulation — no real assets.',
        unsigned,
        review: <QuoteBreakdown quote={q} variant="compact" />,
        confirmLabel: q.side === 'buy' ? 'Sign & buy' : 'Sign & sell',
        onConfirmed: async (sig) => { verification = await api('tradeVerify', { body: { signature: sig } }); },
      });

      if (outcome.status === 'CONFIRMED') {
        // the verification endpoint is idempotent; retry briefly if the indexer lagged
        for (let i = 0; !verification && i < 3; i++) {
          await sleep(800);
          try {
            const v = await api('tradeVerify', { body: { signature: outcome.signature } });
            if (v.state === 'CONFIRMED') verification = v;
          } catch { /* keep trying */ }
        }
        setResult({ kind: 'confirmed', signature: outcome.signature, quote: q, verification });
        setAmountStr('');
        void qc.invalidateQueries({ queryKey: ['listTrades'] });
      } else if (outcome.status === 'FAILED') {
        setResult({ kind: 'failed', failure: outcome.failure, code: outcome.code, message: outcome.message, signature: outcome.signature });
        if (FAILURE_CLASSES[outcome.failure].retry === 'requote') void quoteQ.refetch();
      } else if (outcome.status === 'UNKNOWN') {
        setResult({ kind: 'unknown', signature: outcome.signature, quote: q });
      } else {
        setResult({ kind: 'cancelled' });
      }
    } catch (e) {
      if (e instanceof ApiError) {
        const fc = classifyFailure(e.code === 'NETWORK' ? 'CHAIN_UNAVAILABLE' : e.code);
        setResult({ kind: 'failed', failure: fc, code: e.code, message: e.message, signature: null });
      } else {
        setSubmitError((e as Error)?.message ?? 'Could not prepare the transaction.');
      }
    } finally {
      setSubmitting(false);
    }
  }, [quote, w.publicKey, quoteQ, txFlow, symbol, humanSymbol, qc]);

  // ---- render ----
  const quoteErr = quoteQ.error && settled && canQuote ? quoteQ.error : null;
  const quoteErrText = quoteErr ? QUOTE_ERROR_COPY[quoteErr.code] ?? quoteErr.message : null;

  let cta: { label: string; disabled: boolean; onClick?: () => void; variant: 'buy' | 'sell' | 'primary' | 'secondary' } ;
  if (!w.ready) cta = { label: 'Loading wallet…', disabled: true, variant: 'secondary' };
  else if (!w.publicKey) cta = { label: 'Connect wallet to trade', disabled: false, onClick: w.openConnect, variant: 'primary' };
  else if (!tradingEnabled) cta = { label: 'Trading disabled on this cluster', disabled: true, variant: 'secondary' };
  else if (paused) cta = { label: 'Market paused', disabled: true, variant: 'secondary' };
  else if (!amountStr.trim()) cta = { label: 'Enter an amount', disabled: true, variant: 'secondary' };
  else if (parsed.error) cta = { label: 'Fix the amount', disabled: true, variant: 'secondary' };
  else if (quoteErr) cta = { label: 'No valid quote', disabled: true, variant: 'secondary' };
  else if (!quote || !settled || quoteQ.isFetching) cta = { label: quote ? 'Refreshing quote…' : 'Fetching quote…', disabled: true, variant: 'secondary' };
  else if (expired || poolMoved) cta = { label: 'Quote stale — refreshing…', disabled: true, variant: 'secondary' };
  else cta = { label: `Review ${side === 'buy' ? 'buy' : 'sell'}`, disabled: submitting, onClick: () => void submit(), variant: side };

  const amountId = `${uid}-amount`;
  const amountHint = `${uid}-hint`;
  const routeText = kind === 'COMMUNITY'
    ? (side === 'buy' ? `SOL → ${humanSymbol ?? 'human token'} → ${symbol}` : `${symbol} → ${humanSymbol ?? 'human token'} → SOL`)
    : (side === 'buy' ? `SOL → ${symbol}` : `${symbol} → SOL`);

  return (
    <section aria-label={`Trade ${symbol}`} className={cx('panel overflow-hidden', className)}>
      {/* side tabs */}
      <div role="tablist" aria-label="Trade side" className="grid grid-cols-2 border-b border-line">
        {(['buy', 'sell'] as const).map((s) => (
          <button
            key={s}
            role="tab"
            aria-selected={side === s}
            onClick={() => switchSide(s)}
            className={cx('relative py-3 text-[13px] font-semibold transition-colors',
              side === s ? (s === 'buy' ? 'text-up' : 'text-down') : 'text-muted hover:text-fg')}
          >
            {s === 'buy' ? 'Buy' : 'Sell'} {symbol}
            {side === s && <span aria-hidden className={cx('absolute inset-x-6 bottom-0 h-0.5 rounded-full', s === 'buy' ? 'bg-up' : 'bg-down')} />}
          </button>
        ))}
      </div>

      <div className="space-y-3.5 p-4">
        {!tradingEnabled && (
          <Callout tone="warn" title="Trading is disabled">This cluster does not allow trading right now. Market data stays visible.</Callout>
        )}
        {paused && (
          <Callout tone="warn" title="Market paused">
            <span className="inline-flex items-center gap-1"><PauseCircle className="size-3" aria-hidden /> An operator paused this market. Quotes and trades are unavailable until it resumes.</span>
          </Callout>
        )}

        {/* amount */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label htmlFor={amountId} className="text-[12px] font-medium text-muted">{side === 'buy' ? 'You pay' : 'You sell'}</label>
            {w.publicKey && (
              <span className="num inline-flex items-center gap-1 text-[11px] text-subtle">
                <Wallet className="size-3" aria-hidden />
                {inputBalance === null ? '…' : amount(inputBalance, inputDecimals, { compact: false, maxFrac: side === 'buy' ? 4 : 2 })} {inputSymbol}
              </span>
            )}
          </div>
          <div className="relative">
            <input
              ref={inputRef}
              id={amountId}
              className={cx('input num !h-12 !pr-16 !text-lg', parsed.error && '!border-down/60')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              placeholder="0.00"
              value={amountStr}
              aria-invalid={!!parsed.error}
              aria-describedby={amountHint}
              disabled={submitting}
              onChange={(e) => { setAmountStr(e.target.value.replace(',', '.')); setResult(null); }}
            />
            <span className="num pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-muted">{inputSymbol}</span>
          </div>
          <p id={amountHint} role={parsed.error ? 'alert' : undefined} className={cx('mt-1.5 text-[11px]', parsed.error ? 'text-down' : 'text-subtle')}>
            {parsed.error ?? `Up to ${inputDecimals} decimal places. Route: ${routeText}`}
          </p>

          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Quick amounts">
            {side === 'buy'
              ? BUY_CHIPS.map((c) => (
                <button key={c} type="button" disabled={submitting} onClick={() => { setAmountStr(c); setResult(null); }}
                  className={cx('num rounded-xs border px-2 py-1 text-[11px] transition-colors', amountStr === c ? 'border-iris/50 bg-iris-wash text-iris-strong' : 'border-line-strong text-muted hover:text-fg hover:bg-surface-3')}>
                  {c} SOL
                </button>
              ))
              : SELL_PCTS.map((p) => (
                <button key={String(p)} type="button" disabled={submitting || !tokenBalance} onClick={() => fillPct(p)}
                  className="num rounded-xs border border-line-strong px-2 py-1 text-[11px] text-muted transition-colors hover:bg-surface-3 hover:text-fg disabled:opacity-40">
                  {p === 100n ? 'Max' : `${p}%`}
                </button>
              ))}
          </div>
        </div>

        {/* output preview */}
        <div className="rounded-md border border-line bg-surface-2 px-3 py-2.5">
          <div className="flex items-center justify-between text-[12px] text-muted">
            <span>You receive (estimated)</span>
            <ArrowRightLeft className="size-3.5 text-subtle" aria-hidden />
          </div>
          <div className={cx('num mt-1 text-xl transition-opacity', stale && quote ? 'opacity-50' : 'text-fg')}>
            {quote ? amount(quote.expectedOutput, quote.outputDecimals, { compact: false, maxFrac: quote.outputDecimals === SOL_DECIMALS ? 6 : 4 }) : '—'}
            <span className="ml-1.5 text-[13px] text-muted">{outputSymbol}</span>
          </div>
          {quote && (
            <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11.5px]">
              <dt className="text-subtle">Minimum ({bps(quote.slippageBps)} slippage)</dt>
              <dd className="num text-right text-silver">{amount(quote.minimumOutput, quote.outputDecimals, { compact: false, maxFrac: quote.outputDecimals === SOL_DECIMALS ? 6 : 4 })} {outputSymbol}</dd>
              <dt className="text-subtle">Price impact</dt>
              <dd className="text-right"><ImpactTag bps={quote.priceImpactBps} /></dd>
            </dl>
          )}
          {quoteQ.isFetching && !quote && settled && canQuote && <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted"><Spinner className="size-3" /> Quoting…</div>}
          {quoteErrText && (
            <p role="alert" className="mt-1.5 text-[11.5px] text-down">
              {quoteErrText}{' '}
              <button type="button" className="text-muted underline underline-offset-2 hover:text-fg" onClick={() => void quoteQ.refetch()}>Retry quote</button>
            </p>
          )}
        </div>

        {/* quote freshness */}
        {quote && expiresInMs !== null && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className={cx('inline-flex items-center gap-1', expired || poolMoved ? 'text-warn' : 'text-muted')}>
                {quoteQ.isFetching ? <RefreshCw className="size-3 animate-spin" aria-hidden /> : <Clock className="size-3" aria-hidden />}
                {quoteQ.isFetching ? 'Refreshing quote…' : poolMoved ? 'Pool moved since this quote — refreshing' : expired ? 'Quote expired — refreshing' : `Quote valid for ${Math.ceil(expiresInMs / 1000)}s`}
              </span>
              <span className="num text-subtle">slot {quote.quoteSlot.toLocaleString()}</span>
            </div>
            <div className="h-0.5 overflow-hidden rounded-full bg-surface-4" aria-hidden>
              <div className={cx('h-full transition-[width] duration-500 ease-linear', expiresInMs < 5000 ? 'bg-warn' : 'bg-iris')} style={{ width: `${Math.max(0, Math.min(100, (expiresInMs / ttlMs) * 100))}%` }} />
            </div>
          </div>
        )}

        {/* screen-reader announcement of quote changes */}
        <p className="sr-only" aria-live="polite" aria-atomic="true">
          {quote && !stale ? `Quote updated. Receive about ${amount(quote.expectedOutput, quote.outputDecimals, { compact: false })} ${outputSymbol}, minimum ${amount(quote.minimumOutput, quote.outputDecimals, { compact: false })}. Price impact ${bps(quote.priceImpactBps)}.` : ''}
        </p>

        {/* slippage */}
        <div>
          <button type="button" onClick={() => setShowSettings((v) => !v)} aria-expanded={showSettings} aria-controls={`${uid}-slip`}
            className="flex w-full items-center justify-between text-[12px] text-muted hover:text-fg">
            <span className="inline-flex items-center gap-1.5"><Settings2 className="size-3.5" aria-hidden /> Slippage tolerance</span>
            <span className={cx('num', slipWarn ? 'text-warn' : 'text-silver')}>{bps(slippageBps)}{slipWarn && ' · high'}</span>
          </button>
          {showSettings && (
            <div id={`${uid}-slip`} className="mt-2 space-y-2">
              <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Slippage presets">
                {SLIPPAGE_PRESETS.map((p) => (
                  <button key={p} type="button" role="radio" aria-checked={slippageBps === p && !customSlip}
                    onClick={() => { setSlippageBps(p); setCustomSlip(''); }}
                    className={cx('num rounded-xs border px-2 py-1 text-[11px]', slippageBps === p && !customSlip ? 'border-iris/50 bg-iris-wash text-iris-strong' : 'border-line-strong text-muted hover:text-fg')}>
                    {bps(p, 1)}
                  </button>
                ))}
                <label className="relative ml-auto w-24">
                  <span className="sr-only">Custom slippage percent</span>
                  <input
                    className={cx('input num !h-7 !py-0 !pr-6 !text-[12px]', customSlip && parsePercentToBps(customSlip) === 'invalid' && '!border-down/60')}
                    inputMode="decimal" placeholder="Custom" value={customSlip}
                    onChange={(e) => {
                      const v = e.target.value.replace(',', '.');
                      setCustomSlip(v);
                      const b = v ? parsePercentToBps(v) : 'invalid';
                      if (b !== 'invalid') setSlippageBps(b);
                    }}
                  />
                  <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-subtle">%</span>
                </label>
              </div>
              {customSlip && parsePercentToBps(customSlip) === 'invalid' && (
                <p role="alert" className="text-[11px] text-down">Enter 0–{bps(MAX_SLIPPAGE_BPS, 0)} with at most 2 decimals.</p>
              )}
              {slipWarn && <p className="text-[11px] text-warn">Above 5%: you may receive much less than expected, and the trade is easier to front-run on a public cluster.</p>}
              {slippageBps === 0 && <p className="text-[11px] text-muted">0% means any price movement makes the transaction fail.</p>}
              <p className="text-[11px] text-subtle">Applied to the full route{kind === 'COMMUNITY' ? ' (both legs together)' : ''}. Maximum {bps(MAX_SLIPPAGE_BPS, 0)}.</p>
            </div>
          )}
        </div>

        {quote && breakdown === 'inline' && (
          <details className="group rounded-md border border-line px-3 py-2">
            <summary className="cursor-pointer list-none text-[12px] font-medium text-silver hover:text-fg">
              Route & quote breakdown <span className="text-subtle group-open:hidden">· show</span>
            </summary>
            <div className="mt-3"><QuoteBreakdown quote={quote} variant="full" expiresInMs={expiresInMs} /></div>
          </details>
        )}
        {quote && breakdown === 'external' && <QuoteWarnings warnings={quote.warnings} />}

        {insufficient && <Callout tone="warn" title="Balance looks insufficient">{insufficient} The simulation will confirm before anything is signed.</Callout>}
        {submitError && <Callout tone="danger" title="Could not prepare the trade">{submitError}</Callout>}

        <Button
          variant={cta.variant}
          size="lg"
          className="w-full"
          disabled={cta.disabled}
          loading={submitting}
          onClick={cta.onClick}
        >
          {submitting ? 'Preparing transaction…' : cta.label}
        </Button>

        {result && <TradeResult result={result} me={w.publicKey} onRequote={() => { setResult(null); void quoteQ.refetch(); }} onDismiss={() => setResult(null)} />}

        <p className="text-center text-[10.5px] text-subtle">Localnet simulation · wallets and tokens hold no real value</p>
      </div>
    </section>
  );
}

// ---------- outcome / receipt ----------

function TradeResult({ result, me, onRequote, onDismiss }: { result: Result; me: string | null; onRequote: () => void; onDismiss: () => void }) {
  const [checking, setChecking] = useState(false);
  const [recheck, setRecheck] = useState<TradeVerification | null>(null);

  if (result.kind === 'cancelled') {
    return <p className="text-center text-[11.5px] text-muted" aria-live="polite">Cancelled. Nothing was signed or sent.</p>;
  }

  if (result.kind === 'failed') {
    const fc = FAILURE_CLASSES[result.failure];
    return (
      <div role="alert" className="rounded-md border border-down/30 bg-down-wash px-3 py-2.5 text-[12px]">
        <div className="flex items-center gap-1.5 font-semibold text-down"><XCircle className="size-4" aria-hidden /> {fc.title}</div>
        <p className="mt-1 text-silver">{fc.hint}</p>
        <p className="num mt-1 text-[10.5px] text-subtle">{result.code} · {result.message}</p>
        {result.signature && <div className="mt-1 flex items-center justify-between text-[11px] text-subtle"><span>Signature</span><CopyKey value={result.signature} chars={6} /></div>}
        <div className="mt-2 flex gap-2">
          {fc.retry === 'requote' && <Button size="sm" variant="secondary" onClick={onRequote}><RefreshCw className="size-3" aria-hidden /> Get a fresh quote</Button>}
          {fc.retry === 'same' && <Button size="sm" variant="secondary" onClick={onDismiss}>Try again</Button>}
          {fc.retry === 'none' && <Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>}
        </div>
      </div>
    );
  }

  if (result.kind === 'unknown') {
    const v = recheck;
    const settled = v && v.state !== 'NOT_FOUND';
    return (
      <div role="status" className="rounded-md border border-warn/30 bg-warn-wash px-3 py-2.5 text-[12px]" aria-live="polite">
        <div className="flex items-center gap-1.5 font-semibold text-warn"><CircleHelp className="size-4" aria-hidden /> Outcome not confirmed yet</div>
        <p className="mt-1 text-silver">{FAILURE_CLASSES.CONFIRMATION_TIMEOUT.hint}</p>
        <div className="mt-1 flex items-center justify-between text-[11px] text-subtle"><span>Signature</span><CopyKey value={result.signature} chars={6} /></div>
        {v && (
          <p className={cx('mt-1.5 text-[11.5px]', v.state === 'CONFIRMED' ? 'text-up' : v.state === 'FAILED' ? 'text-down' : 'text-muted')}>
            {v.state === 'CONFIRMED' ? 'Confirmed on-chain.' : v.state === 'FAILED' ? `Failed on-chain: ${v.error?.message ?? 'program error'}. Nothing was swapped.` : 'Still not found on-chain.'}
          </p>
        )}
        {v?.state === 'CONFIRMED' && <Receipt quote={result.quote} verification={v} me={me} />}
        {!settled && (
          <Button size="sm" variant="secondary" className="mt-2" loading={checking} onClick={async () => {
            setChecking(true);
            try { setRecheck(await api('tradeVerify', { body: { signature: result.signature } })); } catch { /* still unknown */ } finally { setChecking(false); }
          }}>Check status again</Button>
        )}
      </div>
    );
  }

  return (
    <div role="status" aria-live="polite" className="rounded-md border border-up/30 bg-up-wash px-3 py-2.5 text-[12px]">
      <div className="flex items-center gap-1.5 font-semibold text-up"><CheckCircle2 className="size-4" aria-hidden /> Trade confirmed on-chain</div>
      {result.verification ? (
        <Receipt quote={result.quote} verification={result.verification} me={me} />
      ) : (
        <p className="mt-1 text-silver">Confirmed by the cluster. The indexer has not reported the fill yet — your balances will update shortly.</p>
      )}
      <div className="mt-1.5 flex items-center justify-between text-[11px] text-subtle"><span>Signature</span><CopyKey value={result.signature} chars={6} /></div>
      <button type="button" onClick={onDismiss} className="mt-1 text-[11px] text-muted underline-offset-2 hover:text-fg hover:underline">New trade</button>
    </div>
  );
}

/** Actual fill from chain-derived data (trade / balance deltas) next to the quoted minimum. */
function Receipt({ quote, verification, me }: { quote: Quote; verification: TradeVerification; me: string | null }) {
  const deltas = verification.balanceDeltas.filter((d) => d.owner === me);
  const outDelta = deltas.find((d) => d.mint === quote.outputMint);
  const inDelta = deltas.find((d) => d.mint === quote.inputMint);
  // Prefer the decoded trade (gross of the network fee); fall back to the wallet's balance delta.
  const received = verification.trade ? BigInt(verification.trade.outputAmount) : outDelta ? absRaw(outDelta.delta) : null;
  const spent = verification.trade ? BigInt(verification.trade.inputAmount) : inDelta ? absRaw(inDelta.delta) : null;
  const min = BigInt(quote.minimumOutput);
  const expected = BigInt(quote.expectedOutput);
  const od = quote.outputDecimals;
  const fmtOut = (v: bigint) => amount(v, od, { compact: false, maxFrac: od === SOL_DECIMALS ? 6 : 4 });
  return (
    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
      <dt className="text-muted">Received</dt>
      <dd className="num text-right font-semibold text-fg">{received !== null ? `${fmtOut(received)} ${quote.outputSymbol}` : '—'}</dd>
      <dt className="text-muted">Quoted minimum</dt>
      <dd className="num text-right text-silver">{fmtOut(min)} {quote.outputSymbol}</dd>
      <dt className="text-muted">Quoted expected</dt>
      <dd className="num text-right text-silver">{fmtOut(expected)} {quote.outputSymbol}</dd>
      {received !== null && (
        <>
          <dt className="text-muted">vs. minimum</dt>
          <dd className={cx('num text-right', received >= min ? 'text-up' : 'text-down')}>
            {received >= min ? '✓ at or above minimum' : '✗ below minimum — please report'}
          </dd>
        </>
      )}
      {spent !== null && (
        <>
          <dt className="text-muted">Spent</dt>
          <dd className="num text-right text-silver">{amount(spent, quote.inputDecimals, { compact: false, maxFrac: quote.inputDecimals === SOL_DECIMALS ? 6 : 4 })} {quote.inputSymbol}</dd>
        </>
      )}
      {verification.slot !== null && (
        <>
          <dt className="text-muted">Slot</dt>
          <dd className="num text-right text-subtle">{verification.slot.toLocaleString()}</dd>
        </>
      )}
      <dd className="col-span-2 mt-0.5 flex items-center gap-1 text-[10.5px] text-subtle">
        <ShieldAlert className="size-3" aria-hidden /> Read from chain data{verification.trade ? ` (trade ${shortKey(verification.trade.signature)})` : ' (wallet balance changes)'}, not from the quote.
      </dd>
    </dl>
  );
}
