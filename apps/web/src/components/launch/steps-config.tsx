'use client';

import type { ReactNode } from 'react';
import { Ban, Dices, Layers, Lock, Plus, ShieldCheck, Trash2, Users } from 'lucide-react';
import {
  COIN_CURVE_BOUNDS, COIN_CURVE_PRESETS, FEATURE_FLAGS, FEE_SPLITS, GRADUATED_FEE_BPS, RELATIONSHIP_COPY, TOKEN_DECIMALS, TOKEN_TOTAL_SUPPLY,
  formatUnits, type AuthorizationView, type CoinCurvePreset, type HumanSummary, type LaunchQuote, type Studio,
} from '@kintra/shared';
import { IdentityBadge, MarketStatusBadge, Avatar, TokenGlyph, RelationshipBadge } from '@/components/domain';
import { Badge, Button, Callout, CopyKey, cx } from '@/components/ui';
import { amount, bps, dateOnly, decimalsOf, priceQuote, priceSol, sol, tokens } from '@/lib/format';
import { HumanSearch } from './human-search';
import { CostTable, IrreversibleList, LaunchSummary } from './launch-preview';
import { presetForm, randomSeed, type LaunchForm } from './model';

export type Errors = Record<string, string>;
export interface StepProps {
  form: LaunchForm;
  set: (patch: Partial<LaunchForm>) => void;
  errors: Errors;
  quote: LaunchQuote | null;
}

// ---------- small accessible field wrapper ----------

export function F({ id, label, hint, error, children }: { id: string; label: ReactNode; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      {children}
      {error ? <p id={`${id}-err`} role="alert" className="mt-1.5 text-[11px] text-down">{error}</p>
        : hint ? <p id={`${id}-hint`} className="mt-1.5 text-[11px] text-subtle">{hint}</p> : null}
    </div>
  );
}
const aria = (id: string, error?: string, hint?: boolean) => ({
  id,
  'aria-invalid': error ? true : undefined,
  'aria-describedby': error ? `${id}-err` : hint ? `${id}-hint` : undefined,
});

// ---------- authorization helpers ----------

export function liveAuthorizations(studio: Studio | undefined, slug: string, predictedMint: string | null): AuthorizationView[] {
  if (!studio || !slug) return [];
  const now = Date.now();
  return studio.authorizationsReceived.filter((a) =>
    a.humanSlug === slug && a.scope === 'TOKEN_ASSOCIATION' && a.status === 'ACTIVE' && !a.revokedAt
    && (!a.expiresAt || Date.parse(a.expiresAt) > now)
    && (a.mint === null || a.mint === predictedMint));
}

export function marketBlock(h: HumanSummary): string | null {
  if (!h.market || !h.mint) return 'No human market yet — community coins are quoted in the human token, so the human market must exist first.';
  if (h.market.status === 'PAUSED') return 'The human market is paused by the operator; launches are blocked until it resumes.';
  return null;
}

// ---------- 1. Human & relationship ----------

export function StepHuman({ form, set, errors, quote, human, studio, signedIn, onSignIn, wallet }: StepProps & {
  human: HumanSummary | null; studio: Studio | undefined; signedIn: boolean; onSignIn: () => void; wallet: string | null;
}) {
  const auths = liveAuthorizations(studio, form.humanSlug, quote?.mint ?? null);
  const disputed = human?.identityStatus === 'DISPUTED';
  const notVerified = human && human.identityStatus !== 'IDENTITY_VERIFIED';
  const authorizedBlock = !human ? 'Select a human first.'
    : disputed ? 'Identity is disputed: authorized launches are blocked until the dispute is resolved.'
    : notVerified ? 'Only a verified profile authority can grant authorizations; this profile is not verified.'
    : !signedIn ? 'Sign in so we can check the authorizations your wallet holds.'
    : auths.length === 0 ? 'Your wallet holds no live TOKEN_ASSOCIATION authorization from this human.'
    : null;
  const disclosure = quote?.relationship && form.relationship === 'COMMUNITY_ASSOCIATED' ? quote.relationship.disclosure : RELATIONSHIP_COPY.COMMUNITY_ASSOCIATED!.disclosure;

  return (
    <div className="space-y-6">
      {human ? (
        <div className="panel-raised flex flex-wrap items-center gap-3 p-3">
          <Avatar seed={human.avatarSeed} name={human.displayName} size={44} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-semibold">{human.displayName}</span>
              {human.symbol && <span className="num text-xs text-subtle">{human.symbol}</span>}
              {human.market && <MarketStatusBadge status={human.market.status} />}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <IdentityBadge status={human.identityStatus} />
              <span className="text-[11px] text-subtle">Identity verification is not an endorsement of any coin.</span>
            </div>
            {marketBlock(human) && <p role="alert" className="mt-1.5 text-[11px] text-warn">{marketBlock(human)}</p>}
          </div>
          <Button size="sm" variant="ghost" onClick={() => set({ humanSlug: '', authorizationId: null, disclosureAccepted: false })}>Change human</Button>
        </div>
      ) : (
        <div>
          <HumanSearch
            inputId="lf-human-search"
            label="Which human is this coin about?"
            selected={form.humanSlug}
            invalid={!!errors.humanSlug}
            onSelect={(h) => set({ humanSlug: h.slug, authorizationId: null, disclosureAccepted: false, relationship: 'COMMUNITY_ASSOCIATED' })}
            blockedReason={marketBlock}
            describe={(h) => h.market ? <MarketStatusBadge status={h.market.status} /> : <Badge tone="neutral" dashed>No market</Badge>}
          />
          {errors.humanSlug && <p role="alert" className="mt-1.5 text-[11px] text-down">{errors.humanSlug}</p>}
        </div>
      )}

      <fieldset>
        <legend className="label">Relationship to the human</legend>
        <div className="grid gap-2 md:grid-cols-2">
          <RelOption
            id="lf-relationship"
            checked={form.relationship === 'COMMUNITY_ASSOCIATED'}
            onChange={() => set({ relationship: 'COMMUNITY_ASSOCIATED', authorizationId: null })}
            icon={<Users className="size-4" />}
            title="Community · unofficial"
            body="Anyone may launch. The coin is publicly labelled unofficial and the person has not endorsed it."
          />
          <RelOption
            id="lf-relationship-authorized"
            checked={form.relationship === 'AUTHORIZED'}
            disabled={!!authorizedBlock}
            onChange={() => set({ relationship: 'AUTHORIZED', authorizationId: auths[0]?.id ?? null, disclosureAccepted: false })}
            icon={<ShieldCheck className="size-4" />}
            title="Authorized"
            body="Requires a live, scoped TOKEN_ASSOCIATION authorization granted to your wallet by the verified authority."
            blocked={authorizedBlock}
          />
        </div>
        {errors.relationship && <p role="alert" className="mt-1.5 text-[11px] text-down">{errors.relationship}</p>}
      </fieldset>

      {authorizedBlock && human && !disputed && !notVerified && (
        <div className="rounded-md border border-line bg-surface-2 p-3 text-xs leading-relaxed text-muted">
          <p className="mb-1 font-medium text-silver">How to get an authorization</p>
          {!signedIn ? (
            <Button size="sm" onClick={onSignIn}>Sign in to check</Button>
          ) : (
            <ol className="list-decimal space-y-1 pl-4">
              <li>Ask {human.displayName}&apos;s verified authority to grant your wallet {wallet && <CopyKey value={wallet} />} a <span className="num">TOKEN_ASSOCIATION</span> authorization from their Creator Studio.</li>
              <li>Or launch now as Community · unofficial and request association from the coin page later — the authority can approve it, which upgrades the label on-chain.</li>
            </ol>
          )}
        </div>
      )}

      {form.relationship === 'COMMUNITY_ASSOCIATED' && (
        <div className="rounded-md border border-line-strong bg-surface-2 p-3">
          <div className="eyebrow mb-1.5">Public disclosure shown next to this coin everywhere</div>
          <blockquote className="border-l-2 border-line-strong pl-3 text-[13px] text-fg">“{disclosure}”</blockquote>
          <label className="mt-3 flex items-start gap-2 text-[12.5px] text-silver">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--color-iris)]"
              checked={form.disclosureAccepted}
              onChange={(e) => set({ disclosureAccepted: e.target.checked })}
              {...aria('lf-disclosureAccepted', errors.disclosureAccepted)}
            />
            <span>I understand this coin is unofficial, that {human?.displayName ?? 'the person'} has not authorized or endorsed it, and that this disclosure will be displayed publicly and cannot be removed by me.</span>
          </label>
          {errors.disclosureAccepted && <p id="lf-disclosureAccepted-err" role="alert" className="mt-1.5 text-[11px] text-down">{errors.disclosureAccepted}</p>}
        </div>
      )}

      {form.relationship === 'AUTHORIZED' && auths.length > 0 && (
        <F id="lf-authorizationId" label="Authorization to use" error={errors.authorizationId} hint="Only live TOKEN_ASSOCIATION grants to your wallet are listed.">
          <select className="input" value={form.authorizationId ?? ''} onChange={(e) => set({ authorizationId: e.target.value || null })} {...aria('lf-authorizationId', errors.authorizationId, true)}>
            {auths.map((a) => (
              <option key={a.id} value={a.id}>{a.id} · {a.mint ? `token ${a.mintSymbol ?? a.mint}` : 'any token'} · {a.expiresAt ? `expires ${dateOnly(a.expiresAt)}` : 'no expiry'}</option>
            ))}
          </select>
        </F>
      )}
      {form.relationship === 'AUTHORIZED' && errors.authorizationId && auths.length === 0 && <p role="alert" className="text-[11px] text-down">{errors.authorizationId}</p>}
    </div>
  );
}

function RelOption({ id, checked, disabled, onChange, icon, title, body, blocked }: {
  id: string; checked: boolean; disabled?: boolean; onChange: () => void; icon: ReactNode; title: string; body: string; blocked?: string | null;
}) {
  return (
    <label htmlFor={id} className={cx('flex cursor-pointer gap-3 rounded-md border p-3 transition-colors',
      checked ? 'border-iris/60 bg-iris-wash' : 'border-line hover:border-line-strong', disabled && 'cursor-not-allowed opacity-60')}>
      <input id={id} type="radio" name="lf-relationship" className="mt-1 accent-[var(--color-iris)]" checked={checked} disabled={disabled} onChange={onChange}
        aria-describedby={`${id}-desc`} />
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-[13px] font-medium text-fg">{icon}{title}</span>
        <span id={`${id}-desc`} className="mt-1 block text-[11.5px] leading-relaxed text-muted">
          {body}
          {blocked && <span className="mt-1 block text-warn">{blocked}</span>}
        </span>
      </span>
    </label>
  );
}

// ---------- 2. Identity & metadata ----------

export function StepIdentity({ form, set, errors }: StepProps) {
  const setLink = (i: number, patch: Partial<{ label: string; url: string }>) =>
    set({ links: form.links.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
        <F id="lf-name" label="Token name" error={errors.name} hint="1–40 characters. Shown on the coin page and in search.">
          <input className="input" maxLength={40} value={form.name} onChange={(e) => set({ name: e.target.value })} {...aria('lf-name', errors.name, true)} />
        </F>
        <F id="lf-symbol" label="Symbol" error={errors.symbol} hint="2–10 uppercase letters or digits.">
          <input className="input num uppercase" maxLength={10} value={form.symbol} autoCapitalize="characters" spellCheck={false}
            onChange={(e) => set({ symbol: e.target.value.toUpperCase().replace(/\s/g, '') })} {...aria('lf-symbol', errors.symbol, true)} />
        </F>
      </div>
      <F id="lf-description" label="Description" error={errors.description} hint={`${form.description.length}/600 · Describe the community. Do not imply the person endorses it unless it is authorized.`}>
        <textarea className="input min-h-24 resize-y" maxLength={600} value={form.description} onChange={(e) => set({ description: e.target.value })} {...aria('lf-description', errors.description, true)} />
      </F>

      <div>
        <span className="label" id="lf-imageSeed-label">Generative glyph</span>
        <div className="flex items-center gap-3">
          <TokenGlyph seed={form.imageSeed} symbol={form.symbol || 'SYM'} size={56} />
          <div className="space-y-1">
            <Button id="lf-imageSeed" size="sm" onClick={() => set({ imageSeed: randomSeed() })} aria-describedby="lf-imageSeed-label">
              <Dices className="size-3.5" aria-hidden /> Shuffle
            </Button>
            <p className="num text-[10.5px] text-subtle">seed {form.imageSeed}</p>
          </div>
        </div>
        <p className="mt-1.5 text-[11px] text-subtle">Coins use generated glyphs, never photographs, so a coin cannot pass itself off as the person.</p>
        {errors.imageSeed && <p role="alert" className="mt-1 text-[11px] text-down">{errors.imageSeed}</p>}
      </div>

      <fieldset>
        <legend className="label">Links <span className="text-subtle">(optional, up to 5)</span></legend>
        <div className="space-y-2">
          {form.links.map((l, i) => {
            const eL = errors[`links.${i}.label`], eU = errors[`links.${i}.url`];
            return (
              <div key={i} className="grid grid-cols-[120px_1fr_auto] items-start gap-2">
                <div>
                  <label htmlFor={`lf-link-${i}-label`} className="sr-only">Link {i + 1} label</label>
                  <input className="input" placeholder="Label" maxLength={30} value={l.label} onChange={(e) => setLink(i, { label: e.target.value })} {...aria(`lf-link-${i}-label`, eL)} />
                  {eL && <p id={`lf-link-${i}-label-err`} role="alert" className="mt-1 text-[11px] text-down">{eL}</p>}
                </div>
                <div>
                  <label htmlFor={`lf-link-${i}-url`} className="sr-only">Link {i + 1} URL</label>
                  <input className="input" placeholder="https://" inputMode="url" value={l.url} onChange={(e) => setLink(i, { url: e.target.value })} {...aria(`lf-link-${i}-url`, eU)} />
                  {eU && <p id={`lf-link-${i}-url-err`} role="alert" className="mt-1 text-[11px] text-down">{eU}</p>}
                </div>
                <Button size="md" variant="ghost" aria-label={`Remove link ${i + 1}`} onClick={() => set({ links: form.links.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>
              </div>
            );
          })}
        </div>
        {form.links.length < 5 && (
          <Button size="sm" className="mt-2" onClick={() => set({ links: [...form.links, { label: '', url: '' }] })}><Plus className="size-3.5" aria-hidden /> Add link</Button>
        )}
        {errors.links && <p role="alert" className="mt-1 text-[11px] text-down">{errors.links}</p>}
      </fieldset>
    </div>
  );
}

// ---------- 3. Supply ----------

export function StepSupply() {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Total supply" value={tokens(TOKEN_TOTAL_SUPPLY, { compact: false })} sub="Fixed. Minted once at launch." />
        <Stat label="Bonding curve" value="100%" sub="All tokens are sold by the curve." />
        <Stat label="Team / creator allocation" value="0%" sub="None. Not configurable." />
      </div>
      <div className="h-3 overflow-hidden rounded-full bg-surface-4" role="img" aria-label="Allocation: 100% bonding curve">
        <div className="h-full w-full rounded-full bg-iris/70" />
      </div>
      <Callout tone="info" title="Why there is no team allocation">
        Every token starts in the bonding curve, so the creator buys at the same price as everyone else. A pre-allocated
        supply would let a launcher sell into early buyers. You can make an optional creator first buy on the Preview step —
        it is a normal, visible trade inside the same atomic launch transaction.
      </Callout>
      <p className="flex items-center gap-1.5 text-[11px] text-subtle"><Lock className="size-3" aria-hidden /> Supply and decimals ({TOKEN_DECIMALS}) are fixed by the protocol and cannot be changed after launch.</p>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="panel-raised p-3">
      <div className="eyebrow">{label}</div>
      <div className="num mt-1 text-[17px]">{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-muted">{sub}</div>}
    </div>
  );
}

// ---------- 4. Curve ----------

export function StepCurve({ form, set, errors, quote, humanSymbol }: StepProps & { humanSymbol: string }) {
  const c = quote?.curve ?? null;
  const presets = Object.keys(COIN_CURVE_PRESETS) as CoinCurvePreset[];
  const minV = formatUnits(COIN_CURVE_BOUNDS.minVirtualQuoteReserve, TOKEN_DECIMALS);
  const maxV = formatUnits(COIN_CURVE_BOUNDS.maxVirtualQuoteReserve, TOKEN_DECIMALS);
  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="label">Curve preset <span className="text-subtle">· denominated in {humanSymbol}</span></legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {presets.map((p, i) => {
            const pr = COIN_CURVE_PRESETS[p];
            const on = form.preset === p;
            return (
              <label key={p} htmlFor={i === 0 ? 'lf-preset' : `lf-preset-${p}`} className={cx('cursor-pointer rounded-md border p-3 transition-colors', on ? 'border-iris/60 bg-iris-wash' : 'border-line hover:border-line-strong')}>
                <span className="flex items-center gap-2">
                  <input id={i === 0 ? 'lf-preset' : `lf-preset-${p}`} type="radio" name="lf-preset" checked={on} onChange={() => set(presetForm(p))} className="accent-[var(--color-iris)]" />
                  <span className="text-[13px] font-medium">{pr.label}</span>
                </span>
                <span className="num mt-2 block text-[11px] text-muted">virtual {tokens(pr.virtualQuoteReserve)} · grad {tokens(pr.graduationThreshold)}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <details open={form.preset === 'custom' || !!errors['curve.virtualQuoteReserve'] || !!errors['curve.graduationThreshold']} className="rounded-md border border-line">
        <summary className="cursor-pointer px-3 py-2 text-[12.5px] font-medium text-silver">Advanced {form.preset === 'custom' && <Badge tone="iris" className="ml-1">Custom</Badge>}</summary>
        <div className="grid gap-4 border-t border-line p-3 sm:grid-cols-2">
          <F id="lf-vqr" label={`Virtual reserve (${humanSymbol})`} error={errors['curve.virtualQuoteReserve']} hint={`Between ${minV} and ${maxV}. Sets the starting price; it is not real liquidity.`}>
            <input className="input num" inputMode="decimal" value={form.virtualReserve} onChange={(e) => set({ virtualReserve: e.target.value.replace(/[^\d.]/g, ''), preset: 'custom' })} {...aria('lf-vqr', errors['curve.virtualQuoteReserve'], true)} />
          </F>
          <F id="lf-threshold" label={`Graduation threshold (${humanSymbol})`} error={errors['curve.graduationThreshold']} hint={`${COIN_CURVE_BOUNDS.minThresholdMultiple}×–${COIN_CURVE_BOUNDS.maxThresholdMultiple}× the virtual reserve. Real ${humanSymbol} raised before the pool graduates.`}>
            <input className="input num" inputMode="decimal" value={form.graduationThreshold} onChange={(e) => set({ graduationThreshold: e.target.value.replace(/[^\d.]/g, ''), preset: 'custom' })} {...aria('lf-threshold', errors['curve.graduationThreshold'], true)} />
          </F>
        </div>
      </details>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Initial price" value={c ? `${priceSol(c.initialPriceLamportsX18)} SOL` : '—'} sub={c ? `${priceQuote(c.initialPriceX18)} ${c.quoteSymbol}` : 'from launch quote'} />
        <Stat label="Initial market cap" value={c ? `${sol(c.initialMarketCapLamports)} SOL` : '—'} sub="Spot price × total supply" />
        <Stat label="Graduation target" value={c ? `${tokens(c.graduationThreshold)} ${c.quoteSymbol}` : '—'} sub={c ? `≈ ${sol(c.graduationLamportsEquivalent)} SOL at today's human price` : undefined} />
        <Stat label="Virtual reserve" value={c ? `${tokens(c.virtualQuoteReserve)} ${c.quoteSymbol}` : '—'} sub="Pricing only — not withdrawable" />
      </div>
      <p className="text-[11px] leading-relaxed text-subtle">SOL figures compose the coin curve with the current {humanSymbol}/SOL market price and move with it. Curve parameters are locked at launch.</p>
    </div>
  );
}

// ---------- 5. Fees ----------

export function StepFees({ form, set, errors, quote }: StepProps) {
  const pre = quote?.feeSplit?.length ? quote.feeSplit : FEE_SPLITS.COMMUNITY_BONDING.map((s) => ({ ...s, recipient: null, note: '' }));
  const gradBps = quote?.graduatedFeeBps ?? GRADUATED_FEE_BPS;
  const post = quote?.graduatedFeeSplit?.length ? quote.graduatedFeeSplit : FEE_SPLITS.GRADUATED.map((s) => ({ ...s, recipient: null, note: '' }));
  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="label">Trade fee during bonding</legend>
        <div className="flex flex-wrap gap-2">
          {COIN_CURVE_BOUNDS.allowedFeeBps.map((b, i) => (
            <label key={b} htmlFor={i === 0 ? 'lf-fee' : `lf-fee-${b}`} className={cx('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2', form.feeBps === b ? 'border-iris/60 bg-iris-wash' : 'border-line hover:border-line-strong')}>
              <input id={i === 0 ? 'lf-fee' : `lf-fee-${b}`} type="radio" name="lf-fee" checked={form.feeBps === b} onChange={() => set({ feeBps: b })} className="accent-[var(--color-iris)]" aria-invalid={errors['curve.feeBps'] ? true : undefined} />
              <span className="num text-[13px]">{bps(b)}</span>
            </label>
          ))}
        </div>
        {errors['curve.feeBps'] && <p role="alert" className="mt-1.5 text-[11px] text-down">{errors['curve.feeBps']}</p>}
        <p className="mt-1.5 text-[11px] text-subtle">Charged in {quote?.curve?.quoteSymbol ?? 'the human token'} on each trade. Only these levels are allowed on this cluster.</p>
      </fieldset>

      <div className="grid gap-4 lg:grid-cols-2">
        <SplitTable title={`Bonding · ${bps(form.feeBps)} per trade`} feeBps={form.feeBps} rows={pre} />
        <SplitTable title={`After graduation · ${bps(gradBps)} per trade`} feeBps={gradBps} rows={post} />
      </div>
      {!quote && <p className="text-[11px] text-subtle">Recipients resolve once the launch quote validates your configuration.</p>}
      <Callout tone="info">The split is fixed by the published distribution configuration (localnet defaults, versioned). The HUMAN share accrues to a vault only the verified profile authority can claim — it is not paid to anyone else in the meantime.</Callout>
    </div>
  );
}

function SplitTable({ title, feeBps, rows }: { title: string; feeBps: number; rows: { role: string; bps: number; recipient: string | null; note: string }[] }) {
  return (
    <div className="panel-raised overflow-hidden">
      <div className="border-b border-line px-3 py-2 text-[12.5px] font-medium">{title}</div>
      <table className="data-table">
        <thead><tr><th>Role</th><th className="r">Share</th><th className="r">Of trade</th><th>Recipient</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.role}>
              <td className="text-[12px]">{r.role.toLowerCase()}</td>
              <td className="r num text-[12px]">{bps(r.bps)}</td>
              <td className="r num text-[12px]">{bps((feeBps * r.bps) / 10_000, 3)}</td>
              <td className="text-[11px] text-muted">
                <span className="num break-all">{r.recipient ?? '—'}</span>
                {r.note && <span className="block text-subtle">{r.note}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- 6. Community allocation (feature-flagged off) ----------

export function StepAllocation() {
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3 rounded-md border border-dashed border-line-strong bg-surface-2 p-4" aria-disabled="true">
        <Ban className="mt-0.5 size-5 shrink-0 text-subtle" aria-hidden />
        <div>
          <p className="text-[13px] font-medium text-silver">{FEATURE_FLAGS.communityAllocation ? 'Community allocation' : 'Not available: requires legal review and an audited escrow (spec 11 §5)'}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Contribution windows, caps, vesting and refunds need a reviewed legal structure and an audited escrow program before
            they can be offered. This launch will not include any allocation and nothing about it is marketed as a return.
          </p>
        </div>
      </div>
      <p className="flex items-center gap-1.5 text-[11px] text-subtle"><Layers className="size-3" aria-hidden /> Continue — this step has no settings.</p>
    </div>
  );
}

// ---------- 7. Preview ----------

export function StepPreview({ form, set, errors, quote, human, lamportsBalance, otherIssues }: StepProps & {
  human: HumanSummary | null; lamportsBalance: string | null; otherIssues: string[];
}) {
  const ib = quote?.initialBuy ?? null;
  const short = quote && lamportsBalance !== null && BigInt(lamportsBalance) < BigInt(quote.costs.totalLamports);
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <F id="lf-initialBuyLamports" label="Creator initial buy (SOL, optional)" error={errors.initialBuyLamports} hint="Routed SOL → human token → coin inside the launch transaction.">
          <input className="input num" inputMode="decimal" placeholder="0" value={form.initialBuySol} onChange={(e) => set({ initialBuySol: e.target.value.replace(/[^\d.]/g, '') })} {...aria('lf-initialBuyLamports', errors.initialBuyLamports, true)} />
        </F>
        <F id="lf-slippageBps" label="Slippage tolerance (initial buy)" error={errors.slippageBps}>
          <select className="input" value={form.slippageBps} onChange={(e) => set({ slippageBps: Number(e.target.value) })} {...aria('lf-slippageBps', errors.slippageBps)}>
            {[50, 100, 200, 500].map((b) => <option key={b} value={b}>{bps(b)}</option>)}
          </select>
        </F>
      </div>

      {ib && (
        <div className="panel-raised p-3">
          <div className="eyebrow mb-2">Initial buy quote · {ib.routeLegs.length} legs</div>
          <ol className="space-y-1.5">
            {ib.routeLegs.map((l) => (
              <li key={l.legIndex} className="grid grid-cols-[auto_1fr_auto] items-center gap-2 text-[12px]">
                <span className="num text-subtle">{l.legIndex + 1}</span>
                <span className="num">{amount(l.amountIn, decimalsOf(l.inputMint), { maxFrac: 6 })} {l.inputSymbol} → {amount(l.amountOut, decimalsOf(l.outputMint), { maxFrac: 6 })} {l.outputSymbol}</span>
                <span className="num text-[11px] text-muted">fee {amount(l.fee, decimalsOf(l.feeMint), { maxFrac: 6 })} {l.feeSymbol} · impact {bps(l.priceImpactBps)}</span>
              </li>
            ))}
          </ol>
          <dl className="mt-2 grid grid-cols-2 gap-2 border-t border-line pt-2 text-[12px]">
            <div><dt className="text-subtle">Expected</dt><dd className="num">{amount(ib.expectedOutput, ib.outputDecimals)} {ib.outputSymbol}</dd></div>
            <div><dt className="text-subtle">Minimum (after slippage)</dt><dd className="num">{amount(ib.minimumOutput, ib.outputDecimals)} {ib.outputSymbol}</dd></div>
          </dl>
          {ib.warnings.map((w) => <p key={w.code} className={cx('mt-1.5 text-[11px]', w.severity === 'danger' ? 'text-down' : w.severity === 'warn' ? 'text-warn' : 'text-muted')}>{w.message}</p>)}
        </div>
      )}

      {quote ? <LaunchSummary form={form} human={human} quote={quote} /> : <p className="text-xs text-muted">Waiting for a valid launch quote…</p>}

      {quote?.warnings.map((w) => <Callout key={w.code} tone={w.severity === 'danger' ? 'danger' : w.severity === 'warn' ? 'warn' : 'info'}>{w.message}</Callout>)}
      {short && <Callout tone="danger" title="Insufficient SOL">Your wallet holds {sol(lamportsBalance!)} SOL but this launch needs {sol(quote!.costs.totalLamports, { maxFrac: 9 })} SOL. Use the localnet faucet or lower the initial buy.</Callout>}
      {otherIssues.length > 0 && (
        <div role="alert" className="rounded-md border border-down/30 bg-down-wash p-3 text-xs text-down">
          <p className="font-semibold">Fix before launching</p>
          <ul className="mt-1 list-disc pl-4">{otherIssues.map((m) => <li key={m}>{m}</li>)}</ul>
        </div>
      )}
      {quote?.relationship && <p className="text-[11px] text-subtle">Public label: <RelationshipBadge relationship={quote.relationship} explain={false} /></p>}
    </div>
  );
}

export { CostTable, IrreversibleList };
