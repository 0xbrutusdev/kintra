/**
 * World: the materialised read view every list/detail endpoint is served from.
 *
 * It is rebuilt from SQL read models (+ a handful of chain reads for facts that must never be
 * served from the database: authorization liveness and holder counts) whenever the indexer
 * has processed new transactions, and at least every few seconds so rolling 24h windows move.
 * Prices are composed at read time: a coin's effective SOL price = its pool price × the human
 * market price NOW, so a human-token trade immediately moves every linked coin.
 */
import { sql } from 'drizzle-orm';
import {
  ATTENTION_MODEL_VERSION, NATIVE_MINT, RELATIONSHIP_COPY, TOKEN_TOTAL_SUPPLY, X18, changeBps, composePriceX18, graduationProgressBps,
  isAuthorizationLive, spotPriceX18,
  type AttentionBrief, type AuthorizationAccount, type CoinSummary, type EcosystemSummary, type HumanAccount, type HumanCategory, type HumanRef,
  type HumanSummary, type IdentityStatus, type MarketSnapshot, type RelationshipLabel, type RelationshipStatus,
} from '@kintra/shared';
import type { AppContext } from '../context';
import { rows, schema } from '../db/client';
import type { PoolState } from '../indexer/indexer';
import { SYSTEM_ACCOUNTS } from '../chain/txs';
import { iso } from '../util';

export const STALE_LAG_THRESHOLD = 25;
const MAX_AGE_MS = 5_000;
const DAY_MS = 86_400_000;

type HumanRow = typeof schema.humans.$inferSelect;
type CoinRow = typeof schema.coins.$inferSelect;

export interface World {
  builtAt: number;
  stale: boolean;
  humans: Map<string, HumanRow>;
  humanRefs: Map<string, HumanRef>;
  humanSummaries: Map<string, HumanSummary>;
  /** by base mint */
  markets: Map<string, MarketSnapshot>;
  marketsByPool: Map<string, MarketSnapshot>;
  coins: Map<string, CoinSummary>;
  coinRows: Map<string, CoinRow>;
  coinsByHuman: Map<string, CoinSummary[]>;
  ecosystems: EcosystemSummary[];
  ecosystemBySlug: Map<string, EcosystemSummary>;
  attention: Map<string, AttentionBrief>;
  stats: { volume24hLamports: bigint; trades24h: number; activeTraders24h: number };
  poolAddresses: Set<string>;
}

export function relationshipLabel(
  status: RelationshipStatus, authorizationId: string | null, since: Date, official: boolean,
): RelationshipLabel {
  return { status, official, authorizationId, since: iso(since), disclosure: RELATIONSHIP_COPY[status]!.disclosure };
}

/**
 * Relationship label from the read model + CHAIN authorization state.
 * `official` is true only for AUTHORIZED / OFFICIAL_PARTNERSHIP whose TOKEN_ASSOCIATION grant is
 * live on-chain right now and whose grantor is still the human's verified authority.
 */
export function resolveRelationship(
  coin: Pick<CoinRow, 'relationshipStatus' | 'relationshipAuthorizationId' | 'relationshipSince' | 'creatorWallet' | 'mint'>,
  auth: AuthorizationAccount | null, human: HumanAccount | null, hasPendingRequest: boolean, nowSec: number,
): RelationshipLabel {
  let status = coin.relationshipStatus as RelationshipStatus;
  let official = false;
  if (status === 'AUTHORIZED' || status === 'OFFICIAL_PARTNERSHIP') {
    if (!auth || auth.revokedAt !== null) status = 'REVOKED';
    else if (auth.expiresAt !== null && auth.expiresAt <= nowSec) status = 'EXPIRED';
    else {
      official = isAuthorizationLive(auth, nowSec) && auth.scope === 'TOKEN_ASSOCIATION' && auth.grantee === coin.creatorWallet
        && (auth.mint === null || auth.mint === coin.mint) && human !== null && human.identityStatus === 'IDENTITY_VERIFIED'
        && human.authority !== null && human.authority === auth.grantor;
    }
  } else if (status === 'COMMUNITY_ASSOCIATED' && hasPendingRequest) {
    status = 'AUTHORIZATION_PENDING'; // read-model overlay; the chain still says COMMUNITY_ASSOCIATED
  }
  return relationshipLabel(status, coin.relationshipAuthorizationId, coin.relationshipSince, official);
}

export class WorldService {
  private current: World | null = null;
  private building: Promise<World> | null = null;
  private dirty = true;

  constructor(private ctx: AppContext) {}

  invalidate(): void { this.dirty = true; }

  async get(): Promise<World> {
    const now = this.ctx.clock();
    if (this.current && !this.dirty && now - this.current.builtAt < MAX_AGE_MS) return this.current;
    if (!this.building) {
      this.dirty = false;
      this.building = this.build().then((w) => { this.current = w; return w; }).finally(() => { this.building = null; });
    }
    return this.building;
  }

  snapshotOf(p: PoolState, humanPriceX18: bigint, extra: { volume: bigint; trades: number; ref: bigint | null; holders: number }, stale: boolean): MarketSnapshot {
    const priceX18 = spotPriceX18(p);
    const priceLamportsX18 = p.quoteMint === NATIVE_MINT ? priceX18 : composePriceX18(priceX18, humanPriceX18);
    const real = p.quoteReserve - p.virtualQuoteReserve;
    return {
      poolAddress: p.address, kind: p.kind, status: p.paused ? 'PAUSED' : p.status, baseMint: p.baseMint, quoteMint: p.quoteMint,
      quoteSymbol: this.ctx.indexer.symbolOf(p.quoteMint), baseReserve: p.baseReserve.toString(), quoteReserve: p.quoteReserve.toString(),
      virtualQuoteReserve: p.virtualQuoteReserve.toString(), realQuoteReserve: real.toString(), graduationThreshold: p.graduationThreshold.toString(),
      progressBps: p.status === 'GRADUATED' ? 10_000 : graduationProgressBps(real, p.graduationThreshold), feeBps: p.feeBps, feeConfigVersion: p.feeConfigVersion,
      priceX18: priceX18.toString(), priceLamportsX18: priceLamportsX18.toString(),
      marketCapLamports: ((priceLamportsX18 * TOKEN_TOTAL_SUPPLY) / X18).toString(),
      liquidityLamports: (p.quoteMint === NATIVE_MINT ? real : (real * humanPriceX18) / X18).toString(),
      volume24hLamports: extra.volume.toString(), trades24h: extra.trades,
      change24hBps: extra.ref && extra.ref > 0n ? Math.max(-10_000_000, Math.min(10_000_000, changeBps(extra.ref, priceLamportsX18))) : 0,
      holders: extra.holders, updatedSlot: p.updatedSlot, updatedAt: iso(p.updatedAt), stale,
    };
  }

  private async build(): Promise<World> {
    const { db, chain, indexer } = this.ctx;
    const now = this.ctx.clock();
    const nowSec = Math.floor(now / 1000);
    const sinceDate = new Date(now - DAY_MS);
    const since = sql`${sinceDate.toISOString()}::timestamptz`;
    const cut = Math.floor((now - DAY_MS) / 1000);
    const stale = indexer.lag() > STALE_LAG_THRESHOLD;

    const [humanRows, coinRows, metaRows, modRows, pendingRows, legStats, traderStats, overall, refOld, refFirst, attNow, attOld, collabRows] = [
      await db.select().from(schema.humans),
      await db.select().from(schema.coins),
      await db.select().from(schema.coinMetadata),
      await db.select().from(schema.coinModeration),
      await rows<{ mint: string }>(db, sql`SELECT mint FROM association_requests WHERE status = 'PENDING'`),
      await rows<{ pool: string; v: string; n: string }>(db, sql`SELECT pool, sum(volume_lamports)::text AS v, count(*)::text AS n FROM trade_legs WHERE block_time > ${since} GROUP BY pool`),
      await rows<{ human_key: string; n: string }>(db, sql`SELECT human_key, count(DISTINCT wallet)::text AS n FROM trades WHERE block_time > ${since} AND status = 'CONFIRMED' GROUP BY human_key`),
      await rows<{ v: string | null; n: string; w: string }>(db, sql`SELECT sum(volume_lamports)::text AS v, count(*)::text AS n, count(DISTINCT wallet)::text AS w FROM trades WHERE block_time > ${since} AND status = 'CONFIRMED'`),
      await rows<{ mint: string; c: string }>(db, sql`SELECT DISTINCT ON (mint) mint, c::text AS c FROM candles WHERE interval = '5m' AND denom = 'SOL' AND t <= ${cut} ORDER BY mint, t DESC`),
      await rows<{ mint: string; o: string }>(db, sql`SELECT DISTINCT ON (mint) mint, o::text AS o FROM candles WHERE interval = '1d' AND denom = 'SOL' ORDER BY mint, t ASC`),
      await rows<{ human_id: string; attention: number; momentum: number; community: number; market: number; composite: number | null; confidence: number; coverage: number; simulated: boolean; model_version: string; captured_at: Date | string }>(
        db, sql`SELECT DISTINCT ON (human_id) human_id, attention, momentum, community, market, composite, confidence, coverage, simulated, model_version, captured_at FROM attention_snapshots ORDER BY human_id, captured_at DESC`),
      await rows<{ human_id: string; attention: number }>(db, sql`SELECT DISTINCT ON (human_id) human_id, attention FROM attention_snapshots WHERE captured_at <= ${since} ORDER BY human_id, captured_at DESC`),
      await rows<{ human_a: string; human_b: string }>(db, sql`SELECT human_a, human_b FROM collaborations WHERE status = 'ACTIVE'`),
    ];

    const pools = indexer.allPools();
    const poolAddresses = new Set(pools.map((p) => p.address));
    const legBy = new Map(legStats.map((r) => [r.pool, { v: BigInt(r.v ?? '0'), n: Number(r.n) }]));
    const ref = new Map<string, bigint>();
    for (const r of refFirst) ref.set(r.mint, BigInt(r.o));
    for (const r of refOld) ref.set(r.mint, BigInt(r.c));

    // holders: chain token accounts, excluding pools and program vaults
    const holders = new Map<string, number>();
    await Promise.all(pools.map(async (p) => {
      try {
        const h = await chain.getTokenHolders(p.baseMint, 10_000);
        const excluded = h.holders.filter((x) => poolAddresses.has(x.owner) || SYSTEM_ACCOUNTS.has(x.owner)).length;
        holders.set(p.baseMint, Math.max(0, h.holderCount - excluded));
      } catch { holders.set(p.baseMint, 0); }
    }));

    const markets = new Map<string, MarketSnapshot>();
    const marketsByPool = new Map<string, MarketSnapshot>();
    const humanPrice = (quoteMint: string) => { const hp = indexer.poolByMint(quoteMint); return hp ? spotPriceX18(hp) : 0n; };
    for (const p of pools) {
      const st = legBy.get(p.address);
      const snap = this.snapshotOf(p, p.quoteMint === NATIVE_MINT ? X18 : humanPrice(p.quoteMint), { volume: st?.v ?? 0n, trades: st?.n ?? 0, ref: ref.get(p.baseMint) ?? null, holders: holders.get(p.baseMint) ?? 0 }, stale);
      markets.set(p.baseMint, snap); marketsByPool.set(p.address, snap);
    }

    const humans = new Map(humanRows.map((h) => [h.slug, h]));
    const humanRefs = new Map<string, HumanRef>();
    for (const h of humanRows) {
      humanRefs.set(h.slug, {
        id: h.id, slug: h.slug, displayName: h.displayName, category: h.category as HumanCategory, identityStatus: h.identityStatus as IdentityStatus,
        mint: h.mint, symbol: h.mint ? indexer.token(h.mint)?.symbol ?? null : null, avatarSeed: h.avatarSeed,
      });
    }

    // relationship labels need CHAIN state for anything that claims to be official
    const authCache = new Map<string, AuthorizationAccount | null>();
    const humanCache = new Map<string, HumanAccount | null>();
    const pending = new Set(pendingRows.map((r) => r.mint));
    const meta = new Map(metaRows.map((m) => [m.mint, m]));
    const moderation = new Map(modRows.map((m) => [m.mint, m.state]));
    const coins = new Map<string, CoinSummary>();
    const coinsByHuman = new Map<string, CoinSummary[]>();
    for (const c of coinRows) {
      const market = markets.get(c.mint);
      const human = humanRefs.get(c.humanId);
      if (!market || !human) continue;
      let auth: AuthorizationAccount | null = null, hum: HumanAccount | null = null;
      if ((c.relationshipStatus === 'AUTHORIZED' || c.relationshipStatus === 'OFFICIAL_PARTNERSHIP') && c.relationshipAuthorizationId) {
        const id = c.relationshipAuthorizationId;
        if (!authCache.has(id)) authCache.set(id, await chain.getAuthorization(id));
        if (!humanCache.has(c.humanId)) humanCache.set(c.humanId, await chain.getHuman(c.humanId));
        auth = authCache.get(id) ?? null; hum = humanCache.get(c.humanId) ?? null;
      }
      const m = meta.get(c.mint);
      const summary: CoinSummary = {
        mint: c.mint, name: m?.name ?? indexer.token(c.mint)?.name ?? '', symbol: m?.symbol ?? indexer.symbolOf(c.mint), description: m?.description ?? '',
        imageSeed: m?.imageSeed ?? c.mint.slice(0, 16), creatorWallet: c.creatorWallet, human,
        relationship: resolveRelationship(c, auth, hum, pending.has(c.mint), nowSec), market,
        moderation: (moderation.get(c.mint) as CoinSummary['moderation']) ?? 'VISIBLE', createdAt: iso(c.createdAt), createdSignature: c.createdSignature,
      };
      coins.set(c.mint, summary);
      (coinsByHuman.get(c.humanId) ?? coinsByHuman.set(c.humanId, []).get(c.humanId)!).push(summary);
    }

    const attOldBy = new Map(attOld.map((r) => [r.human_id, Number(r.attention)]));
    const attention = new Map<string, AttentionBrief>();
    for (const r of attNow) {
      const old = attOldBy.get(r.human_id);
      attention.set(r.human_id, {
        attention: Number(r.attention), momentum: Number(r.momentum), community: Number(r.community), market: Number(r.market),
        composite: r.composite === null ? null : Number(r.composite), confidence: Number(r.confidence), coverage: Number(r.coverage),
        change24h: old === undefined ? null : Number(r.attention) - old, modelVersion: r.model_version ?? ATTENTION_MODEL_VERSION,
        capturedAt: iso(new Date(r.captured_at)), simulated: r.simulated,
      });
    }

    const traders = new Map(traderStats.map((r) => [r.human_key, Number(r.n)]));
    const collabCount = new Map<string, number>();
    for (const c of collabRows) for (const k of [c.human_a, c.human_b]) collabCount.set(k, (collabCount.get(k) ?? 0) + 1);

    const humanSummaries = new Map<string, HumanSummary>();
    const ecosystems: EcosystemSummary[] = [];
    for (const h of humanRows) {
      const refH = humanRefs.get(h.slug)!;
      const market = h.mint ? markets.get(h.mint) ?? null : null;
      const linked = (coinsByHuman.get(h.slug) ?? []).filter((c) => c.moderation !== 'HIDDEN');
      let vol = BigInt(market?.volume24hLamports ?? '0'), liq = BigInt(market?.liquidityLamports ?? '0'), cap = BigInt(market?.marketCapLamports ?? '0');
      for (const c of linked) { vol += BigInt(c.market.volume24hLamports); liq += BigInt(c.market.liquidityLamports); cap += BigInt(c.market.marketCapLamports); }
      const official = linked.filter((c) => c.relationship.official).length;
      humanSummaries.set(h.slug, {
        ...refH, bio: h.bio, isFictional: h.isFictional, market, coinCount: linked.length, officialCoinCount: official,
        ecosystemVolume24hLamports: vol.toString(), attention: attention.get(h.id) ?? null, createdAt: iso(h.createdAt),
      });
      ecosystems.push({
        human: refH, rank: 0, coinCount: linked.length, officialCoinCount: official, collaborationCount: collabCount.get(h.slug) ?? 0,
        volume24hLamports: vol.toString(), liquidityLamports: liq.toString(), marketCapLamports: cap.toString(), traders24h: traders.get(h.slug) ?? 0,
      });
    }
    const cmp = (a: bigint, b: bigint) => (a === b ? 0 : a > b ? -1 : 1);
    ecosystems.sort((a, b) => cmp(BigInt(a.volume24hLamports), BigInt(b.volume24hLamports)) || cmp(BigInt(a.marketCapLamports), BigInt(b.marketCapLamports)) || a.human.slug.localeCompare(b.human.slug));
    ecosystems.forEach((e, i) => { e.rank = i + 1; });

    return {
      builtAt: now, stale, humans, humanRefs, humanSummaries, markets, marketsByPool, coins, coinRows: new Map(coinRows.map((c) => [c.mint, c])), coinsByHuman,
      ecosystems, ecosystemBySlug: new Map(ecosystems.map((e) => [e.human.slug, e])), attention,
      stats: { volume24hLamports: BigInt(overall[0]?.v ?? '0'), trades24h: Number(overall[0]?.n ?? 0), activeTraders24h: Number(overall[0]?.w ?? 0) },
      poolAddresses,
    };
  }
}
