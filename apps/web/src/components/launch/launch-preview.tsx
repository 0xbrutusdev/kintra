'use client';

import { Lock, Users } from 'lucide-react';
import { RELATIONSHIP_COPY, TOKEN_TOTAL_SUPPLY, type HumanSummary, type LaunchQuote } from '@kintra/shared';
import { Avatar, IdentityBadge, RelationshipBadge, TokenGlyph } from '@/components/domain';
import { Badge, cx } from '@/components/ui';
import { bps, priceQuote, priceSol, shortKey, sol, tokens } from '@/lib/format';
import type { LaunchForm } from './model';

/** The relationship label exactly as it will render publicly. Never official unless the server says so. */
export function PublicRelationship({ form, quote }: { form: LaunchForm; quote: LaunchQuote | null }) {
  const rel = quote?.relationship ?? null;
  if (rel) {
    return (
      <div>
        <RelationshipBadge relationship={rel} />
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted">{rel.disclosure}</p>
      </div>
    );
  }
  if (form.relationship === 'COMMUNITY_ASSOCIATED') {
    return (
      <div>
        <RelationshipBadge status="COMMUNITY_ASSOCIATED" />
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted">{RELATIONSHIP_COPY.COMMUNITY_ASSOCIATED!.disclosure}</p>
      </div>
    );
  }
  return (
    <div>
      <Badge tone="neutral" dashed icon={<Users />}>Authorization not yet validated</Badge>
      <p className="mt-1.5 text-[11px] leading-relaxed text-muted">Shown as unofficial until the server confirms a live, scoped authorization for your wallet.</p>
    </div>
  );
}

export function PreviewCard({ form, human, quote, className }: { form: LaunchForm; human: HumanSummary | null; quote: LaunchQuote | null; className?: string }) {
  const symbol = form.symbol || 'SYMBOL';
  const curve = quote?.curve ?? null;
  return (
    <section aria-label="Live coin preview" className={cx('panel overflow-hidden', className)}>
      <div className="grid-faint border-b border-line px-4 py-3">
        <div className="eyebrow">Live preview · as it will appear publicly</div>
      </div>
      <div className="space-y-4 p-4">
        <div className="flex items-center gap-3">
          <TokenGlyph seed={form.imageSeed || 'seed'} symbol={symbol} size={56} />
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold text-fg">{form.name || <span className="text-subtle">Untitled coin</span>}</p>
            <p className="num text-xs text-muted">{symbol}</p>
          </div>
        </div>

        {human ? (
          <div className="rounded-md border border-line bg-surface-2 p-3">
            <div className="eyebrow mb-2">Linked human</div>
            <div className="flex items-center gap-2">
              <Avatar seed={human.avatarSeed} name={human.displayName} size={28} />
              <span className="truncate text-[13px] font-medium">{human.displayName}</span>
              {human.symbol && <span className="num text-[11px] text-subtle">{human.symbol}</span>}
            </div>
            <div className="mt-2 space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] text-subtle">Identity</span>
                <IdentityBadge status={human.identityStatus} />
              </div>
              <div>
                <span className="mb-1 block text-[10.5px] text-subtle">Relationship of this coin</span>
                <PublicRelationship form={form} quote={quote} />
              </div>
            </div>
          </div>
        ) : (
          <p className="rounded-md border border-dashed border-line-strong p-3 text-xs text-muted">Select a human to see how the relationship label will appear.</p>
        )}

        {form.description && <p className="line-clamp-4 text-xs leading-relaxed text-silver">{form.description}</p>}

        <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-[12px]">
          <div><dt className="eyebrow">Supply</dt><dd className="num mt-0.5">{tokens(TOKEN_TOTAL_SUPPLY)}</dd></div>
          <div><dt className="eyebrow">Trade fee</dt><dd className="num mt-0.5">{bps(form.feeBps)}</dd></div>
          <div><dt className="eyebrow">Initial price</dt><dd className="num mt-0.5">{curve ? `${priceSol(curve.initialPriceLamportsX18)} SOL` : '—'}</dd></div>
          <div><dt className="eyebrow">Initial mcap</dt><dd className="num mt-0.5">{curve ? `${sol(curve.initialMarketCapLamports)} SOL` : '—'}</dd></div>
          <div><dt className="eyebrow">Graduates at</dt><dd className="num mt-0.5">{curve ? `${tokens(curve.graduationThreshold)} ${curve.quoteSymbol}` : '—'}</dd></div>
          <div><dt className="eyebrow">Predicted mint</dt><dd className="num mt-0.5" title={quote?.mint ?? undefined}>{quote?.mint ? shortKey(quote.mint, 5) : '—'}</dd></div>
        </dl>
      </div>
    </section>
  );
}

/** Everything that matters before signature: used on Preview, Sign and inside the tx review dialog. */
export function LaunchSummary({ form, human, quote, compact }: { form: LaunchForm; human: HumanSummary | null; quote: LaunchQuote; compact?: boolean }) {
  const c = quote.curve;
  return (
    <div className="space-y-3 text-[12.5px]">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
        <dt className="text-subtle">Coin</dt><dd className="num">{form.name} · {form.symbol}</dd>
        <dt className="text-subtle">Human</dt><dd>{human?.displayName ?? form.humanSlug}</dd>
        <dt className="text-subtle">Relationship</dt><dd>{quote.relationship ? <RelationshipBadge relationship={quote.relationship} explain={!compact} /> : '—'}</dd>
        {c && (<>
          <dt className="text-subtle">Curve</dt>
          <dd className="num">virtual {tokens(c.virtualQuoteReserve, { compact: false })} {c.quoteSymbol} · graduates at {tokens(c.graduationThreshold, { compact: false })} {c.quoteSymbol}</dd>
          <dt className="text-subtle">Initial price</dt>
          <dd className="num">{priceSol(c.initialPriceLamportsX18)} SOL · {priceQuote(c.initialPriceX18)} {c.quoteSymbol}</dd>
        </>)}
        <dt className="text-subtle">Trade fee</dt><dd className="num">{bps(form.feeBps)} bonding · {bps(quote.graduatedFeeBps)} after graduation</dd>
        {quote.mint && (<><dt className="text-subtle">Mint</dt><dd className="num break-all">{quote.mint}</dd></>)}
        {quote.poolAddress && (<><dt className="text-subtle">Pool</dt><dd className="num break-all">{quote.poolAddress}</dd></>)}
      </dl>

      <CostTable quote={quote} />

      {quote.irreversible.length > 0 && <IrreversibleList items={quote.irreversible} />}
    </div>
  );
}

export function CostTable({ quote }: { quote: LaunchQuote }) {
  return (
    <div className="rounded-md border border-line bg-surface-2 px-3 py-2.5">
      <div className="eyebrow mb-1.5">Costs</div>
      <dl className="space-y-1 text-[12.5px]">
        <div className="flex justify-between"><dt className="text-muted">Network fee (estimate)</dt><dd className="num">{sol(quote.costs.networkFeeLamports, { maxFrac: 6 })} SOL</dd></div>
        <div className="flex justify-between"><dt className="text-muted">Creator initial buy</dt><dd className="num">{sol(quote.costs.initialBuyLamports, { maxFrac: 9 })} SOL</dd></div>
        <div className="flex justify-between border-t border-line pt-1 font-medium"><dt>Total</dt><dd className="num">{sol(quote.costs.totalLamports, { maxFrac: 9 })} SOL</dd></div>
      </dl>
      <p className="mt-1.5 text-[10.5px] text-subtle">No platform launch fee. Trading fees apply only to trades and are split as shown in Fees.</p>
    </div>
  );
}

export function IrreversibleList({ items }: { items: string[] }) {
  return (
    <div className="rounded-md border border-warn/30 bg-warn-wash px-3 py-2.5">
      <div className="eyebrow mb-1.5 flex items-center gap-1.5 text-warn"><Lock className="size-3" aria-hidden /> Cannot be changed after signature</div>
      <ul className="space-y-1">
        {items.map((s) => (
          <li key={s} className="flex items-start gap-2 text-[12.5px] text-silver">
            <Lock className="mt-0.5 size-3 shrink-0 text-warn" aria-label="Irreversible" />
            <span>{s}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
