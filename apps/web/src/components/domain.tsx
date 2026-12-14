/**
 * Domain components shared by every page. Import from '@/components/domain'.
 * Avatar · TokenGlyph · IdentityBadge · RelationshipBadge · MarketStatusBadge · Metric ·
 * Freshness · SimulatedTag · HumanChip · CoinChip · WalletGate
 *
 * Consent rules encoded here (spec 09, 07 §4):
 *  - identity status and relationship status are ALWAYS separate badges;
 *  - each badge has an icon + text label (never colour alone) and a popover with the disclosure;
 *  - "official" styling is only reachable through RelationshipLabel.official === true.
 */
'use client';

import Link from 'next/link';
import {
  BadgeCheck, CircleDashed, CircleSlash, Clock, FlaskConical, GraduationCap, Handshake, Hourglass, PauseCircle,
  Radio, ShieldCheck, ShieldQuestion, TriangleAlert, Users, WifiOff,
} from 'lucide-react';
import { useId, type ReactNode } from 'react';
import {
  IDENTITY_COPY, METRICS, RELATIONSHIP_COPY, type HumanRef, type IdentityStatus, type MetricKey, type RelationshipLabel, type RelationshipStatus,
} from '@kintra/shared';
import { Badge, Button, cx, InfoPopover, type Tone } from './ui';
import { hashSeed, timeAgo } from '@/lib/format';
import { useRealtime } from '@/lib/realtime';
import { useWallet } from '@/lib/wallet';

// ---------- generative identity visuals (seed personas are fictional: no photographs) ----------

function palette(seed: string) {
  const h = hashSeed(seed);
  const hue = h % 360;
  const hue2 = (hue + 40 + ((h >> 9) % 80)) % 360;
  return { h, a: `oklch(0.62 0.13 ${hue})`, b: `oklch(0.36 0.09 ${hue2})`, c: `oklch(0.82 0.08 ${hue})` };
}

/** Editorial monogram portrait: layered orbits unique to the seed, initials in display serif. */
export function Avatar({ seed, name, size = 40, className, ring }: { seed: string; name: string; size?: number; className?: string; ring?: boolean }) {
  const { h, a, b, c } = palette(seed);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
  const id = `av-${h}-${useId().replace(/:/g, '')}`;
  const r1 = 28 + (h % 14), r2 = 16 + ((h >> 4) % 12);
  const ox = 30 + ((h >> 8) % 40), oy = 26 + ((h >> 12) % 40);
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={name} className={cx('shrink-0 rounded-full', ring && 'ring-1 ring-line-strong ring-offset-2 ring-offset-ink', className)}>
      <defs>
        <radialGradient id={id} cx={`${ox}%`} cy={`${oy}%`} r="85%"><stop offset="0" stopColor={a} /><stop offset="1" stopColor={b} /></radialGradient>
        <clipPath id={`${id}-c`}><circle cx="50" cy="50" r="50" /></clipPath>
      </defs>
      <g clipPath={`url(#${id}-c)`}>
        <rect width="100" height="100" fill={`url(#${id})`} />
        <circle cx={ox} cy={oy} r={r1} fill="none" stroke={c} strokeOpacity="0.35" strokeWidth="0.8" />
        <circle cx={100 - ox} cy={100 - oy} r={r2} fill="none" stroke={c} strokeOpacity="0.5" strokeWidth="0.8" />
        <circle cx={100 - ox} cy={oy} r={r1 + 16} fill="none" stroke="#000" strokeOpacity="0.18" strokeWidth="6" />
        <text x="50" y="52" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-display)" fontSize={initials.length > 1 ? 40 : 48} fill="#fff" fillOpacity="0.94">{initials}</text>
      </g>
    </svg>
  );
}

/** Community-coin glyph: rounded square so coins never read as people. */
export function TokenGlyph({ seed, symbol, size = 32, className }: { seed: string; symbol: string; size?: number; className?: string }) {
  const { h, a, b } = palette(seed);
  const id = `tg-${h}-${useId().replace(/:/g, '')}`;
  const rot = h % 180;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={symbol} className={cx('shrink-0 rounded-[26%]', className)}>
      <defs><linearGradient id={id} gradientTransform={`rotate(${rot} .5 .5)`}><stop offset="0" stopColor={b} /><stop offset="1" stopColor={a} /></linearGradient></defs>
      <rect width="100" height="100" fill={`url(#${id})`} />
      <path d={`M0 ${30 + (h % 40)} L100 ${10 + ((h >> 6) % 50)} L100 100 L0 100 Z`} fill="#000" fillOpacity="0.2" />
      <text x="50" y="53" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-mono)" fontWeight="600" fontSize={symbol.length > 3 ? 24 : 32} fill="#fff" fillOpacity="0.95">{symbol.slice(0, 4)}</text>
    </svg>
  );
}

// ---------- status badges ----------

const IDENTITY_UI: Record<IdentityStatus, { tone: Tone; icon: ReactNode; dashed?: boolean }> = {
  UNCLAIMED: { tone: 'neutral', icon: <CircleDashed />, dashed: true },
  CLAIM_REQUESTED: { tone: 'info', icon: <Hourglass /> },
  REVIEW_PENDING: { tone: 'info', icon: <Clock /> },
  IDENTITY_VERIFIED: { tone: 'silver', icon: <BadgeCheck /> },
  DISPUTED: { tone: 'warn', icon: <TriangleAlert /> },
  REJECTED: { tone: 'neutral', icon: <CircleSlash /> },
};

/** Who controls the profile. Says nothing about any token. */
export function IdentityBadge({ status, explain = true, className }: { status: IdentityStatus; explain?: boolean; className?: string }) {
  const ui = IDENTITY_UI[status];
  const copy = IDENTITY_COPY[status]!;
  return (
    <span className={cx('inline-flex items-center gap-1', className)}>
      <Badge tone={ui.tone} icon={ui.icon} dashed={ui.dashed}>{copy.label}</Badge>
      {explain && (
        <InfoPopover label={`About: ${copy.label}`}>
          <p className="mb-1 font-semibold text-fg">Identity · {copy.label}</p>
          <p>{copy.disclosure}</p>
          <p className="mt-2 text-subtle">Identity status is separate from each token&apos;s relationship label.</p>
        </InfoPopover>
      )}
    </span>
  );
}

const REL_UI: Record<RelationshipStatus, { tone: Tone; icon: ReactNode; dashed?: boolean }> = {
  COMMUNITY_ASSOCIATED: { tone: 'neutral', icon: <Users />, dashed: true },
  AUTHORIZATION_PENDING: { tone: 'info', icon: <Hourglass />, dashed: true },
  AUTHORIZED: { tone: 'iris', icon: <ShieldCheck /> },
  OFFICIAL_PARTNERSHIP: { tone: 'iris', icon: <Handshake /> },
  REVOKED: { tone: 'down', icon: <CircleSlash /> },
  EXPIRED: { tone: 'warn', icon: <Clock /> },
};

/** How a specific token relates to the human. Pass the full label so `official` and the disclosure travel together. */
export function RelationshipBadge({ relationship, status, explain = true, short, className }:
  { relationship?: RelationshipLabel; status?: RelationshipStatus; explain?: boolean; short?: boolean; className?: string }) {
  const s = relationship?.status ?? status ?? 'COMMUNITY_ASSOCIATED';
  const ui = REL_UI[s];
  const copy = RELATIONSHIP_COPY[s]!;
  // defensive: an "official" status without a live authorization is rendered as unofficial
  const downgraded = relationship && !relationship.official && (s === 'AUTHORIZED' || s === 'OFFICIAL_PARTNERSHIP');
  const shown = downgraded ? REL_UI.COMMUNITY_ASSOCIATED : ui;
  return (
    <span className={cx('inline-flex items-center gap-1', className)}>
      <Badge tone={shown.tone} icon={shown.icon} dashed={shown.dashed}>{downgraded ? 'Unverified authorization' : short ? copy.short : copy.label}</Badge>
      {explain && (
        <InfoPopover label={`About: ${copy.label}`}>
          <p className="mb-1 font-semibold text-fg">Relationship · {copy.label}</p>
          <p>{relationship?.disclosure ?? copy.disclosure}</p>
          {relationship?.authorizationId && <p className="num mt-2 text-[10px] text-subtle">authorization {relationship.authorizationId}</p>}
          {relationship && <p className="mt-1 text-subtle">Since {timeAgo(relationship.since)}</p>}
        </InfoPopover>
      )}
    </span>
  );
}

export function MarketStatusBadge({ status }: { status: 'BONDING' | 'GRADUATED' | 'PAUSED' }) {
  if (status === 'GRADUATED') return <Badge tone="up" icon={<GraduationCap />}>Graduated</Badge>;
  if (status === 'PAUSED') return <Badge tone="warn" icon={<PauseCircle />}>Paused</Badge>;
  return <Badge tone="neutral" icon={<Radio />}>Bonding</Badge>;
}

/** Marks numbers that come from simulated providers or the localnet activity simulator. */
export function SimulatedTag({ className, children = 'Simulated' }: { className?: string; children?: ReactNode }) {
  return <Badge tone="warn" dashed icon={<FlaskConical />} className={className}>{children}</Badge>;
}

// ---------- metric with mandatory definition ----------

/**
 * A labelled number. `metric` pulls label + definition/source/window from the shared registry,
 * so a metric cannot be rendered without its definition (spec 07 §3).
 */
export function Metric({ metric, label, value, sub, className, size = 'md', align = 'left' }:
  { metric?: MetricKey; label?: ReactNode; value: ReactNode; sub?: ReactNode; className?: string; size?: 'sm' | 'md' | 'lg'; align?: 'left' | 'right' }) {
  const def = metric ? METRICS[metric] : null;
  return (
    <div className={cx('min-w-0', align === 'right' && 'text-right', className)}>
      <div className={cx('eyebrow flex items-center gap-1', align === 'right' && 'justify-end')}>
        <span className="truncate">{label ?? def?.label}</span>
        {def && (
          <InfoPopover label={`Definition: ${def.label}`}>
            <p className="mb-1 font-semibold text-fg">{def.label}</p>
            <p>{def.definition}</p>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-subtle">
              <dt>Source</dt><dd className="text-muted">{def.source}</dd>
              <dt>Window</dt><dd className="text-muted">{def.window}</dd>
            </dl>
          </InfoPopover>
        )}
      </div>
      <div className={cx('num mt-1 truncate text-fg', size === 'lg' ? 'text-2xl' : size === 'sm' ? 'text-[13px]' : 'text-[17px]')}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-muted">{sub}</div>}
    </div>
  );
}

// ---------- freshness ----------

/** "Live · slot N" / "Delayed" / "Offline" + data age. Cached data is never presented as live (spec 08 §6). */
export function Freshness({ asOf, slot, stale, className }: { asOf?: string | null; slot?: number | null; stale?: boolean; className?: string }) {
  const rt = useRealtime();
  const offline = rt.state === 'offline';
  const delayed = !!stale || rt.state === 'connecting';
  const tone = offline ? 'text-down' : delayed ? 'text-warn' : 'text-up';
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-[11px] text-muted', className)} aria-live="polite">
      {offline ? <WifiOff className="size-3 text-down" aria-hidden /> : <span className={cx('size-1.5 rounded-full bg-current', tone, !delayed && 'animate-pulse-dot')} aria-hidden />}
      <span className={tone}>{offline ? 'Offline — showing last known data' : delayed ? 'Delayed' : 'Live'}</span>
      {slot != null && <span className="num text-subtle">slot {slot.toLocaleString()}</span>}
      {asOf && <span className="text-subtle">· {timeAgo(asOf)}</span>}
    </span>
  );
}

// ---------- chips ----------

export function HumanChip({ human, size = 24, showStatus, className }: { human: HumanRef; size?: number; showStatus?: boolean; className?: string }) {
  return (
    <Link href={`/humans/${human.slug}`} className={cx('group inline-flex min-w-0 items-center gap-2', className)}>
      <Avatar seed={human.avatarSeed} name={human.displayName} size={size} />
      <span className="truncate text-[13px] font-medium text-fg group-hover:text-iris-strong transition-colors">{human.displayName}</span>
      {human.identityStatus === 'IDENTITY_VERIFIED' && <BadgeCheck className="size-3.5 shrink-0 text-silver" aria-label="Identity verified" />}
      {showStatus && human.identityStatus !== 'IDENTITY_VERIFIED' && <ShieldQuestion className="size-3.5 shrink-0 text-subtle" aria-label={IDENTITY_COPY[human.identityStatus]!.label} />}
    </Link>
  );
}

export function CoinChip({ mint, symbol, name, imageSeed, size = 24, className }: { mint: string; symbol: string; name?: string; imageSeed: string; size?: number; className?: string }) {
  return (
    <Link href={`/coins/${mint}`} className={cx('group inline-flex min-w-0 items-center gap-2', className)}>
      <TokenGlyph seed={imageSeed} symbol={symbol} size={size} />
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium text-fg group-hover:text-iris-strong transition-colors">{name ?? symbol}</span>
        {name && <span className="num block text-[11px] text-subtle">{symbol}</span>}
      </span>
    </Link>
  );
}

/** Wrap wallet-only UI. Renders a connect (and optionally sign-in) prompt instead of children. */
export function WalletGate({ children, requireSession, title = 'Connect a wallet', hint }: { children: ReactNode; requireSession?: boolean; title?: string; hint?: string }) {
  const w = useWallet();
  if (!w.ready) return <div className="p-10 text-center text-sm text-muted">Loading wallet…</div>;
  if (!w.publicKey) {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
        <p className="display text-2xl">{title}</p>
        <p className="max-w-sm text-xs leading-relaxed text-muted">{hint ?? 'This is a localnet build: wallets are simulated and hold no real assets.'}</p>
        <Button variant="primary" onClick={w.openConnect}>Connect wallet</Button>
      </div>
    );
  }
  if (requireSession && !w.session) {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
        <p className="display text-2xl">Sign in to continue</p>
        <p className="max-w-sm text-xs leading-relaxed text-muted">Sign a one-time message to prove you control this wallet. It does not move funds or approve any transaction.</p>
        <Button variant="primary" onClick={() => void w.signIn()}>Sign in with wallet</Button>
      </div>
    );
  }
  return <>{children}</>;
}
