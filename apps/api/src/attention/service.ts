/**
 * Attention pipeline (spec 10): fetch providers -> normalise within category -> cap single
 * sources -> store a snapshot per human with per-source attribution, coverage, confidence and
 * model version. Read endpoints serve stored snapshots only.
 */
import { sql } from 'drizzle-orm';
import {
  ATTENTION_MODEL_VERSION, LAMPORTS_PER_SOL, METRICS, channels,
  type AttentionHistory, type AttentionModel, type AttentionSnapshot, type LeaderboardRow,
} from '@kintra/shared';
import type { AppContext } from '../context';
import { rows, schema } from '../db/client';
import { iso } from '../util';
import {
  ATTENTION_DISCLAIMER, COMPOSITE_FORMULA, baselineFor, combineSources, compositeScore, modelDescription, momentumScore, normalise, round2,
  type ComponentKey,
} from './model';
import { INTERNAL_SOURCES, defaultProviders, type AttentionHuman, type AttentionProvider, type ProviderReading } from './providers';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface HumanInputs {
  human: AttentionHuman;
  /** only providers that apply to this human; null reading = miss */
  external: { provider: AttentionProvider; reading: ProviderReading | null }[];
  internal: Record<string, number>;
}

export interface SourceRow { component: ComponentKey; provider: string; metric: string; value: number; unit: string; sourceTimestamp: Date; simulated: boolean }

export interface ScoredHuman {
  slug: string;
  attention: number;
  community: number;
  market: number;
  coverage: Record<ComponentKey, number>;
  /** coverage of EXTERNAL sources */
  externalCoverage: number;
  confidence: number;
  simulated: boolean;
  sources: SourceRow[];
}

const toSol = (lamports: bigint) => Number(lamports / 1_000_000n) / Number(LAMPORTS_PER_SOL / 1_000_000n);

/** Pure scoring of attention / community / market for a set of humans at one instant. */
export function scoreHumans(inputs: HumanInputs[], at: Date): ScoredHuman[] {
  // baselines per external provider (by category) and per internal metric (global)
  const extValues = new Map<string, { byCat: Map<string, number[]>; all: number[] }>();
  for (const h of inputs) {
    for (const e of h.external) {
      if (!e.reading) continue;
      const b = extValues.get(e.provider.id) ?? extValues.set(e.provider.id, { byCat: new Map(), all: [] }).get(e.provider.id)!;
      b.all.push(e.reading.value);
      (b.byCat.get(h.human.category) ?? b.byCat.set(h.human.category, []).get(h.human.category)!).push(e.reading.value);
    }
  }
  const intAll = new Map<string, number[]>();
  for (const s of INTERNAL_SOURCES) intAll.set(s.id, inputs.map((h) => h.internal[s.id] ?? 0));

  return inputs.map((h) => {
    const sources: SourceRow[] = [];
    const present = h.external.filter((e) => e.reading !== null);
    const att = combineSources(present.map((e) => {
      const b = extValues.get(e.provider.id)!;
      sources.push({ component: 'attention', provider: e.provider.id, metric: e.provider.metric, value: e.reading!.value, unit: e.provider.unit, sourceTimestamp: e.reading!.sourceTimestamp, simulated: e.provider.simulated });
      return { score: normalise(e.reading!.value, baselineFor(h.human.category, b.byCat, b.all)), weight: e.provider.weight };
    }), h.external.length);
    const internal = (key: 'community' | 'market') => {
      const defs = INTERNAL_SOURCES.filter((s) => s.component === key);
      return combineSources(defs.map((s) => {
        const v = h.internal[s.id] ?? 0;
        sources.push({ component: key, provider: s.id, metric: s.metric, value: v, unit: s.unit, sourceTimestamp: at, simulated: false });
        return { score: normalise(v, baselineFor('', new Map(), intAll.get(s.id)!)), weight: 1 };
      }), defs.length);
    };
    const community = internal('community');
    const market = internal('market');
    const expected = h.external.length + INTERNAL_SOURCES.length;
    return {
      slug: h.human.slug, attention: round2(att.value), community: round2(community.value), market: round2(market.value),
      coverage: { attention: round2(att.coverage), momentum: round2(att.coverage), community: round2(community.coverage), market: round2(market.coverage) },
      externalCoverage: round2(att.coverage), confidence: round2((present.length + INTERNAL_SOURCES.length) / Math.max(1, expected)),
      simulated: present.some((e) => e.provider.simulated), sources,
    };
  });
}

const COMPONENT_META: Record<ComponentKey, { label: string; definition: string }> = {
  attention: METRICS.attention, momentum: METRICS.momentum, community: METRICS.community, market: METRICS.market,
};

export class AttentionService {
  readonly providers: AttentionProvider[];
  lastRunAt: Date | null = null;

  constructor(private ctx: AppContext, providers?: AttentionProvider[]) {
    this.providers = providers ?? defaultProviders({ enableWikimedia: ctx.config.enableWikimedia, allowSimulated: ctx.config.isLocalnet });
  }

  model(): AttentionModel {
    return modelDescription([...this.providers.map((p) => ({ id: p.id, component: p.component, simulated: p.simulated })), ...INTERNAL_SOURCES.map((s) => ({ id: s.id, component: s.component, simulated: false }))]);
  }

  private async gather(at: Date): Promise<HumanInputs[]> {
    const world = await this.ctx.world.get();
    const out: HumanInputs[] = [];
    for (const h of world.humans.values()) {
      const human: AttentionHuman = { slug: h.slug, category: h.category, wikipediaArticle: h.wikipediaArticle };
      const external = await Promise.all(this.providers.filter((p) => p.appliesTo(human)).map(async (provider) => {
        try { return { provider, reading: await provider.fetch(human, at) }; } catch { return { provider, reading: null }; }
      }));
      const eco = world.ecosystemBySlug.get(h.slug);
      const market = h.mint ? world.markets.get(h.mint) : undefined;
      const coins = world.coinsByHuman.get(h.slug) ?? [];
      out.push({
        human, external,
        internal: {
          'kintra:ecosystem-coins': coins.length,
          'kintra:traders-24h': eco?.traders24h ?? 0,
          'kintra:holders': (market?.holders ?? 0) + coins.reduce((s, c) => s + c.market.holders, 0),
          'kintra:volume-24h': toSol(BigInt(eco?.volume24hLamports ?? '0')),
          'kintra:liquidity': toSol(BigInt(eco?.liquidityLamports ?? '0')),
        },
      });
    }
    return out;
  }

  /** Take one live snapshot for every human and publish the leaderboard on the `attention` channel. */
  async runSnapshot(): Promise<number> {
    const { db } = this.ctx;
    const at = new Date(this.ctx.clock());
    const inputs = await this.gather(at);
    if (inputs.length === 0) return 0;
    const scored = scoreHumans(inputs, at);
    const d1 = sql`${new Date(at.getTime() - DAY).toISOString()}::timestamptz`, d7 = sql`${new Date(at.getTime() - 7 * DAY).toISOString()}::timestamptz`;
    const hist = await rows<{ human_id: string; recent: number | null; n_recent: string; base: number | null }>(db, sql`
      SELECT human_id, avg(attention) FILTER (WHERE captured_at > ${d1}) AS recent, count(*) FILTER (WHERE captured_at > ${d1})::text AS n_recent, avg(attention) AS base
      FROM attention_snapshots WHERE captured_at > ${d7} GROUP BY human_id`);
    const histBy = new Map(hist.map((r) => [r.human_id, r]));
    await db.transaction(async (tx) => {
      for (const s of scored) {
        const h = histBy.get(s.slug);
        const nRecent = Number(h?.n_recent ?? 0);
        const recent = h?.recent === null || h?.recent === undefined ? s.attention : (Number(h.recent) * nRecent + s.attention) / (nRecent + 1);
        const momentum = round2(momentumScore(recent, h?.base === null || h?.base === undefined ? null : Number(h.base)));
        const composite = compositeScore({ attention: s.attention, momentum, community: s.community, market: s.market }, s.externalCoverage);
        const [snap] = await tx.insert(schema.attentionSnapshots).values({
          humanId: s.slug, attention: s.attention, momentum, community: s.community, market: s.market, composite: composite === null ? null : round2(composite),
          confidence: s.confidence, coverage: s.externalCoverage, componentCoverage: s.coverage, simulated: s.simulated, modelVersion: ATTENTION_MODEL_VERSION, capturedAt: at,
        }).returning({ id: schema.attentionSnapshots.id });
        if (s.sources.length) await tx.insert(schema.attentionSources).values(s.sources.map((x) => ({ ...x, snapshotId: snap!.id })));
      }
      // keep per-source attribution for recent snapshots only (the latest is always retained)
      await tx.execute(sql`DELETE FROM attention_sources WHERE snapshot_id IN (SELECT id FROM attention_snapshots WHERE captured_at < ${sql`${new Date(at.getTime() - 2 * HOUR).toISOString()}::timestamptz`})
        AND snapshot_id NOT IN (SELECT DISTINCT ON (human_id) id FROM attention_snapshots ORDER BY human_id, captured_at DESC)`);
    });
    this.lastRunAt = at;
    this.ctx.world.invalidate();
    if (!this.ctx.seeding) {
      const rowsOut = await this.leaderboard('attention', undefined, 25);
      this.ctx.gateway.publish('attention', channels.attention, { modelVersion: ATTENTION_MODEL_VERSION, rows: rowsOut }, { time: at });
    }
    return scored.length;
  }

  /**
   * Backfill hourly history so charts have data on a fresh database. External sources are the
   * deterministic simulated providers; in-platform components are approximated from hourly
   * trade aggregates (documented as a limitation in the model description).
   */
  async backfill(days = 30): Promise<number> {
    const { db } = this.ctx;
    const world = await this.ctx.world.get();
    const now = Math.floor(this.ctx.clock() / HOUR) * HOUR;
    const start = now - days * DAY;
    const tradeAgg = await rows<{ human_key: string; h: string; v: string; w: string }>(db, sql`
      SELECT human_key, floor(extract(epoch FROM block_time) / 3600)::text AS h, sum(volume_lamports)::text AS v, count(DISTINCT wallet)::text AS w
      FROM trades WHERE status = 'CONFIRMED' GROUP BY 1, 2`);
    const agg = new Map<string, Map<number, { v: number; w: number }>>();
    for (const r of tradeAgg) (agg.get(r.human_key) ?? agg.set(r.human_key, new Map()).get(r.human_key)!).set(Number(r.h), { v: toSol(BigInt(r.v)), w: Number(r.w) });
    const humans = [...world.humans.values()];
    const live = await this.gather(new Date(now));
    const liveBy = new Map(live.map((l) => [l.human.slug, l]));
    const history = new Map<string, number[]>();
    const snapRows: (typeof schema.attentionSnapshots.$inferInsert)[] = [];
    let lastScored: ScoredHuman[] = [];
    for (let t = start; t < now; t += HOUR) {
      const at = new Date(t);
      const hourIdx = Math.floor(t / HOUR);
      const inputs: HumanInputs[] = [];
      for (const h of humans) {
        const human: AttentionHuman = { slug: h.slug, category: h.category, wikipediaArticle: h.wikipediaArticle };
        const external = await Promise.all(this.providers.filter((p) => p.simulated && p.appliesTo(human)).map(async (provider) => ({ provider, reading: await provider.fetch(human, at) })));
        const a = agg.get(h.slug);
        let vol = 0, traders = 0, first = Infinity;
        if (a) for (const [k, x] of a) { if (k < first) first = k; if (k > hourIdx - 24 && k <= hourIdx) { vol += x.v; traders += x.w; } }
        const active = hourIdx >= first;
        const coins = (world.coinsByHuman.get(h.slug) ?? []).filter((c) => new Date(c.createdAt).getTime() <= t).length;
        const cur = liveBy.get(h.slug)?.internal;
        inputs.push({
          human, external,
          internal: {
            'kintra:ecosystem-coins': coins, 'kintra:traders-24h': traders, 'kintra:holders': active ? cur?.['kintra:holders'] ?? 0 : 0,
            'kintra:volume-24h': vol, 'kintra:liquidity': active ? cur?.['kintra:liquidity'] ?? 0 : 0,
          },
        });
      }
      lastScored = scoreHumans(inputs, at);
      for (const s of lastScored) {
        const hist = history.get(s.slug) ?? history.set(s.slug, []).get(s.slug)!;
        hist.push(s.attention);
        const mean = (xs: number[]) => (xs.length ? xs.reduce((p, c) => p + c, 0) / xs.length : null);
        const momentum = round2(momentumScore(mean(hist.slice(-24)), hist.length >= 24 ? mean(hist.slice(-168)) : null));
        const composite = compositeScore({ attention: s.attention, momentum, community: s.community, market: s.market }, s.externalCoverage);
        snapRows.push({
          humanId: s.slug, attention: s.attention, momentum, community: s.community, market: s.market, composite: composite === null ? null : round2(composite),
          confidence: s.confidence, coverage: s.externalCoverage, componentCoverage: s.coverage, simulated: s.simulated, modelVersion: ATTENTION_MODEL_VERSION, capturedAt: at,
        });
      }
    }
    await db.transaction(async (tx) => {
      for (let i = 0; i < snapRows.length; i += 500) await tx.insert(schema.attentionSnapshots).values(snapRows.slice(i, i + 500));
    });
    this.ctx.world.invalidate();
    return snapRows.length;
  }

  async leaderboard(sort: 'attention' | 'momentum' | 'community' | 'market' | 'composite', category: string | undefined, limit: number): Promise<LeaderboardRow[]> {
    const world = await this.ctx.world.get();
    const list = [...world.attention.entries()].map(([slug, brief]) => ({ brief, human: world.humanRefs.get(slug) })).filter((x) => x.human && (!category || x.human.category === category));
    list.sort((a, b) => (b.brief[sort] ?? -1) - (a.brief[sort] ?? -1) || a.human!.slug.localeCompare(b.human!.slug));
    return list.slice(0, limit).map((x, i) => ({ ...x.brief, rank: i + 1, human: x.human! }));
  }

  async snapshot(slug: string): Promise<AttentionSnapshot | null> {
    const { db } = this.ctx;
    const world = await this.ctx.world.get();
    const human = world.humanRefs.get(slug);
    if (!human) return null;
    const [snap] = await rows<{ id: number; attention: number; momentum: number; community: number; market: number; composite: number | null; confidence: number; coverage: number; component_coverage: Record<string, number>; simulated: boolean; model_version: string; captured_at: Date | string }>(
      db, sql`SELECT * FROM attention_snapshots WHERE human_id = ${slug} ORDER BY captured_at DESC LIMIT 1`);
    if (!snap) return null;
    const at = new Date(snap.captured_at);
    const src = await db.select().from(schema.attentionSources).where(sql`${schema.attentionSources.snapshotId} = ${snap.id}`);
    const prior = async (ms: number) => (await rows<{ attention: number; momentum: number; community: number; market: number }>(
      db, sql`SELECT attention, momentum, community, market FROM attention_snapshots WHERE human_id = ${slug} AND captured_at <= ${sql`${new Date(at.getTime() - ms).toISOString()}::timestamptz`} ORDER BY captured_at DESC LIMIT 1`))[0] ?? null;
    const [h1, h24, d7, d30] = [await prior(HOUR), await prior(DAY), await prior(7 * DAY), await prior(30 * DAY - HOUR)];
    const keys: ComponentKey[] = ['attention', 'momentum', 'community', 'market'];
    const diff = (k: ComponentKey, p: Record<string, number> | null) => (p ? round2(Number(snap[k]) - Number(p[k])) : null);
    return {
      human, modelVersion: snap.model_version, capturedAt: iso(at),
      components: keys.map((k) => ({
        key: k, label: COMPONENT_META[k].label, definition: COMPONENT_META[k].definition, value: Number(snap[k]),
        change: { h1: diff(k, h1), h24: diff(k, h24), d7: diff(k, d7), d30: diff(k, d30) },
        coverage: Math.min(1, Math.max(0, Number(snap.component_coverage?.[k] ?? snap.coverage))),
        sources: src.filter((s) => s.component === (k === 'momentum' ? 'attention' : k)).map((s) => ({ provider: s.provider, metric: s.metric, value: s.value, unit: s.unit, sourceTimestamp: iso(s.sourceTimestamp), simulated: s.simulated })),
      })),
      composite: snap.composite === null ? null : { value: Number(snap.composite), formula: COMPOSITE_FORMULA },
      confidence: Number(snap.confidence), coverage: Number(snap.coverage), simulated: snap.simulated, disclaimer: ATTENTION_DISCLAIMER,
    };
  }

  async history(slug: string, window: '24h' | '7d' | '30d'): Promise<AttentionHistory> {
    const span = window === '24h' ? DAY : window === '7d' ? 7 * DAY : 30 * DAY;
    const bucketSec = sql.raw(String(window === '24h' ? 600 : window === '7d' ? 3600 : 4 * 3600));
    const since = sql`${new Date(this.ctx.clock() - span).toISOString()}::timestamptz`;
    const r = await rows<{ captured_at: Date | string; attention: number; momentum: number; community: number; market: number; composite: number | null; confidence: number }>(this.ctx.db, sql`
      SELECT DISTINCT ON (floor(extract(epoch FROM captured_at) / ${bucketSec})) captured_at, attention, momentum, community, market, composite, confidence
      FROM attention_snapshots WHERE human_id = ${slug} AND captured_at > ${since}
      ORDER BY floor(extract(epoch FROM captured_at) / ${bucketSec}), captured_at DESC`);
    return {
      humanId: slug, modelVersion: ATTENTION_MODEL_VERSION, window,
      points: r.map((p) => ({ t: iso(new Date(p.captured_at)), attention: Number(p.attention), momentum: Number(p.momentum), community: Number(p.community), market: Number(p.market), composite: p.composite === null ? null : Number(p.composite), confidence: Number(p.confidence) })),
    };
  }
}
