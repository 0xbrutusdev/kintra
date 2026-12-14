/**
 * Terminal cards for /coins/[mint]: market summary, bonding curve, fees & recipients,
 * holders & concentration, relationship, risk disclosures.
 */
'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { ArrowUpRight, ChevronDown, Flag, History, ShieldAlert } from 'lucide-react';
import {
  IDENTITY_COPY, RELATIONSHIP_COPY, RISK_DISCLOSURES,
  type CoinDetail, type RelationshipStatus,
} from '@kintra/shared';
import { Avatar, IdentityBadge, Metric, RelationshipBadge } from '@/components/domain';
import { Badge, Callout, Card, CardHeader, CopyKey, cx, ProgressBar } from '@/components/ui';
import { amount, bps, dateTime, decimalsOf, priceQuote, priceSol, shortKey, sol, tokens } from '@/lib/format';

type FeeRecipient = CoinDetail['feeSplit'][number];

// ---------- market summary ----------

export function MarketSummary({ coin }: { coin: CoinDetail }) {
  const m = coin.market;
  return (
    <Card>
      <CardHeader eyebrow="Market" title="Summary" action={m.stale ? <Badge tone="warn">Delayed data</Badge> : undefined} />
      <div className="grid grid-cols-2 gap-x-4 gap-y-4 px-4 pb-4 sm:grid-cols-4">
        <Metric metric="priceSol" value={<>{priceSol(m.priceLamportsX18)} <span className="text-[12px] text-muted">SOL</span></>} />
        <Metric metric="priceQuote" label={`Price (${m.quoteSymbol})`} value={<>{priceQuote(m.priceX18, decimalsOf(m.quoteMint))} <span className="text-[12px] text-muted">{m.quoteSymbol}</span></>} />
        <Metric metric="marketCap" value={<>{sol(m.marketCapLamports, { maxFrac: 2 })} <span className="text-[12px] text-muted">SOL</span></>} />
        <Metric metric="liquidity" value={<>{sol(m.liquidityLamports, { maxFrac: 2 })} <span className="text-[12px] text-muted">SOL</span></>} />
        <Metric metric="volume24h" value={<>{sol(m.volume24hLamports, { maxFrac: 2 })} <span className="text-[12px] text-muted">SOL</span></>} />
        <Metric metric="trades24h" value={m.trades24h.toLocaleString()} />
        <Metric metric="holders" value={coin.holderCount.toLocaleString()} />
        <Metric metric="bondingProgress" value={m.status === 'GRADUATED' ? 'Graduated' : bps(m.progressBps, 1)} />
      </div>
    </Card>
  );
}

// ---------- bonding curve ----------

/**
 * Constant-product curve: price ∝ (V + r)² where V is the virtual quote reserve and r the real
 * quote raised. Drawn from launch (r = 0) to graduation (r = threshold) with the pool's current
 * position marked. Display-only geometry (Number), never accounting.
 */
function CurveSvg({ virtualQ, threshold, real, graduated }: { virtualQ: bigint; threshold: bigint; real: bigint; graduated: boolean }) {
  const id = useId().replace(/:/g, '');
  const W = 320, H = 132, PL = 8, PR = 8, PT = 14, PB = 22;
  const V = Number(virtualQ), T = Number(threshold);
  if (!(V > 0) || !(T > 0)) return null;
  const r = Math.min(Number(real), T);
  const y = (x: number) => ((V + x) / (V + T)) ** 2;
  const y0 = y(0);
  const px = (x: number) => PL + (x / T) * (W - PL - PR);
  const py = (v: number) => PT + (1 - (v - y0) / (1 - y0 || 1)) * (H - PT - PB);
  const N = 48;
  const pts = Array.from({ length: N + 1 }, (_, i) => (i / N) * T);
  const d = pts.map((x, i) => `${i ? 'L' : 'M'}${px(x).toFixed(1)},${py(y(x)).toFixed(1)}`).join(' ');
  const filled = pts.filter((x) => x <= r).concat(r);
  const area = `${filled.map((x, i) => `${i ? 'L' : 'M'}${px(x).toFixed(1)},${py(y(x)).toFixed(1)}`).join(' ')} L${px(r).toFixed(1)},${H - PB} L${px(0)},${H - PB} Z`;
  const cx_ = px(r), cy_ = py(y(r));
  const multNow = y(r) / y0, multGrad = 1 / y0;
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img"
        aria-label={`Bonding curve. Current price is ${multNow.toFixed(2)} times the launch price; graduation is at ${multGrad.toFixed(2)} times.`}>
        <defs>
          <linearGradient id={`${id}-f`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--color-iris)" stopOpacity="0.32" />
            <stop offset="1" stopColor="var(--color-iris)" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <line x1={PL} x2={W - PR} y1={H - PB} y2={H - PB} stroke="var(--color-line-strong)" />
        <path d={area} fill={`url(#${id}-f)`} />
        <path d={d} fill="none" stroke="var(--color-silver)" strokeOpacity="0.55" strokeWidth="1.3" strokeDasharray="0" />
        <path d={pts.filter((x) => x <= r).concat(r).map((x, i) => `${i ? 'L' : 'M'}${px(x).toFixed(1)},${py(y(x)).toFixed(1)}`).join(' ')} fill="none" stroke="var(--color-iris-strong)" strokeWidth="1.8" />
        <line x1={px(T)} x2={px(T)} y1={PT - 6} y2={H - PB} stroke="var(--color-subtle)" strokeDasharray="2 3" />
        <text x={px(T) - 4} y={PT - 2} textAnchor="end" fontSize="9" fill="var(--color-muted)">graduation ×{multGrad.toFixed(1)}</text>
        {!graduated && <line x1={cx_} x2={cx_} y1={cy_} y2={H - PB} stroke="var(--color-iris)" strokeOpacity="0.5" strokeDasharray="1 2" />}
        <circle cx={cx_} cy={cy_} r="6" fill="var(--color-iris)" fillOpacity="0.18" />
        <circle cx={cx_} cy={cy_} r="3" fill="var(--color-iris-strong)" />
        <text x={Math.min(Math.max(cx_, PL + 24), W - PR - 60)} y={Math.max(cy_ - 9, PT + 8)} textAnchor="middle" fontSize="9" fill="var(--color-fg)">now ×{multNow.toFixed(2)}</text>
        <text x={PL} y={H - 7} fontSize="9" fill="var(--color-subtle)">launch</text>
        <text x={W - PR} y={H - 7} textAnchor="end" fontSize="9" fill="var(--color-subtle)">real reserve →</text>
      </svg>
      <figcaption className="sr-only">Price multiples relative to the launch price, derived from the constant-product reserves.</figcaption>
    </figure>
  );
}

export function BondingCurveCard({ coin }: { coin: CoinDetail }) {
  const m = coin.market;
  const qd = decimalsOf(m.quoteMint);
  const graduated = m.status === 'GRADUATED';
  const q = (raw: string) => `${amount(raw, qd, { maxFrac: 2 })} ${m.quoteSymbol}`;
  return (
    <Card>
      <CardHeader eyebrow="Liquidity" title="Bonding curve & graduation" action={<Badge tone={graduated ? 'up' : 'neutral'}>{graduated ? 'Graduated' : `${bps(m.progressBps, 1)} to graduation`}</Badge>} />
      <div className="space-y-3 px-4 pb-4">
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[12px]">
            <Metric metric="bondingProgress" size="sm" value={graduated ? '100%' : bps(m.progressBps, 1)} />
            <span className="num text-right text-[11px] text-muted">{q(m.realQuoteReserve)} / {q(m.graduationThreshold)}</span>
          </div>
          <ProgressBar bps={graduated ? 10_000 : m.progressBps} tone={graduated ? 'up' : 'iris'} label="Bonding progress to graduation" />
        </div>

        <CurveSvg virtualQ={BigInt(m.virtualQuoteReserve)} threshold={BigInt(m.graduationThreshold)} real={BigInt(m.realQuoteReserve)} graduated={graduated} />

        <dl className="grid grid-cols-2 gap-2 text-[11.5px]">
          <div className="panel-raised px-2.5 py-2">
            <dt className="text-subtle">Real reserve</dt>
            <dd className="num mt-0.5 text-fg">{q(m.realQuoteReserve)}</dd>
            <dd className="mt-1 text-[10.5px] leading-snug text-muted">What traders actually paid in. Backs sells; counts toward graduation.</dd>
          </div>
          <div className="panel-raised px-2.5 py-2">
            <dt className="text-subtle">Virtual reserve</dt>
            <dd className="num mt-0.5 text-fg">{q(m.virtualQuoteReserve)}</dd>
            <dd className="mt-1 text-[10.5px] leading-snug text-muted">Accounting-only. Sets the launch price; nobody can withdraw it.</dd>
          </div>
        </dl>

        <div className="grid grid-cols-2 gap-2 text-[11.5px]">
          <div className={cx('rounded-md border px-2.5 py-2', !graduated ? 'border-iris/40 bg-iris-wash' : 'border-line')}>
            <div className="text-subtle">Fee while bonding {!graduated && <span className="text-iris-strong">· now</span>}</div>
            <div className="num mt-0.5 text-fg">{bps(graduated ? coin.launchConfig.feeBps : m.feeBps)}</div>
          </div>
          <div className={cx('rounded-md border px-2.5 py-2', graduated ? 'border-up/40 bg-up-wash' : 'border-line')}>
            <div className="text-subtle">After graduation {graduated && <span className="text-up">· now</span>}</div>
            <div className="num mt-0.5 text-fg">{bps(coin.graduatedFeeBps)}</div>
          </div>
        </div>
        <p className="text-[11px] leading-relaxed text-muted">
          At 100% the pool graduates: the fee schedule changes to {bps(coin.graduatedFeeBps)} and the recipients below switch to the post-graduation split. Fee config v{m.feeConfigVersion}.
        </p>
      </div>
    </Card>
  );
}

// ---------- fees ----------

const ROLE_UI: Record<FeeRecipient['role'], { label: string; bar: string; dot: string }> = {
  CREATOR: { label: 'Creator', bar: 'bg-iris', dot: 'bg-iris' },
  HUMAN: { label: 'Human vault', bar: 'bg-silver', dot: 'bg-silver' },
  PROTOCOL: { label: 'Protocol', bar: 'bg-surface-4 border-l border-line-strong', dot: 'bg-subtle' },
};

function SplitBar({ title, feeBps, split, active }: { title: string; feeBps: number; split: FeeRecipient[]; active: boolean }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-[12px]">
        <span className="font-medium text-silver">{title} {active && <Badge tone="iris" className="ml-1">current</Badge>}</span>
        <span className="num text-muted">{bps(feeBps)} of each trade</span>
      </div>
      <div className="flex h-2 overflow-hidden rounded-full bg-surface-3" role="img" aria-label={`${title}: ${split.map((s) => `${ROLE_UI[s.role].label} ${bps(s.bps, 0)}`).join(', ')}`}>
        {split.map((s) => <div key={s.role} className={ROLE_UI[s.role].bar} style={{ width: `${s.bps / 100}%` }} />)}
      </div>
      <table className="data-table mt-2 !text-[12px]">
        <caption className="sr-only">{title} fee recipients</caption>
        <thead><tr><th scope="col">Role</th><th scope="col" className="r">Share</th><th scope="col" className="r">Of trade</th><th scope="col">Recipient</th></tr></thead>
        <tbody>
          {split.map((s) => (
            <tr key={s.role}>
              <td className="!py-1.5"><span className="inline-flex items-center gap-1.5"><span aria-hidden className={cx('size-2 rounded-full', ROLE_UI[s.role].dot)} />{ROLE_UI[s.role].label}</span></td>
              <td className="r num !py-1.5">{bps(s.bps, 0)}</td>
              <td className="r num !py-1.5 text-muted">{bps(Math.floor((feeBps * s.bps) / 10_000), 2)}</td>
              <td className="!py-1.5 text-[11.5px] text-muted">
                {s.recipient ? <CopyKey value={s.recipient} /> : <span>—</span>}
                {s.note && <span className="block text-[10.5px] text-subtle">{s.note}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FeeCard({ coin }: { coin: CoinDetail }) {
  const graduated = coin.market.status === 'GRADUATED';
  return (
    <Card>
      <CardHeader eyebrow="Fees" title="Fee & recipients" action={<Link href="/rewards" className="inline-flex items-center gap-1 text-[12px] text-iris-strong hover:underline">Rewards <ArrowUpRight className="size-3" aria-hidden /></Link>} />
      <div className="space-y-4 px-4 pb-4">
        <SplitBar title="While bonding" feeBps={graduated ? coin.launchConfig.feeBps : coin.market.feeBps} split={coin.feeSplit} active={!graduated} />
        <SplitBar title="After graduation" feeBps={coin.graduatedFeeBps} split={coin.graduatedFeeSplit} active={graduated} />
        <p className="text-[11px] leading-relaxed text-muted">
          Fees are taken in the pool&apos;s quote asset ({coin.market.quoteSymbol}). Buying with SOL also pays the human market fee
          ({bps(coin.humanMarket.feeBps)}) on leg 1. The human share accrues to a vault only the verified authority of {coin.human.displayName} can claim. Rounding dust goes to the protocol.
        </p>
      </div>
    </Card>
  );
}

// ---------- holders ----------

export function HoldersCard({ coin }: { coin: CoinDetail }) {
  const conc = coin.top10ConcentrationBps;
  const high = conc >= 5000;
  const veryHigh = conc >= 8000;
  const max = Math.max(1, ...coin.holders.map((h) => h.shareBps));
  return (
    <Card>
      <CardHeader eyebrow="Distribution" title="Holders & concentration" />
      <div className="grid grid-cols-2 gap-4 px-4 pb-3">
        <Metric metric="holders" value={coin.holderCount.toLocaleString()} />
        <Metric metric="concentration" value={<span className={cx(veryHigh ? 'text-down' : high ? 'text-warn' : 'text-fg')}>{bps(conc, 1)}{high && <span className="ml-1.5 text-[11px] font-sans">{veryHigh ? 'very high' : 'high'}</span>}</span>} />
      </div>
      {high && (
        <div className="px-4 pb-3">
          <Callout tone={veryHigh ? 'danger' : 'warn'} title="Concentrated supply">
            The ten largest wallets hold {bps(conc, 1)} of circulating supply. A few sellers can move the price sharply.
          </Callout>
        </div>
      )}
      {coin.holders.length ? (
        <div className="overflow-x-auto">
          <table className="data-table">
            <caption className="sr-only">Top holders, bonding-curve pool excluded</caption>
            <thead><tr><th scope="col">#</th><th scope="col">Wallet</th><th scope="col" className="r">Amount</th><th scope="col" className="w-[38%]">Share</th></tr></thead>
            <tbody>
              {coin.holders.map((h, i) => (
                <tr key={h.owner}>
                  <td className="num text-subtle">{i + 1}</td>
                  <td>
                    <CopyKey value={h.owner} />
                    {h.label && <Badge tone="neutral" className="ml-1.5">{h.label}</Badge>}
                  </td>
                  <td className="r num">{tokens(h.amount)}</td>
                  <td>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                        <div className="h-full rounded-full bg-iris/70" style={{ width: `${(h.shareBps / max) * 100}%` }} />
                      </div>
                      <span className="num w-14 text-right text-[12px] text-silver">{bps(h.shareBps)}</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-4 pb-4 text-xs text-muted">No holders besides the pool yet.</p>
      )}
      <p className="px-4 py-2.5 text-[10.5px] text-subtle">Bonding-curve pool excluded from holders and concentration.</p>
    </Card>
  );
}

// ---------- relationship ----------

function StatusText({ s }: { s: RelationshipStatus }) {
  return <>{RELATIONSHIP_COPY[s]?.label ?? s}</>;
}

export function RelationshipCard({ coin }: { coin: CoinDetail }) {
  const rel = coin.relationship;
  const history = [...coin.relationshipHistory].sort((a, b) => b.slot - a.slot);
  return (
    <Card id="relationship">
      <CardHeader eyebrow="Consent" title="Creator & human relationship" />
      <div className="space-y-3 px-4 pb-4">
        <div className="flex items-center gap-3">
          <Avatar seed={coin.human.avatarSeed} name={coin.human.displayName} size={40} />
          <div className="min-w-0">
            <Link href={`/humans/${coin.human.slug}`} className="block truncate text-[14px] font-medium hover:text-iris-strong">{coin.human.displayName}</Link>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="eyebrow !tracking-[0.08em]">Identity</span>
              <IdentityBadge status={coin.human.identityStatus} />
            </div>
          </div>
        </div>
        <div className={cx('rounded-md border px-3 py-2.5', rel.official ? 'border-iris/40 bg-iris-wash' : 'border-dashed border-line-strong bg-surface-2')}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="eyebrow !tracking-[0.08em]">Relationship of {coin.symbol}</span>
            <RelationshipBadge relationship={rel} />
          </div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-silver">{rel.disclosure}</p>
          <p className="mt-1 text-[11px] text-subtle">
            Since {dateTime(rel.since)}{rel.authorizationId && <> · authorization <span className="num">{shortKey(rel.authorizationId, 6)}</span></>}
          </p>
        </div>
        <p className="text-[11px] leading-relaxed text-muted">
          {IDENTITY_COPY[coin.human.identityStatus]?.disclosure} Identity status and token relationship are separate.
        </p>

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
          <dt className="text-subtle">Creator wallet</dt><dd className="text-right"><CopyKey value={coin.creatorWallet} /></dd>
          <dt className="text-subtle">Created</dt><dd className="text-right text-muted">{dateTime(coin.createdAt)}</dd>
          <dt className="text-subtle">Launch tx</dt><dd className="text-right"><CopyKey value={coin.createdSignature} chars={6} /></dd>
        </dl>

        <div>
          <div className="eyebrow mb-2 flex items-center gap-1.5"><History className="size-3" aria-hidden /> Relationship history</div>
          {history.length ? (
            <ol className="relative space-y-3 border-l border-line-strong pl-4">
              {history.map((h) => {
                const revoked = h.status === 'REVOKED' || h.status === 'EXPIRED';
                return (
                  <li key={h.signature} className="relative">
                    <span aria-hidden className={cx('absolute -left-[21px] top-1 size-2.5 rounded-full border-2 border-surface-1', revoked ? 'bg-down' : h.status === 'AUTHORIZED' || h.status === 'OFFICIAL_PARTNERSHIP' ? 'bg-iris' : 'bg-subtle')} />
                    <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                      {h.previous && <span className={cx('text-muted', revoked && 'line-through decoration-down/60')}><StatusText s={h.previous} /></span>}
                      {h.previous && <span className="text-subtle" aria-label="changed to">→</span>}
                      <RelationshipBadge status={h.status} explain={false} />
                    </div>
                    <div className="mt-0.5 text-[10.5px] text-subtle">
                      {dateTime(h.at)} · slot <span className="num">{h.slot.toLocaleString()}</span> · by <span className="num">{shortKey(h.setBy)}</span>
                      {h.authorizationId && <> · auth <span className="num">{shortKey(h.authorizationId, 5)}</span></>}
                    </div>
                    <CopyKey value={h.signature} chars={6} className="!text-[10.5px]" />
                  </li>
                );
              })}
            </ol>
          ) : <p className="text-xs text-muted">No relationship changes since launch.</p>}
        </div>

        <Link href="/docs#report" className="inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-down">
          <Flag className="size-3.5" aria-hidden /> Report this token (impersonation, unauthorized association…)
        </Link>
      </div>
    </Card>
  );
}

// ---------- risk disclosures ----------

const RISK_SEEN_KEY = 'kintra.risk.seen.v1';

/** Open on the first visit (never hidden by default the first time); remembered afterwards. */
export function RiskDisclosures({ items }: { items: string[] }) {
  const list = items.length ? items : [...RISK_DISCLOSURES];
  const [open, setOpen] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem(RISK_SEEN_KEY)) setOpen(false);
      else localStorage.setItem(RISK_SEEN_KEY, new Date().toISOString());
    } catch { /* storage unavailable: keep open */ }
  }, []);
  const id = useId();
  return (
    <Card>
      <h2>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left">
          <span className="flex items-center gap-2 text-[13.5px] font-semibold"><ShieldAlert className="size-4 text-warn" aria-hidden /> Risk disclosures <span className="num text-[11px] font-normal text-subtle">({list.length})</span></span>
          <ChevronDown className={cx('size-4 text-muted transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
      </h2>
      <div id={id} hidden={!open} className="px-4 pb-4">
        <ul className="space-y-2">
          {list.map((r) => (
            <li key={r} className="flex gap-2 text-[12px] leading-relaxed text-silver">
              <span aria-hidden className="mt-[7px] size-1 shrink-0 rounded-full bg-warn" />{r}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[10.5px] text-subtle">Localnet simulation: tokens have no real value. Nothing here is investment advice.</p>
      </div>
    </Card>
  );
}

