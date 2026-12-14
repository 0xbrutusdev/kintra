/**
 * Human profile (spec 07 §4) — editorial treatment.
 *   <HumanProfile slug="…" />
 * Identity (who controls the profile) and Relationships (how each coin relates) are separate blocks;
 * "official" is only ever derived from relationship.official.
 */
'use client';

import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Network } from 'lucide-react';
import { useEffect } from 'react';
import { channels, RELATIONSHIP_COPY, type HumanDetail, type RelationshipStatus } from '@kintra/shared';
import { useApiMeta } from '@/lib/api';
import { useChannel } from '@/lib/realtime';
import { bps, dateOnly, sol, priceSol } from '@/lib/format';
import { Avatar, Freshness, IdentityBadge, MarketStatusBadge, Metric, RelationshipBadge } from '@/components/domain';
import { Card, CardHeader, CopyKey, Delta, Empty, ErrorState, ProgressBar, Skeleton } from '@/components/ui';
import { PriceChart } from '@/components/market/price-chart';
import { TradePanel } from '@/components/market/trade-panel';
import { StarButton } from '@/components/overview/watchlist';
import { AttentionPanel } from './attention-panel';
import { ProfileActions } from './profile-actions';
import { AuthorizationHistory, Collaborations, Disclosures, LinkedCoins, VaultSummary } from './profile-sections';

const EVIDENCE_LABEL: Record<string, string> = {
  SOCIAL_ACCOUNT_PROOF: 'Social account proof', DOMAIN_PROOF: 'Domain proof', REPRESENTATIVE_LETTER: 'Representative letter',
  VIDEO_ATTESTATION: 'Video attestation', OTHER: 'Other evidence',
};
const REL_ORDER: RelationshipStatus[] = ['OFFICIAL_PARTNERSHIP', 'AUTHORIZED', 'COMMUNITY_ASSOCIATED', 'AUTHORIZATION_PENDING', 'REVOKED', 'EXPIRED'];

export function HumanProfile({ slug }: { slug: string }) {
  const qc = useQueryClient();
  const q = useApiMeta('getHuman', { params: { slug } }, { refetchInterval: 30_000 });
  const h = q.data?.data;

  useChannel(h ? channels.human(h.id) : null, (e) => {
    if (e.type === 'identity' || e.type === 'relationship' || e.type === 'trade' || e.type === 'market' || e.type === 'graduation' || e.type === 'activity') {
      void qc.invalidateQueries({ queryKey: ['getHuman'] });
    }
  });
  useEffect(() => { if (h) document.title = `${h.displayName} · KINTRA`; }, [h]);

  if (q.isError) return <Card><ErrorState error={q.error} retry={() => q.refetch()} /></Card>;
  if (!h) return <ProfileSkeleton />;
  return <Profile h={h} asOf={q.data!.meta.asOf} slot={q.data!.meta.slot} />;
}

function Profile({ h, asOf, slot }: { h: HumanDetail; asOf: string; slot: number | null }) {
  const m = h.market;
  const isDowngraded = (c: HumanDetail['linkedCoins'][number]) => !c.relationship.official && (c.relationship.status === 'AUTHORIZED' || c.relationship.status === 'OFFICIAL_PARTNERSHIP');
  // "authorized" statuses only count as such when backed by a live authorization (relationship.official)
  const relCounts = REL_ORDER.map((s) => ({ s, n: h.linkedCoins.filter((c) => c.relationship.status === s && !isDowngraded(c)).length })).filter((x) => x.n > 0);
  const officialCount = h.linkedCoins.filter((c) => c.relationship.official).length;
  const downgradedCoins = h.linkedCoins.filter(isDowngraded);
  const downgraded = downgradedCoins.length;

  return (
    <div className="space-y-6">
      {/* ---------------- editorial header ---------------- */}
      <header className="relative overflow-hidden rounded-xl border border-line bg-surface-1/70">
        <div className="grid-faint absolute inset-0 opacity-50" aria-hidden />
        <div className="relative grid gap-8 p-6 sm:p-8 lg:grid-cols-[auto_1fr_340px]">
          <div className="flex justify-center lg:block">
            <Avatar seed={h.avatarSeed} name={h.displayName} size={168} ring className="shadow-glow" />
          </div>
          <div className="min-w-0">
            <div className="eyebrow flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{h.category}</span>
              {h.symbol && <span className="num normal-case tracking-normal text-silver">${h.symbol}</span>}
              <span className="normal-case tracking-normal">Profile since {dateOnly(h.createdAt)}</span>
            </div>
            <div className="mt-2 flex items-start gap-2">
              <h1 className="display text-5xl text-fg sm:text-6xl xl:text-7xl">{h.displayName}</h1>
              <StarButton size="md" className="mt-2" item={{ kind: 'human', key: h.slug, label: h.displayName, seed: h.avatarSeed, symbol: h.symbol }} />
            </div>
            <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-silver">{h.bio}</p>
            {h.isFictional && (
              <p className="mt-3 inline-flex items-center gap-2 rounded-sm border border-dashed border-line-strong px-2.5 py-1 text-[11.5px] text-muted">
                Fictional demo persona — not a real person. Generated for this localnet build.
              </p>
            )}
            {h.links.length > 0 && (
              <ul className="mt-4 flex flex-wrap gap-3 text-xs">
                {h.links.map((l) => (
                  <li key={l.url}><a href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-muted hover:text-fg">{l.label}<ExternalLink className="size-3" aria-hidden /><span className="sr-only">(opens in a new tab)</span></a></li>
                ))}
              </ul>
            )}
            <div className="mt-6"><ProfileActions human={h} /></div>
          </div>

          {/* status blocks: identity and relationships, never merged */}
          <div className="space-y-3">
            <section aria-labelledby="id-h" className="panel-raised p-4">
              <h2 id="id-h" className="eyebrow mb-2">Identity</h2>
              <IdentityBadge status={h.identityStatus} />
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12px]">
                <dt className="text-subtle">Evidence</dt><dd className="text-silver">{h.evidenceCategory ? EVIDENCE_LABEL[h.evidenceCategory] ?? h.evidenceCategory : '—'}</dd>
                <dt className="text-subtle">Verified</dt><dd className="text-silver">{h.verifiedAt ? dateOnly(h.verifiedAt) : '—'}</dd>
                <dt className="text-subtle">Authority</dt><dd>{h.authority ? <CopyKey value={h.authority} /> : <span className="text-subtle">None</span>}</dd>
                <dt className="text-subtle">Registry</dt><dd className="num text-muted">v{h.registryVersion}</dd>
              </dl>
              <p className="mt-3 text-[11px] leading-relaxed text-subtle">Verification confirms who controls this profile. It is not an endorsement of any linked coin.</p>
            </section>
            <section aria-labelledby="rel-h" className="panel-raised p-4">
              <h2 id="rel-h" className="eyebrow mb-2">Relationships · {h.linkedCoins.length} linked coins</h2>
              {relCounts.length || downgraded ? (
                <ul className="space-y-1.5">
                  {relCounts.map(({ s, n }) => (
                    <li key={s} className="flex items-center justify-between gap-2">
                      <RelationshipBadge status={s} explain={false} />
                      <span className="num text-[12px] text-fg">{n}</span>
                    </li>
                  ))}
                  {downgraded > 0 && (
                    <li className="flex items-center justify-between gap-2">
                      <RelationshipBadge relationship={downgradedCoins[0]!.relationship} explain={false} />
                      <span className="num text-[12px] text-fg">{downgraded}</span>
                    </li>
                  )}
                </ul>
              ) : <p className="text-xs text-muted">No linked coins yet.</p>}
              <p className="mt-3 text-[11px] leading-relaxed text-subtle">
                <span className="num text-fg">{officialCount}</span> backed by a live scoped authorization.
                {downgraded > 0 && <> {downgraded} labelled authorized without a live authorization {downgraded === 1 ? 'is' : 'are'} shown as unverified.</>}
              </p>
            </section>
          </div>
        </div>
      </header>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          {/* ---------------- human market ---------------- */}
          <Card>
            <CardHeader eyebrow="Human token · SOL market" title={h.symbol ? `$${h.symbol} market` : 'Human market'} action={<Freshness asOf={m?.updatedAt ?? asOf} slot={m?.updatedSlot ?? slot} stale={m?.stale} />} />
            {m && h.mint ? (
              <>
                <div className="grid grid-cols-2 gap-x-4 gap-y-4 border-y border-line px-4 py-4 sm:grid-cols-3 lg:grid-cols-6">
                  <Metric metric="priceSol" value={priceSol(m.priceLamportsX18)} sub={<Delta bps={m.change24hBps} />} />
                  <Metric metric="marketCap" value={<>{sol(m.marketCapLamports)} <span className="text-xs text-subtle">SOL</span></>} />
                  <Metric metric="liquidity" value={<>{sol(m.liquidityLamports)} <span className="text-xs text-subtle">SOL</span></>} />
                  <Metric metric="volume24h" value={<>{sol(m.volume24hLamports)} <span className="text-xs text-subtle">SOL</span></>} sub={`${m.trades24h} trades`} />
                  <Metric metric="holders" value={m.holders.toLocaleString()} />
                  <div>
                    <Metric metric="bondingProgress" value={bps(m.progressBps, 1)} />
                    <ProgressBar className="mt-1.5" bps={m.progressBps} tone={m.status === 'GRADUATED' ? 'up' : 'iris'} label="Human market bonding progress" />
                    <div className="mt-1.5"><MarketStatusBadge status={m.status} /></div>
                  </div>
                </div>
                <div className="p-2 sm:p-3"><PriceChart mint={h.mint} height={320} defaultDenom="SOL" /></div>
              </>
            ) : <Empty title="No human market yet">This profile has no human token market.</Empty>}
          </Card>

          {/* ---------------- attention ---------------- */}
          <Card>
            <CardHeader eyebrow="Public interest — descriptive" title="Attention" action={<Link href="/pulse" className="text-xs text-muted hover:text-fg">Methodology →</Link>} />
            <div className="border-t border-line p-4"><AttentionPanel humanId={h.id} attention={h.attention} /></div>
          </Card>

          {/* ---------------- linked coins ---------------- */}
          <Card>
            <CardHeader eyebrow="Ecosystem" title={`Linked community coins · ${h.linkedCoins.length}`} action={<Link href={`/ecosystems/${h.slug}`} className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg"><Network className="size-3.5" aria-hidden />Ecosystem graph</Link>} />
            <LinkedCoins coins={h.linkedCoins} />
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader eyebrow="Human ↔ human" title={`Collaborations · ${h.collaborations.length}`} />
              <div className="border-t border-line"><Collaborations human={h} collabs={h.collaborations} /></div>
            </Card>
            <Card>
              <CardHeader eyebrow="Ecosystem" title="Ecosystem volume" />
              <div className="border-t border-line p-4">
                <Metric metric="ecosystemVolume" size="lg" value={<>{sol(h.ecosystemVolume24hLamports)} <span className="text-sm text-subtle">SOL</span></>} />
                <p className="mt-3 text-xs text-muted">Across the human market and {h.coinCount} linked coins ({h.officialCoinCount} official).</p>
                <Link href={`/ecosystems/${h.slug}`} className="mt-4 inline-flex items-center gap-1.5 text-xs text-iris-strong hover:underline"><Network className="size-3.5" aria-hidden />Explore the ecosystem graph &amp; activity</Link>
              </div>
            </Card>
          </div>

          <Card>
            <CardHeader eyebrow="Public & permanent — includes revoked and expired" title="Authorization history" />
            <div className="border-t border-line"><AuthorizationHistory items={h.authorizations} /></div>
          </Card>
        </div>

        {/* ---------------- side rail ---------------- */}
        <aside className="space-y-6 xl:sticky xl:top-20 xl:self-start">
          {h.mint && h.symbol ? (
            <TradePanel mint={h.mint} symbol={h.symbol} kind="HUMAN" />
          ) : null}
          <Card>
            <CardHeader eyebrow="Fee share" title="Human vault" />
            <div className="border-t border-line"><VaultSummary human={h} /></div>
          </Card>
          {h.disclosures.length > 0 && (
            <Card>
              <CardHeader eyebrow="Read before trading" title="Disclosures" />
              <div className="border-t border-line"><Disclosures items={h.disclosures} /></div>
            </Card>
          )}
          <p className="px-1 text-[11px] leading-relaxed text-subtle">
            Relationship labels: {RELATIONSHIP_COPY.COMMUNITY_ASSOCIATED!.label} means the person has not authorized the coin. Only a live, scoped
            authorization from the verified authority makes a coin official.
          </p>
        </aside>
      </div>
    </div>
  );
}

function ProfileSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading profile">
      <div className="panel flex gap-8 p-8"><Skeleton className="size-40 rounded-full" /><div className="flex-1 space-y-3"><Skeleton className="h-3 w-24" /><Skeleton className="h-14 w-80" /><Skeleton className="h-16 w-full max-w-xl" /></div></div>
      <div className="grid gap-6 xl:grid-cols-[1fr_380px]"><Skeleton className="h-[420px]" /><Skeleton className="h-[420px]" /></div>
    </div>
  );
}
