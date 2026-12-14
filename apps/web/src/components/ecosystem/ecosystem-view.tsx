/**
 * /ecosystems/[slug] — ecosystem header, reconciled metrics, the Human Ecosystem Graph and the
 * activity feed. `slug` may be a human slug or id (the API accepts either).
 *   <EcosystemView slug="…" />
 */
'use client';

import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { channels, type ActivityItem } from '@kintra/shared';
import { useApiMeta } from '@/lib/api';
import { useChannel } from '@/lib/realtime';
import { dateTime, sol, timeAgo } from '@/lib/format';
import { Avatar, Freshness, IdentityBadge, Metric } from '@/components/domain';
import { Card, CardHeader, ErrorState, InfoPopover, Skeleton } from '@/components/ui';
import { ActivityFeed } from './activity-feed';
import { EcosystemGraph } from './ecosystem-graph';

export function EcosystemView({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const q = useApiMeta('getEcosystemGraph', { params: { humanId: slug } }, { refetchInterval: 45_000 });
  const g = q.data?.data;
  const [live, setLive] = useState<ActivityItem[]>([]);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  useChannel(g ? channels.ecosystem(g.rootId) : null, (e) => {
    if (e.type === 'activity') {
      setLive((cur) => [e.payload, ...cur.filter((x) => x.id !== e.payload.id)].slice(0, 50));
      setFresh((s) => new Set(s).add(e.payload.id));
      timers.current.push(setTimeout(() => setFresh((s) => { const n = new Set(s); n.delete(e.payload.id); return n; }), 2500));
    }
    if (e.type === 'relationship' || e.type === 'identity' || e.type === 'launch' || e.type === 'graduation' || e.type === 'activity') {
      void qc.invalidateQueries({ queryKey: ['getEcosystemGraph'] });
    }
  });
  useEffect(() => { if (g) document.title = `${g.metrics.human.displayName} ecosystem · KINTRA`; }, [g]);

  if (q.isError) return <Card><ErrorState error={q.error} retry={() => q.refetch()} /></Card>;
  if (!g) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="flex items-center gap-4"><Skeleton className="size-16 rounded-full" /><div className="space-y-2"><Skeleton className="h-3 w-24" /><Skeleton className="h-10 w-72" /></div></div>
        <Skeleton className="h-20" />
        <Skeleton className="h-[620px]" />
      </div>
    );
  }
  const m = g.metrics;
  const h = m.human;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar seed={h.avatarSeed} name={h.displayName} size={68} ring />
          <div className="min-w-0">
            <div className="eyebrow mb-1.5">Human ecosystem · rank #{m.rank} · {h.category}</div>
            <h1 className="display text-4xl text-fg sm:text-5xl">{h.displayName}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <IdentityBadge status={h.identityStatus} />
              <Link href={`/humans/${h.slug}`} className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">Profile &amp; human market <ArrowUpRight className="size-3" aria-hidden /></Link>
            </div>
          </div>
        </div>
        <Freshness asOf={q.data!.meta.asOf} slot={q.data!.meta.slot} />
      </header>

      <Card>
        <div className="grid grid-cols-2 gap-x-4 gap-y-4 px-4 py-4 sm:grid-cols-4 lg:grid-cols-7">
          <Metric label={<Labeled label="Coins" note="Community coins linked to this human, in any relationship status." />} value={m.coinCount} />
          <Metric label={<Labeled label="Official" note="Coins backed by a live, scoped authorization signed by the verified authority. Identity verification alone never makes a coin official." />} value={<span className="text-iris-strong">{m.officialCoinCount}</span>} />
          <Metric label={<Labeled label="Collaborations" note="Human-to-human collaborations recorded on-chain." />} value={m.collaborationCount} />
          <Metric metric="ecosystemVolume" value={<>{sol(m.volume24hLamports)} <span className="text-xs text-subtle">SOL</span></>} />
          <Metric metric="liquidity" value={<>{sol(m.liquidityLamports)} <span className="text-xs text-subtle">SOL</span></>} />
          <Metric metric="marketCap" value={<>{sol(m.marketCapLamports)} <span className="text-xs text-subtle">SOL</span></>} />
          <Metric metric="activeTraders" value={m.traders24h.toLocaleString()} />
        </div>
        <div className="border-t border-line px-4 py-2 text-[11px] text-subtle">
          Graph metrics reconciled against indexed source data <time dateTime={g.reconciledAt} title={dateTime(g.reconciledAt)} className="text-muted">{timeAgo(g.reconciledAt)}</time>.
          Revoked relationships stay in the graph so history remains auditable.
        </div>
      </Card>

      <section aria-labelledby="graph-h">
        <div className="mb-3">
          <div className="eyebrow mb-1">Who is connected, and how</div>
          <h2 id="graph-h" className="display text-3xl">Ecosystem graph</h2>
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted">
            Line style shows each relationship: a solid line means a live, scoped authorization from the verified authority; dashed means community-created and unofficial; dotted means pending;
            a crossed red line means revoked or expired. A coin appearing here is not an endorsement unless its relationship says so.
          </p>
        </div>
        <EcosystemGraph graph={g} />
      </section>

      <Card>
        <CardHeader eyebrow={<span className="inline-flex items-center gap-1.5"><span className="size-1.5 animate-pulse-dot rounded-full bg-up" aria-hidden />Live</span>} title="Ecosystem activity" />
        <div className="border-t border-line"><ActivityFeed humanId={slug} live={live} freshIds={fresh} /></div>
      </Card>
    </div>
  );
}

function Labeled({ label, note }: { label: string; note: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {label}
      <InfoPopover label={`About: ${label}`}><p className="normal-case tracking-normal">{note}</p></InfoPopover>
    </span>
  );
}
