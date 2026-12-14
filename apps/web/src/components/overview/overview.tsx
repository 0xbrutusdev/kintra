/**
 * Overview dashboard (spec 07 §3): hero, live market stats, trending humans & coins, live new
 * launches, ecosystem rankings, live confirmed-trade tape, attention movers and a local watchlist.
 */
'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Rocket, UserRound } from 'lucide-react';
import { channels, type CoinSummary, type Trade } from '@kintra/shared';
import { useApiMeta } from '@/lib/api';
import { useChannel } from '@/lib/realtime';
import { sol } from '@/lib/format';
import { Freshness, SimulatedTag } from '@/components/domain';
import { Card, CardHeader, Empty, ErrorState, InfoPopover, Skeleton } from '@/components/ui';
import { HumanCard, HumanCardSkeleton } from '@/components/human/human-card';
import { Constellation } from '@/components/ecosystem/constellation';
import { EcosystemTable } from '@/components/ecosystem/rankings';
import { CoinRow } from './coin-card';
import { AttentionMovers, LOCAL_DEFS, StatTile, TradeTape, WatchlistPanel } from './sections';

const MAX_TAPE = 24;
const MAX_LAUNCHES = 8;

export function OverviewPage() {
  const q = useApiMeta('overview', {}, { refetchInterval: 30_000 });
  const ov = q.data?.data;
  const meta = q.data?.meta;

  // ---- live launches + trades, merged over the server snapshot
  const [liveLaunches, setLiveLaunches] = useState<CoinSummary[]>([]);
  const [liveTrades, setLiveTrades] = useState<Trade[]>([]);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const freshTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => freshTimers.current.forEach(clearTimeout), []);
  const markFresh = (id: string) => {
    setFresh((s) => new Set(s).add(id));
    freshTimers.current.push(setTimeout(() => setFresh((s) => { const n = new Set(s); n.delete(id); return n; }), 2500));
  };

  useChannel(channels.launches, (e) => {
    if (e.type !== 'launch') return;
    setLiveLaunches((cur) => [e.payload, ...cur.filter((c) => c.mint !== e.payload.mint)].slice(0, MAX_LAUNCHES));
    markFresh(e.payload.mint);
  });
  useChannel(channels.trades, (e) => {
    if (e.type !== 'trade' || e.payload.status !== 'CONFIRMED') return;
    setLiveTrades((cur) => [e.payload, ...cur.filter((t) => t.signature !== e.payload.signature)].slice(0, MAX_TAPE));
    markFresh(e.payload.signature);
  });

  const launches = useMemo(() => {
    const seen = new Set<string>();
    return [...liveLaunches, ...(ov?.newLaunches ?? [])].filter((c) => (seen.has(c.mint) ? false : (seen.add(c.mint), true))).slice(0, MAX_LAUNCHES);
  }, [liveLaunches, ov?.newLaunches]);
  const trades = useMemo(() => {
    const seen = new Set<string>();
    return [...liveTrades, ...(ov?.recentTrades ?? [])]
      .filter((t) => t.status === 'CONFIRMED')
      .filter((t) => (seen.has(t.signature) ? false : (seen.add(t.signature), true)))
      .sort((a, b) => b.slot - a.slot)
      .slice(0, MAX_TAPE);
  }, [liveTrades, ov?.recentTrades]);

  const anySimulatedAttention = !!ov?.attentionMovers.some((r) => r.simulated);

  return (
    <div className="space-y-6">
      {/* ---------- hero ---------- */}
      <section className="relative grid items-center gap-6 overflow-hidden rounded-xl border border-line bg-surface-1/60 lg:grid-cols-[1.05fr_1fr]">
        <div className="grid-faint absolute inset-0 opacity-60" aria-hidden />
        <div className="relative px-6 py-10 sm:px-10 sm:py-14">
          <div className="eyebrow mb-4">Human-powered token launch, discovery &amp; trading</div>
          <h1 className="display text-[44px] text-fg sm:text-[64px] xl:text-[76px]">
            Where humans<br />become <em className="text-iris-strong">ecosystems.</em>
          </h1>
          <p className="mt-5 max-w-lg text-[15px] leading-relaxed text-muted">
            Discover people, explore the communities forming around them, launch transparently and trade with every route leg,
            fee and relationship label in plain view.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/humans" className="inline-flex h-11 items-center gap-2 rounded-sm bg-iris px-5 text-sm font-semibold text-ink transition-colors hover:bg-iris-strong">
              <UserRound className="size-4" aria-hidden /> Explore humans
            </Link>
            <Link href="/launch" className="inline-flex h-11 items-center gap-2 rounded-sm border border-line-strong bg-surface-3 px-5 text-sm text-fg transition-colors hover:bg-surface-4">
              <Rocket className="size-4" aria-hidden /> Launch a coin
            </Link>
          </div>
          <p className="mt-6 max-w-lg text-[11.5px] leading-relaxed text-subtle">
            A coin linked to a profile is not an endorsement. Identity verification and token authorization are shown separately, always.
          </p>
        </div>
        <div className="relative min-h-[280px] border-t border-line lg:border-l lg:border-t-0">
          {ov ? (
            ov.ecosystems.length ? <Constellation rows={ov.ecosystems} height={460} /> : <Empty title="No ecosystems yet" />
          ) : q.isError ? null : <Skeleton className="m-6 h-[360px]" />}
        </div>
      </section>

      {q.isError && !ov && <Card><ErrorState error={q.error} retry={() => q.refetch()} /></Card>}

      {/* ---------- stats strip ---------- */}
      <Card aria-labelledby="mkt-h">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <h2 id="mkt-h" className="eyebrow">Market overview</h2>
          <Freshness asOf={meta?.asOf} slot={meta?.slot} />
        </div>
        <div className="grid grid-cols-2 divide-line sm:grid-cols-4 lg:grid-cols-7 [&>*]:border-line [&>*]:border-b lg:[&>*]:border-b-0 lg:[&>*:not(:last-child)]:border-r">
          {ov ? (
            <>
              <StatTile metric="volume24h" value={<>{sol(ov.stats.volume24hLamports)} <span className="text-xs text-subtle">SOL</span></>} />
              <StatTile metric="trades24h" value={ov.stats.trades24h.toLocaleString()} />
              <StatTile metric="activeTraders" value={ov.stats.activeTraders24h.toLocaleString()} />
              <StatTile def={LOCAL_DEFS.humans} value={ov.stats.humans.toLocaleString()} />
              <StatTile def={LOCAL_DEFS.coins} value={ov.stats.coins.toLocaleString()} />
              <StatTile def={LOCAL_DEFS.graduated} value={ov.stats.graduated.toLocaleString()} />
              <StatTile metric="liquidity" value={<>{sol(ov.stats.liquidityLamports)} <span className="text-xs text-subtle">SOL</span></>} sub="All pools" />
            </>
          ) : Array.from({ length: 7 }, (_, i) => <div key={i} className="px-4 py-3"><Skeleton className="h-3 w-16" /><Skeleton className="mt-2 h-5 w-20" /></div>)}
        </div>
      </Card>

      {/* ---------- trending humans ---------- */}
      <section aria-labelledby="th-h">
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <div className="eyebrow mb-1">Most active right now</div>
            <h2 id="th-h" className="display text-3xl">Trending humans</h2>
          </div>
          <Link href="/humans" className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">All humans <ArrowRight className="size-3.5" aria-hidden /></Link>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {ov ? ov.trendingHumans.slice(0, 6).map((h, i) => <HumanCard key={h.id} human={h} rank={i + 1} />)
            : Array.from({ length: 6 }, (_, i) => <HumanCardSkeleton key={i} />)}
        </div>
        {ov && !ov.trendingHumans.length && <Card><Empty title="No humans yet" /></Card>}
      </section>

      {/* ---------- coins + launches ---------- */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader eyebrow="By 24h volume" title="Trending community coins" action={<Link href="/markets" className="text-xs text-muted hover:text-fg">Markets →</Link>} />
          {ov ? (ov.trendingCoins.length
            ? <ul className="divide-y divide-line border-t border-line">{ov.trendingCoins.slice(0, 8).map((c) => <CoinRow key={c.mint} coin={c} />)}</ul>
            : <Empty title="No community coins yet" />) : <ListSkeleton />}
        </Card>
        <Card>
          <CardHeader
            eyebrow={<span className="inline-flex items-center gap-1.5"><span className="size-1.5 animate-pulse-dot rounded-full bg-up" aria-hidden />Live</span>}
            title="New launches"
            action={<Link href="/launch" className="text-xs text-muted hover:text-fg">Launch →</Link>}
          />
          {ov ? (launches.length
            ? <ul className="divide-y divide-line border-t border-line" aria-live="polite" aria-relevant="additions">{launches.map((c) => <CoinRow key={c.mint} coin={c} showAge fresh={fresh.has(c.mint)} />)}</ul>
            : <Empty title="No launches yet">New coins appear here the moment their launch is verified on-chain.</Empty>) : <ListSkeleton />}
        </Card>
      </div>

      {/* ---------- ecosystems + attention ---------- */}
      <div className="grid gap-6 lg:grid-cols-[1.35fr_1fr]">
        <Card>
          <CardHeader eyebrow="Human + linked coins" title="Ecosystem rankings" action={<Link href="/ecosystems" className="text-xs text-muted hover:text-fg">All ecosystems →</Link>} />
          {ov ? (ov.ecosystems.length ? <EcosystemTable rows={ov.ecosystems.slice(0, 8)} compact /> : <Empty title="No ecosystems yet" />) : <ListSkeleton />}
        </Card>
        <Card>
          <CardHeader
            eyebrow="Descriptive — not a price signal"
            title={<span className="inline-flex items-center gap-1.5">Attention movers
              <InfoPopover label="About attention movers">
                <p className="mb-1 font-semibold text-fg">Attention movers</p>
                <p>Humans with the largest 24h change in external public interest (0–100, normalised within category). Attention describes interest; it does not predict prices and is never used to price a market.</p>
                <p className="mt-2 text-subtle">Confidence = share of expected sources that reported fresh data.</p>
              </InfoPopover></span>}
            action={<>{anySimulatedAttention && <SimulatedTag>Simulated sources</SimulatedTag>}<Link href="/pulse" className="text-xs text-muted hover:text-fg">Pulse →</Link></>}
          />
          <div className="border-t border-line">{ov ? <AttentionMovers rows={ov.attentionMovers.slice(0, 8)} /> : <ListSkeleton />}</div>
        </Card>
      </div>

      {/* ---------- trades + watchlist ---------- */}
      <div className="grid gap-6 lg:grid-cols-[1.35fr_1fr]">
        <Card>
          <CardHeader
            eyebrow={<span className="inline-flex items-center gap-1.5"><span className="size-1.5 animate-pulse-dot rounded-full bg-up" aria-hidden />Live tape</span>}
            title="Recent confirmed trades"
            action={<span className="text-[11px] text-subtle">Confirmed on-chain only</span>}
          />
          <div className="border-t border-line">{ov ? <TradeTape trades={trades} freshSigs={fresh} /> : <ListSkeleton />}</div>
        </Card>
        <Card>
          <CardHeader eyebrow="Stored in this browser" title="Watchlist" />
          <div className="border-t border-line"><WatchlistPanel overview={ov} /></div>
        </Card>
      </div>
    </div>
  );
}

function ListSkeleton() {
  return <div className="space-y-2 p-4">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>;
}
