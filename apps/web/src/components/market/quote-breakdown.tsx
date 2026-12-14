/**
 * Route & quote breakdown (spec 08 §2–3). The product differentiator: the whole route is shown
 * as a flow — SOL ⟶ [pool 1: human market] ⟶ HUMAN TOKEN ⟶ [pool 2: community pool] ⟶ COIN —
 * with per-hop amounts, fees, price impact and pool status, followed by every quote field the
 * trader needs. All amounts come from the quote as raw integer strings and stay bigint until the
 * final display string.
 *
 *   <QuoteBreakdown quote={quote} />                 // full (terminal card)
 *   <QuoteBreakdown quote={quote} variant="compact" /> // review modal / trade panel
 *   <RoutePreview hops={[...]} />                    // static route before any amount is entered
 */
'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, ArrowDown, ArrowRight, Atom, Info, OctagonAlert } from 'lucide-react';
import { METRICS, NATIVE_MINT, SOL_DECIMALS, TOKEN_DECIMALS, priceX18ToDisplay, type Quote, type RouteLeg, type Warning } from '@kintra/shared';
import { MarketStatusBadge, TokenGlyph } from '@/components/domain';
import { Badge, cx, InfoPopover } from '@/components/ui';
import { amount, bps, decimalsOf, shortKey, smallNumber, sol } from '@/lib/format';
import { impactLevel, x18Exact } from './hooks';

// ---------- small pieces ----------

/** Price impact with a text severity label (never colour alone). */
export function ImpactTag({ bps: v, className }: { bps: number; className?: string }) {
  const lvl = impactLevel(v);
  const tone = { up: 'text-up', neutral: 'text-silver', warn: 'text-warn', down: 'text-down' }[lvl.tone];
  return (
    <span className={cx('num inline-flex items-center gap-1 whitespace-nowrap', tone, className)}>
      {bps(v)}
      <span className="font-sans text-[10px] font-medium uppercase tracking-wider opacity-85">{lvl.label}</span>
    </span>
  );
}

const fmt = (raw: string | bigint, mint: string, maxFrac?: number) =>
  amount(raw, decimalsOf(mint), { compact: false, maxFrac: maxFrac ?? (mint === NATIVE_MINT ? 6 : 4) });

function TokenNode({ symbol, mint, value, caption, emphasis }: { symbol: string; mint: string; value?: string; caption: string; emphasis?: boolean }) {
  const isSol = mint === NATIVE_MINT;
  return (
    <div className={cx('relative flex min-w-0 flex-1 items-center gap-2.5 rounded-md border px-3 py-2.5 @xl:flex-col @xl:items-start @xl:gap-1.5',
      emphasis ? 'border-iris/40 bg-iris-wash' : 'border-line-strong bg-surface-2')}>
      {isSol ? (
        <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-4 text-[10px] font-semibold text-silver num">SOL</span>
      ) : (
        <TokenGlyph seed={mint} symbol={symbol} size={28} />
      )}
      <div className="min-w-0">
        <div className="eyebrow !tracking-[0.1em]">{caption}</div>
        <div className="num truncate text-[13px] text-fg" title={value ? `${value} ${symbol}` : symbol}>
          {value ?? '—'} <span className="text-muted">{symbol}</span>
        </div>
      </div>
    </div>
  );
}

function Connector() {
  return (
    <div aria-hidden className="flex shrink-0 items-center justify-center text-subtle">
      <svg className="hidden @xl:block" width="28" height="12" viewBox="0 0 28 12">
        <line x1="0" y1="6" x2="22" y2="6" stroke="currentColor" strokeWidth="1.2" strokeDasharray="3 3" className="animate-dash" />
        <path d="M21 2 L27 6 L21 10" fill="none" stroke="currentColor" strokeWidth="1.2" />
      </svg>
      <ArrowDown className="size-3.5 @xl:hidden" />
    </div>
  );
}

function PoolNode({ index, kind, status, side, feeBps, fee, feeSymbol, feeMint, impactBps, pool }:
  { index: number; kind: 'HUMAN' | 'COMMUNITY'; status: 'BONDING' | 'GRADUATED' | 'PAUSED'; side?: 'buy' | 'sell'; feeBps: number; fee?: string; feeSymbol?: string; feeMint?: string; impactBps?: number; pool: string }) {
  return (
    <div className="flex min-w-0 flex-[1.15] flex-col gap-1.5 rounded-md border border-dashed border-line-strong bg-surface-1 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-silver">
          Pool {index + 1} · {kind === 'HUMAN' ? 'Human market' : 'Community pool'}
        </span>
        <MarketStatusBadge status={status} />
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11px]">
        {side && (<><dt className="text-subtle">Side</dt><dd className="text-right text-silver">{side === 'buy' ? 'Buy (quote in)' : 'Sell (base in)'}</dd></>)}
        <dt className="text-subtle">Fee</dt>
        <dd className="num text-right text-silver">
          {bps(feeBps)}{status === 'GRADUATED' && <span className="font-sans text-subtle"> post-grad</span>}
          {fee && feeSymbol && feeMint && <span className="block text-muted">{fmt(fee, feeMint)} {feeSymbol}</span>}
        </dd>
        {impactBps !== undefined && (<><dt className="text-subtle">Impact</dt><dd className="text-right"><ImpactTag bps={impactBps} /></dd></>)}
        <dt className="text-subtle">Address</dt>
        <dd className="num text-right text-muted" title={pool}>{shortKey(pool)}</dd>
      </dl>
    </div>
  );
}

// ---------- route flow ----------

/** Horizontal (wide containers) / vertical (narrow) flow of every hop in a quote. */
export function RouteFlow({ quote }: { quote: Quote }) {
  const legs = [...quote.routeLegs].sort((a, b) => a.legIndex - b.legIndex);
  if (!legs.length) return null;
  const first = legs[0]!;
  const nodes: ReactNode[] = [
    <TokenNode key="in" symbol={first.inputSymbol} mint={first.inputMint} value={fmt(first.amountIn, first.inputMint)} caption="You pay" />,
  ];
  legs.forEach((leg: RouteLeg, i) => {
    const last = i === legs.length - 1;
    nodes.push(<Connector key={`c${i}a`} />);
    nodes.push(
      <PoolNode key={`p${i}`} index={i} kind={leg.kind} status={leg.poolStatus} side={leg.side} feeBps={leg.feeBps}
        fee={leg.fee} feeSymbol={leg.feeSymbol} feeMint={leg.feeMint} impactBps={leg.priceImpactBps} pool={leg.pool} />,
    );
    nodes.push(<Connector key={`c${i}b`} />);
    nodes.push(
      <TokenNode key={`t${i}`} symbol={leg.outputSymbol} mint={leg.outputMint} value={fmt(leg.amountOut, leg.outputMint)}
        caption={last ? 'You receive (est.)' : 'Intermediate'} emphasis={last} />,
    );
  });
  return (
    <figure className="@container" aria-label={`Route: ${[first.inputSymbol, ...legs.map((l) => l.outputSymbol)].join(' to ')}, ${legs.length} pool${legs.length > 1 ? 's' : ''}`}>
      <div className="flex flex-col items-stretch gap-1.5 @xl:flex-row @xl:items-stretch">{nodes}</div>
      {legs.length > 1 && (
        <figcaption className="mt-2 flex items-center gap-1.5 text-[11px] text-muted">
          <Atom className="size-3.5 text-iris-strong" aria-hidden />
          Atomic: both legs execute in one transaction or neither does. The intermediate {quote.intermediateSymbol ?? 'token'} never sits in your wallet between legs.
        </figcaption>
      )}
    </figure>
  );
}

export interface PreviewHop { kind: 'HUMAN' | 'COMMUNITY'; status: 'BONDING' | 'GRADUATED' | 'PAUSED'; feeBps: number; pool: string; inputSymbol: string; inputMint: string; outputSymbol: string; outputMint: string }

/** The route a trade WILL take, before an amount is entered (no amounts). */
export function RoutePreview({ hops }: { hops: PreviewHop[] }) {
  if (!hops.length) return null;
  const nodes: ReactNode[] = [<TokenNode key="in" symbol={hops[0]!.inputSymbol} mint={hops[0]!.inputMint} caption="Pay" />];
  hops.forEach((h, i) => {
    nodes.push(<Connector key={`a${i}`} />);
    nodes.push(<PoolNode key={`p${i}`} index={i} kind={h.kind} status={h.status} feeBps={h.feeBps} pool={h.pool} />);
    nodes.push(<Connector key={`b${i}`} />);
    nodes.push(<TokenNode key={`t${i}`} symbol={h.outputSymbol} mint={h.outputMint} caption={i === hops.length - 1 ? 'Receive' : 'Intermediate'} emphasis={i === hops.length - 1} />);
  });
  return (
    <figure className="@container" aria-label={`Route: ${[hops[0]!.inputSymbol, ...hops.map((h) => h.outputSymbol)].join(' to ')}`}>
      <div className="flex flex-col items-stretch gap-1.5 @xl:flex-row">{nodes}</div>
      {hops.length > 1 && (
        <figcaption className="mt-2 flex items-center gap-1.5 text-[11px] text-muted">
          <Atom className="size-3.5 text-iris-strong" aria-hidden />
          Atomic: both legs execute in one transaction or neither does.
        </figcaption>
      )}
    </figure>
  );
}

// ---------- rows ----------

function Row({ label, children, info, strong }: { label: ReactNode; children: ReactNode; info?: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line py-1.5 last:border-b-0">
      <dt className="flex shrink-0 items-center gap-1 text-[12px] text-muted">
        {label}
        {info && <InfoPopover label={`About ${typeof label === 'string' ? label : 'this value'}`}>{info}</InfoPopover>}
      </dt>
      <dd className={cx('num min-w-0 text-right text-[12.5px]', strong ? 'text-fg' : 'text-silver')}>{children}</dd>
    </div>
  );
}

const WARN_UI: Record<Warning['severity'], { icon: ReactNode; label: string; cls: string }> = {
  info: { icon: <Info className="size-3.5" aria-hidden />, label: 'Info', cls: 'border-info/30 bg-info-wash text-info' },
  warn: { icon: <AlertTriangle className="size-3.5" aria-hidden />, label: 'Warning', cls: 'border-warn/30 bg-warn-wash text-warn' },
  danger: { icon: <OctagonAlert className="size-3.5" aria-hidden />, label: 'Danger', cls: 'border-down/30 bg-down-wash text-down' },
};

export function QuoteWarnings({ warnings }: { warnings: Warning[] }) {
  if (!warnings.length) return null;
  const order = { danger: 0, warn: 1, info: 2 } as const;
  return (
    <ul className="space-y-1.5" aria-label="Quote warnings">
      {[...warnings].sort((a, b) => order[a.severity] - order[b.severity]).map((w) => {
        const ui = WARN_UI[w.severity];
        return (
          <li key={w.code + w.message} className={cx('flex items-start gap-2 rounded-sm border px-2.5 py-1.5 text-[11.5px] leading-snug', ui.cls)}>
            <span className="mt-px shrink-0">{ui.icon}</span>
            <span className="min-w-0"><span className="font-semibold">{ui.label}:</span> <span className="text-silver">{w.message}</span></span>
          </li>
        );
      })}
    </ul>
  );
}

/** Effective SOL price per whole token, display + exact (integer math) in the title. */
function EffectivePrice({ quote }: { quote: Quote }) {
  if (!quote.effectivePriceLamportsX18) return <>—</>;
  const tokenDec = quote.side === 'buy' ? quote.outputDecimals : quote.inputDecimals;
  const tokenSym = quote.side === 'buy' ? quote.outputSymbol : quote.inputSymbol;
  const exact = x18Exact(quote.effectivePriceLamportsX18, tokenDec, SOL_DECIMALS, 12);
  return (
    <span title={`${exact} SOL per ${tokenSym}`}>
      {smallNumber(priceX18ToDisplay(quote.effectivePriceLamportsX18, tokenDec, SOL_DECIMALS), 5)} SOL <span className="text-muted">/ {tokenSym}</span>
    </span>
  );
}

export interface QuoteBreakdownProps {
  quote: Quote;
  variant?: 'full' | 'compact';
  /** ms until the quote expires (client clock); shown when provided */
  expiresInMs?: number | null;
  className?: string;
}

export function QuoteBreakdown({ quote, variant = 'full', expiresInMs, className }: QuoteBreakdownProps) {
  const legs = [...quote.routeLegs].sort((a, b) => a.legIndex - b.legIndex);
  const twoLeg = legs.length > 1;
  const full = variant === 'full';
  const inDec = quote.inputDecimals;
  const outDec = quote.outputDecimals;
  const out = (raw: string) => amount(raw, outDec, { compact: false, maxFrac: outDec === SOL_DECIMALS ? 6 : 4 });

  return (
    <div className={cx('space-y-3', className)}>
      <RouteFlow quote={quote} />

      <dl aria-label="Quote details">
        <Row label={quote.side === 'buy' ? 'You pay' : 'You sell'} strong>
          {amount(quote.inputAmount, inDec, { compact: false, maxFrac: inDec })} {quote.inputSymbol}
        </Row>
        <Row label="Expected output" strong>{out(quote.expectedOutput)} {quote.outputSymbol}</Row>
        <Row label="Minimum output" info={<p>The transaction fails — and nothing is swapped — if the route would return less than this. Expected output minus your {bps(quote.slippageBps)} slippage tolerance, rounded down.</p>}>
          {out(quote.minimumOutput)} {quote.outputSymbol}
        </Row>
        <Row label="Effective SOL price" info={<p>Lamports actually paid (or received) per token across the whole route, including pool fees. Computed with integer math by the quote engine.</p>}>
          <EffectivePrice quote={quote} />
        </Row>
        {twoLeg && quote.intermediateAmount && quote.intermediateMint && (
          <Row label={`Intermediate ${quote.intermediateSymbol ?? ''}`.trim()} info={<p>Amount of the human token produced by leg 1 and consumed in full by leg 2 inside the same transaction.</p>}>
            {amount(quote.intermediateAmount, decimalsOf(quote.intermediateMint), { compact: false, maxFrac: TOKEN_DECIMALS })} {quote.intermediateSymbol}
          </Row>
        )}
        {(full || twoLeg) && legs.map((l) => (
          <Row key={l.legIndex} label={`Impact · leg ${l.legIndex + 1} (${l.kind === 'HUMAN' ? 'human market' : 'community pool'})`}>
            <ImpactTag bps={l.priceImpactBps} />
          </Row>
        ))}
        <Row label={twoLeg ? 'Price impact · combined' : 'Price impact'} strong info={<><p className="mb-1 font-semibold text-fg">{METRICS.priceImpact.label}</p><p>{METRICS.priceImpact.definition}</p>{twoLeg && <p className="mt-1 text-subtle">Combined = 1 − Π(1 − impactᵢ).</p>}<p className="mt-1 text-subtle">Low &lt; 1% · Moderate &lt; 3% · High &lt; 10% · Severe ≥ 10%</p></>}>
          <ImpactTag bps={quote.priceImpactBps} />
        </Row>
        {full ? (
          quote.platformFees.map((f) => (
            <Row key={f.mint} label={`Protocol fee · ${f.symbol}`} info={<p>Pool trading fee charged in this asset, split between creator, human vault and protocol per the fee configuration.</p>}>
              {amount(f.amount, decimalsOf(f.mint), { compact: false, maxFrac: f.mint === NATIVE_MINT ? 6 : 4 })} {f.symbol}
              {f.mint !== NATIVE_MINT && <span className="block text-[11px] text-muted">≈ {sol(f.lamportsEquivalent, { maxFrac: 6 })} SOL</span>}
            </Row>
          ))
        ) : null}
        <Row label={full ? 'Protocol fees · total' : 'Protocol fees'}>≈ {sol(quote.platformFeeLamportsEquivalent, { maxFrac: 6 })} SOL</Row>
        <Row label="Network fee (est.)" info={<p>Paid in SOL to the cluster, separately from pool fees. Final value comes from the simulation.</p>}>{sol(quote.networkFeeEstimate, { maxFrac: 6 })} SOL</Row>
        <Row label="Slippage tolerance">{bps(quote.slippageBps)}</Row>
        {full && (
          <Row label="Quote">
            slot {quote.quoteSlot.toLocaleString()} · {new Date(quote.quotedAt).toLocaleTimeString()}
            {expiresInMs != null && (
              <span className={cx('block text-[11px]', expiresInMs <= 0 ? 'text-warn' : 'text-muted')}>
                {expiresInMs <= 0 ? 'expired — refreshing' : `expires in ${Math.ceil(expiresInMs / 1000)}s`}
              </span>
            )}
          </Row>
        )}
      </dl>

      <QuoteWarnings warnings={quote.warnings} />

      {full && (
        <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-subtle">
          <ArrowRight className="mt-0.5 size-3 shrink-0" aria-hidden />
          Quotes are estimates at slot {quote.quoteSlot.toLocaleString()}. What you actually receive is read back from the chain after confirmation.
          {legs.some((l) => l.poolStatus === 'GRADUATED') && <Badge tone="up" className="ml-1">post-graduation fees apply</Badge>}
        </p>
      )}
    </div>
  );
}
