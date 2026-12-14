/**
 * Community-coin trading terminal (spec 07 §5). Composition only — every section is its own
 * component so the human profile page can reuse PriceChart / TradePanel / QuoteBreakdown.
 */
'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { EyeOff, Flag, Route, SearchX } from 'lucide-react';
import { channels, NATIVE_MINT, zPubkey, type CoinDetail, type Meta, type Quote } from '@kintra/shared';
import { useApiMeta } from '@/lib/api';
import { priceQuote, priceSol, decimalsOf } from '@/lib/format';
import { useChannel } from '@/lib/realtime';
import { Freshness, HumanChip, IdentityBadge, MarketStatusBadge, RelationshipBadge, TokenGlyph } from '@/components/domain';
import { Button, Callout, Card, CardHeader, cx, Delta, Empty, ErrorState, Skeleton } from '@/components/ui';
import { PriceChart } from './price-chart';
import { TradePanel, requestTradeSide } from './trade-panel';
import { QuoteBreakdown, RoutePreview, type PreviewHop } from './quote-breakdown';
import { BondingCurveCard, FeeCard, HoldersCard, MarketSummary, RelationshipCard, RiskDisclosures } from './coin-cards';
import { TradesTape } from './trades-tape';
import { useMediaQuery, useNow, useThrottledInvalidate } from './hooks';

export function CoinTerminal({ mint }: { mint: string }) {
  const valid = zPubkey.safeParse(mint).success;
  const q = useApiMeta('getCoin', { params: { mint } }, { enabled: valid, refetchInterval: 20_000 });

  const invalidate = useThrottledInvalidate([['getCoin', { mint }], ['getMarket', { mint }]], 3000);
  useChannel(valid ? channels.coin(mint) : null, (e) => {
    if (e.type === 'trade' || e.type === 'market' || e.type === 'relationship' || e.type === 'graduation') invalidate();
  });

  // a human token is traded on its profile page: the API names the slug in the 404 details
  const router = useRouter();
  const humanSlug = (q.error?.details as { humanSlug?: string } | undefined)?.humanSlug;
  useEffect(() => { if (humanSlug) router.replace(`/humans/${humanSlug}`); }, [humanSlug, router]);
  if (humanSlug) return <TerminalSkeleton />;

  if (!valid || (q.error && (q.error.code === 'NOT_FOUND' || q.error.status === 404))) return <CoinNotFound mint={mint} />;
  if (q.isLoading) return <TerminalSkeleton />;
  if (q.error || !q.data) return <Card><ErrorState error={q.error} retry={() => void q.refetch()} /></Card>;
  return <TerminalBody coin={q.data.data} meta={q.data.meta} />;
}

function TerminalBody({ coin, meta }: { coin: CoinDetail; meta: Meta }) {
  const [live, setLive] = useState<{ quote: Quote | null; deadline: number | null }>({ quote: null, deadline: null });
  const onQuote = useCallback((quote: Quote | null, deadline: number | null) => setLive({ quote, deadline }), []);
  const wide = useMediaQuery('(min-width: 1536px)');

  return (
    <div className="space-y-4 pb-20 lg:pb-0">
      <CoinHeader coin={coin} meta={meta} />

      {coin.moderation === 'FLAGGED' && (
        <Callout tone="warn" title="Flagged for review">This token was reported and is under moderator review. Check the relationship history before trading.</Callout>
      )}
      {coin.moderation === 'HIDDEN' && (
        <Callout tone="danger" title="Hidden by moderation"><span className="inline-flex items-center gap-1"><EyeOff className="size-3" aria-hidden /> This token is hidden from discovery. It is shown here only because you opened it directly.</span></Callout>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        {/* chart (+ tape on very wide screens) */}
        <div className={cx('grid min-w-0 gap-4 lg:col-start-1 lg:row-start-1', wide && 'grid-cols-[minmax(0,1fr)_320px]')}>
          <Card className="min-w-0 p-3 sm:p-4">
            <h2 className="sr-only">Price chart</h2>
            <PriceChart mint={coin.mint} height={wide ? 420 : 380} />
          </Card>
          {wide && <TradesTape mint={coin.mint} symbol={coin.symbol} maxHeight={430} />}
        </div>

        {/* trade + consent column */}
        <aside id="trade" aria-label="Trade and relationship" className="min-w-0 scroll-mt-20 space-y-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <TradePanel mint={coin.mint} symbol={coin.symbol} kind="COMMUNITY" humanSymbol={coin.human.symbol} onQuote={onQuote} breakdown="external" />
          <RelationshipCard coin={coin} />
          <RiskDisclosures items={coin.riskDisclosures} />
        </aside>

        <div className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-2">
          <RouteCard coin={coin} quote={live.quote} deadline={live.deadline} />
          <MarketSummary coin={coin} />
          <div className="grid gap-4 xl:grid-cols-2">
            <BondingCurveCard coin={coin} />
            <FeeCard coin={coin} />
          </div>
          <HoldersCard coin={coin} />
          {!wide && <TradesTape mint={coin.mint} symbol={coin.symbol} />}
        </div>
      </div>

      <MobileTradeBar coin={coin} />
    </div>
  );
}

// ---------- header ----------

function CoinHeader({ coin, meta }: { coin: CoinDetail; meta: Meta }) {
  const m = coin.market;
  const prev = useRef(m.priceLamportsX18);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);
  useEffect(() => {
    if (prev.current === m.priceLamportsX18) return;
    const dir = BigInt(m.priceLamportsX18) > BigInt(prev.current) ? 'up' : 'down';
    prev.current = m.priceLamportsX18;
    setFlash(dir);
    const t = setTimeout(() => setFlash(null), 900);
    return () => clearTimeout(t);
  }, [m.priceLamportsX18]);
  const rel = coin.relationship;

  return (
    <header className="panel overflow-hidden">
      <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 items-start gap-3.5">
          <TokenGlyph seed={coin.imageSeed} symbol={coin.symbol} size={52} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="display truncate text-3xl sm:text-[34px]">{coin.name}</h1>
              <span className="num text-[13px] text-muted">${coin.symbol}</span>
              <MarketStatusBadge status={m.status} />
            </div>
            {coin.description && <p className="mt-1 line-clamp-2 max-w-xl text-[12.5px] leading-relaxed text-muted">{coin.description}</p>}
          </div>
        </div>

        <div className={cx('shrink-0 rounded-md px-1 lg:text-right', flash === 'up' && 'animate-flash-up', flash === 'down' && 'animate-flash-down')}>
          <div className="num text-[28px] leading-none text-fg">
            {priceSol(m.priceLamportsX18)} <span className="text-[14px] text-muted">SOL</span>
          </div>
          <div className="num mt-1.5 text-[12.5px] text-silver">
            = {priceQuote(m.priceX18, decimalsOf(m.quoteMint))} <span className="text-muted">{m.quoteSymbol}</span>
          </div>
          <div className="mt-1.5 flex items-center gap-2 lg:justify-end">
            <Delta bps={m.change24hBps} className="text-[13px]" />
            <span className="text-[11px] text-subtle">24h</span>
          </div>
          <div className="mt-1.5"><Freshness asOf={meta.asOf} slot={m.updatedSlot} stale={m.stale} /></div>
        </div>
      </div>

      {/* relationship strip: the label sits directly next to the human it refers to */}
      <div className={cx('flex flex-col gap-2 border-t px-4 py-3 sm:px-5 md:flex-row md:items-center md:justify-between',
        rel.official ? 'border-iris/30 bg-iris-wash' : 'border-line bg-surface-2/60')}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <span className="eyebrow">Linked to</span>
          <HumanChip human={coin.human} size={26} />
          <RelationshipBadge relationship={rel} className="[&>span:first-child]:px-2 [&>span:first-child]:py-1 [&>span:first-child]:text-[12px]" />
          <span className="hidden h-4 w-px bg-line-strong sm:block" aria-hidden />
          <span className="inline-flex items-center gap-1.5"><span className="eyebrow">Identity</span><IdentityBadge status={coin.human.identityStatus} /></span>
        </div>
        <a href="#relationship" className="shrink-0 text-[11.5px] text-muted hover:text-fg">Relationship history →</a>
      </div>
      {!rel.official && (
        <p className="border-t border-line px-4 py-2 text-[12px] leading-relaxed text-silver sm:px-5">
          <span className="font-medium text-fg">Not endorsed.</span> {rel.disclosure}
        </p>
      )}
    </header>
  );
}

// ---------- route ----------

function RouteCard({ coin, quote, deadline }: { coin: CoinDetail; quote: Quote | null; deadline: number | null }) {
  const now = useNow(1000);
  const hm = coin.humanMarket;
  const humanSym = coin.human.symbol ?? coin.market.quoteSymbol;
  const hops: PreviewHop[] = [
    { kind: 'HUMAN', status: hm.status, feeBps: hm.feeBps, pool: hm.poolAddress, inputSymbol: 'SOL', inputMint: NATIVE_MINT, outputSymbol: humanSym, outputMint: coin.market.quoteMint },
    { kind: 'COMMUNITY', status: coin.market.status, feeBps: coin.market.feeBps, pool: coin.market.poolAddress, inputSymbol: humanSym, inputMint: coin.market.quoteMint, outputSymbol: coin.symbol, outputMint: coin.mint },
  ];
  return (
    <Card>
      <CardHeader
        eyebrow="Execution"
        title={<span className="inline-flex items-center gap-2"><Route className="size-4 text-iris-strong" aria-hidden /> Route & quote breakdown</span>}
        action={quote ? <span className="num text-[11px] text-muted">{quote.side === 'buy' ? 'Buy' : 'Sell'} · {quote.routeLegs.length} legs</span> : undefined}
      />
      <div className="px-4 pb-4">
        {quote ? (
          <QuoteBreakdown quote={quote} variant="full" expiresInMs={deadline !== null ? deadline - now : null} />
        ) : (
          <>
            <RoutePreview hops={hops} />
            <p className="mt-3 text-[12px] text-muted">
              Buying {coin.symbol} with SOL routes through {coin.human.displayName}&apos;s human market first, then the community pool. Enter an amount in the trade panel to see a live, route-aware quote with per-leg fees and price impact.
            </p>
          </>
        )}
      </div>
    </Card>
  );
}

// ---------- mobile sticky bar ----------

function MobileTradeBar({ coin }: { coin: CoinDetail }) {
  const go = (side: 'buy' | 'sell') => {
    document.getElementById('trade')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    requestTradeSide(coin.mint, side);
  };
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface-1/95 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-md lg:hidden">
      <div className="mx-auto flex max-w-xl items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="num truncate text-[13px] text-fg">{priceSol(coin.market.priceLamportsX18)} SOL</div>
          <Delta bps={coin.market.change24hBps} className="text-[11px]" />
        </div>
        <Button variant="buy" onClick={() => go('buy')} aria-label={`Trade: buy ${coin.symbol}`}>Buy</Button>
        <Button variant="sell" onClick={() => go('sell')} aria-label={`Trade: sell ${coin.symbol}`}>Sell</Button>
      </div>
    </div>
  );
}

// ---------- states ----------

function CoinNotFound({ mint }: { mint: string }) {
  return (
    <Card className="py-6">
      <Empty icon={<SearchX />} title="Token not found" action={<Link href="/markets" className="text-sm text-iris-strong hover:underline">Browse markets</Link>}>
        No community coin with mint <span className="num break-all text-silver">{mint}</span> exists on this cluster.
        <span className="mt-2 flex items-center justify-center gap-1 text-subtle"><Flag className="size-3" aria-hidden /> Looking for a human token? Open the person&apos;s profile instead.</span>
      </Empty>
    </Card>
  );
}

export function TerminalSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading trading terminal">
      <div className="panel flex items-center gap-4 p-5">
        <Skeleton className="size-[52px] rounded-[26%]" />
        <div className="flex-1 space-y-2"><Skeleton className="h-8 w-56" /><Skeleton className="h-3 w-80" /></div>
        <div className="hidden space-y-2 sm:block"><Skeleton className="h-7 w-40" /><Skeleton className="h-3 w-28" /></div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          <Skeleton className="h-[420px] rounded-lg" />
          <Skeleton className="h-40 rounded-lg" />
          <Skeleton className="h-32 rounded-lg" />
        </div>
        <div className="space-y-4">
          <Skeleton className="h-[460px] rounded-lg" />
          <Skeleton className="h-64 rounded-lg" />
        </div>
      </div>
    </div>
  );
}
