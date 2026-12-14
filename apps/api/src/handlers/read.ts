/** Read endpoints: overview, search, humans, coins, markets, trades, ecosystems, attention, rewards, portfolio, studio, ops. */
import { desc, eq, or, sql } from 'drizzle-orm';
import {
  ATTENTION_MODEL_VERSION, CANDLE_INTERVALS, NATIVE_MINT, SOL_DECIMALS, X18,
  type ActivityItem, type CoinSummary, type EcosystemGraph, type GraphEdge, type GraphNode, type HumanSummary, type MarketSnapshot,
} from '@kintra/shared';
import { rows, schema } from '../db/client';
import { ApiError, notFound, withChain } from '../errors';
import type { Handlers } from '../http/types';
import { wallet } from '../http/types';
import { PARSER_VERSION } from '../indexer/indexer';
import {
  associationRequestView, authorizationViews, claimViews, coinDetail, collaborationViews, humanBy, humanDetail, listTrades, verifyTrade,
} from '../services/views';
import { decodeCursor, encodeCursor, iso, pageOf } from '../util';

const bcmp = (a: string, b: string) => { const x = BigInt(a), y = BigInt(b); return x === y ? 0 : x > y ? -1 : 1; };
const has = (hay: string | null | undefined, q: string) => !!hay && hay.toLowerCase().includes(q);

export const readHandlers: Pick<Handlers,
  'overview' | 'search' | 'listHumans' | 'getHuman' | 'listAuthorizations' | 'listCoins' | 'getCoin' | 'getCandles' | 'getMarket' | 'listTrades' | 'getTrade'
  | 'listEcosystems' | 'getEcosystem' | 'getEcosystemGraph' | 'getEcosystemActivity' | 'listCollaborations' | 'attentionLeaderboard' | 'attentionHuman'
  | 'attentionHistory' | 'attentionModel' | 'getRewards' | 'getRewardHistory' | 'getDistribution' | 'getPortfolio' | 'getStudio' | 'opsStatus'> = {

  async overview({ ctx }) {
    const world = await ctx.world.get();
    const visible = [...world.coins.values()].filter((c) => c.moderation !== 'HIDDEN');
    const humans = [...world.humanSummaries.values()];
    let liquidity = 0n;
    for (const m of world.markets.values()) liquidity += BigInt(m.liquidityLamports);
    return {
      stats: {
        volume24hLamports: world.stats.volume24hLamports.toString(), trades24h: world.stats.trades24h, activeTraders24h: world.stats.activeTraders24h,
        humans: humans.length, coins: visible.length, graduated: [...world.markets.values()].filter((m) => m.progressBps >= 10_000 && ctx.indexer.pool(m.poolAddress)?.status === 'GRADUATED').length,
        liquidityLamports: liquidity.toString(),
      },
      trendingHumans: [...humans].sort((a, b) => bcmp(a.ecosystemVolume24hLamports, b.ecosystemVolume24hLamports)).slice(0, 6),
      trendingCoins: [...visible].sort((a, b) => bcmp(a.market.volume24hLamports, b.market.volume24hLamports)).slice(0, 8),
      newLaunches: [...visible].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8),
      ecosystems: world.ecosystems.slice(0, 6),
      recentTrades: (await listTrades(ctx, { limit: 20 })).items,
      attentionMovers: await ctx.attention.leaderboard('momentum', undefined, 6),
    };
  },

  async search({ ctx, query }) {
    const world = await ctx.world.get();
    const q = query.q.trim().toLowerCase();
    return {
      humans: [...world.humanRefs.values()].filter((h) => has(h.displayName, q) || has(h.slug, q) || has(h.symbol, q)).slice(0, 8),
      coins: [...world.coins.values()].filter((c) => c.moderation !== 'HIDDEN' && (has(c.name, q) || has(c.symbol, q) || c.mint.toLowerCase() === q)).slice(0, 12)
        .map((c) => ({ mint: c.mint, symbol: c.symbol, name: c.name, humanSlug: c.human.slug, humanName: c.human.displayName, relationship: c.relationship.status, imageSeed: c.imageSeed })),
    };
  },

  async listHumans({ ctx, query }) {
    const world = await ctx.world.get();
    const q = query.q?.trim().toLowerCase();
    let list: HumanSummary[] = [...world.humanSummaries.values()];
    if (q) list = list.filter((h) => has(h.displayName, q) || has(h.slug, q) || has(h.symbol, q) || has(h.bio, q));
    if (query.category) list = list.filter((h) => h.category === query.category);
    if (query.claimStatus) list = list.filter((h) => h.identityStatus === query.claimStatus);
    const cap = (h: HumanSummary) => h.market?.marketCapLamports ?? '0';
    const sorters: Record<string, (a: HumanSummary, b: HumanSummary) => number> = {
      marketCap: (a, b) => bcmp(cap(a), cap(b)),
      volume: (a, b) => bcmp(a.ecosystemVolume24hLamports, b.ecosystemVolume24hLamports),
      attention: (a, b) => (b.attention?.attention ?? -1) - (a.attention?.attention ?? -1),
      momentum: (a, b) => (b.attention?.momentum ?? -1) - (a.attention?.momentum ?? -1),
      recent: (a, b) => b.createdAt.localeCompare(a.createdAt),
      coins: (a, b) => b.coinCount - a.coinCount,
    };
    const s = sorters[query.sort ?? 'marketCap']!;
    list.sort((a, b) => s(a, b) || a.slug.localeCompare(b.slug));
    return pageOf(list, query.cursor, query.limit);
  },

  async getHuman({ ctx, params }) {
    return humanDetail(ctx, await ctx.world.get(), params.slug!);
  },

  async listAuthorizations({ ctx, params }) {
    humanBy(await ctx.world.get(), params.slug!);
    return authorizationViews(ctx, eq(schema.humanAuthorizations.humanId, params.slug!));
  },

  async listCoins({ ctx, query }) {
    const world = await ctx.world.get();
    const q = query.q?.trim().toLowerCase();
    let list: CoinSummary[] = [...world.coins.values()].filter((c) => c.moderation !== 'HIDDEN');
    if (q) list = list.filter((c) => has(c.name, q) || has(c.symbol, q) || has(c.human.displayName, q) || c.mint.toLowerCase() === q);
    if (query.humanId) list = list.filter((c) => c.human.id === query.humanId || c.human.slug === query.humanId);
    if (query.status) list = list.filter((c) => c.market.status === query.status);
    if (query.relationship) list = list.filter((c) => c.relationship.status === query.relationship);
    const sorters: Record<string, (a: CoinSummary, b: CoinSummary) => number> = {
      marketCap: (a, b) => bcmp(a.market.marketCapLamports, b.market.marketCapLamports),
      volume: (a, b) => bcmp(a.market.volume24hLamports, b.market.volume24hLamports),
      recent: (a, b) => b.createdAt.localeCompare(a.createdAt),
      progress: (a, b) => b.market.progressBps - a.market.progressBps,
      change: (a, b) => b.market.change24hBps - a.market.change24hBps,
    };
    const s = sorters[query.sort ?? 'volume']!;
    list.sort((a, b) => s(a, b) || a.mint.localeCompare(b.mint));
    return pageOf(list, query.cursor, query.limit);
  },

  async getCoin({ ctx, params }) {
    const world = await ctx.world.get();
    if (!world.coins.has(params.mint!)) {
      // a human token is not a community coin: point the client at the profile instead
      const human = [...world.humanRefs.values()].find((h) => h.mint === params.mint);
      if (human) throw new ApiError('NOT_FOUND', 'this mint is a human token, not a community coin', { humanSlug: human.slug });
    }
    return coinDetail(ctx, world, params.mint!);
  },

  async getMarket({ ctx, params }) {
    const m: MarketSnapshot | undefined = (await ctx.world.get()).markets.get(params.mint!);
    if (!m) throw notFound('market');
    return m;
  },

  async getCandles({ ctx, params, query }) {
    const mint = params.mint!;
    const pool = ctx.indexer.poolByMint(mint);
    if (!pool) throw notFound('market');
    const interval = query.interval ?? '15m';
    const denom = query.denom ?? 'SOL';
    if (!CANDLE_INTERVALS.includes(interval)) throw new ApiError('VALIDATION_FAILED', 'unknown interval');
    const limit = query.limit ?? 300;
    const r = await rows<{ t: number; o: string; h: string; l: string; c: string; v: string; n: number }>(ctx.db, sql`
      SELECT t, o::text AS o, h::text AS h, l::text AS l, c::text AS c, v::text AS v, n FROM candles
      WHERE mint = ${mint} AND interval = ${interval} AND denom = ${denom} ORDER BY t DESC LIMIT ${limit}`);
    return {
      mint, interval, denom, baseDecimals: ctx.indexer.decimalsOf(mint),
      quoteDecimals: denom === 'SOL' || pool.quoteMint === NATIVE_MINT ? SOL_DECIMALS : ctx.indexer.decimalsOf(pool.quoteMint),
      candles: r.reverse().map((x) => ({ t: Number(x.t), o: x.o, h: x.h, l: x.l, c: x.c, v: x.v, n: Number(x.n) })),
    };
  },

  async listTrades({ ctx, query }) {
    return listTrades(ctx, { mint: query.mint, wallet: query.wallet, humanSlug: query.humanId, cursor: query.cursor, limit: query.limit });
  },

  async getTrade({ ctx, params }) {
    return verifyTrade(ctx, params.signature!);
  },

  // ---------- ecosystems ----------

  async listEcosystems({ ctx, query }) {
    return (await ctx.world.get()).ecosystems.slice(0, query.limit ?? 50);
  },

  async getEcosystem({ ctx, params }) {
    const world = await ctx.world.get();
    return world.ecosystemBySlug.get(humanBy(world, params.humanId!).slug)!;
  },

  async getEcosystemGraph({ ctx, params }) {
    const world = await ctx.world.get();
    const root = humanBy(world, params.humanId!);
    const humanNode = (slug: string, isRoot: boolean): GraphNode => {
      const h = world.humanRefs.get(slug)!;
      const m = h.mint ? world.markets.get(h.mint) : undefined;
      return {
        id: `human:${slug}`, type: 'HUMAN', root: isRoot, label: h.displayName, symbol: h.symbol, slug, mint: h.mint, identityStatus: h.identityStatus, avatarSeed: h.avatarSeed,
        marketCapLamports: m?.marketCapLamports ?? '0', volume24hLamports: m?.volume24hLamports ?? '0', change24hBps: m?.change24hBps ?? 0,
      };
    };
    const nodes: GraphNode[] = [humanNode(root.slug, true)];
    const edges: GraphEdge[] = [];
    for (const c of world.coinsByHuman.get(root.slug) ?? []) {
      if (c.moderation === 'HIDDEN') continue;
      const row = world.coinRows.get(c.mint)!;
      nodes.push({
        id: `coin:${c.mint}`, type: 'COIN', root: false, label: c.name, symbol: c.symbol, slug: null, mint: c.mint, identityStatus: null, avatarSeed: c.imageSeed,
        marketCapLamports: c.market.marketCapLamports, volume24hLamports: c.market.volume24hLamports, change24hBps: c.market.change24hBps,
      });
      const st = c.relationship.status;
      edges.push({
        id: `coin:${c.mint}`, source: `human:${root.slug}`, target: `coin:${c.mint}`, relationshipType: 'COIN_ASSOCIATION', status: st,
        lineStyle: c.relationship.official ? 'official' : st === 'AUTHORIZATION_PENDING' ? 'pending' : st === 'REVOKED' || st === 'EXPIRED' ? 'revoked' : 'unofficial',
        authorizationId: c.relationship.authorizationId, since: c.createdAt,
        revokedAt: st === 'REVOKED' ? iso(row.relationshipRevokedAt ?? row.relationshipSince) : st === 'EXPIRED' ? c.relationship.since : null,
      });
    }
    const cl = schema.collaborations;
    for (const x of await ctx.db.select().from(cl).where(or(eq(cl.humanA, root.slug), eq(cl.humanB, root.slug)))) {
      const other = x.humanA === root.slug ? x.humanB : x.humanA;
      if (!world.humanRefs.has(other)) continue;
      if (!nodes.some((n) => n.id === `human:${other}`)) nodes.push(humanNode(other, false));
      edges.push({
        id: `collab:${x.id}`, source: `human:${x.humanA}`, target: `human:${x.humanB}`, relationshipType: 'COLLABORATION', status: x.status,
        lineStyle: x.status === 'ACTIVE' ? 'official' : x.status === 'PROPOSED' ? 'pending' : 'revoked', authorizationId: null, since: iso(x.createdAt),
        revokedAt: x.status === 'REVOKED' ? iso(x.updatedAt) : null,
      });
    }
    const graph: EcosystemGraph = { rootId: `human:${root.slug}`, nodes, edges, metrics: world.ecosystemBySlug.get(root.slug)!, reconciledAt: iso(world.builtAt) };
    return graph;
  },

  async getEcosystemActivity({ ctx, params, query }) {
    const root = humanBy(await ctx.world.get(), params.humanId!);
    const n = Math.min(100, Math.max(1, query.limit ?? 30));
    const before = decodeCursor(query.cursor);
    const a = schema.activity;
    const list = await ctx.db.select().from(a)
      .where(before ? sql`${a.humanSlug} = ${root.slug} AND (${a.seq}, ${a.id}) < (${Number(before.split('|')[0])}, ${before.split('|')[1] ?? ''})` : eq(a.humanSlug, root.slug))
      .orderBy(desc(a.seq), desc(a.id)).limit(n + 1);
    const page = list.slice(0, n);
    const last = page[page.length - 1];
    const items: ActivityItem[] = page.map((x) => ({ id: x.id, type: x.type as ActivityItem['type'], at: iso(x.at), slot: x.slot, signature: x.signature, title: x.title, detail: x.detail, mint: x.mint, humanSlug: x.humanSlug, wallet: x.wallet }));
    return { items, nextCursor: list.length > n && last ? Buffer.from(`${last.seq}|${last.id}`).toString('base64url') : null };
  },

  async listCollaborations({ ctx, query }) {
    const world = await ctx.world.get();
    return collaborationViews(ctx, world, query.humanId ? humanBy(world, query.humanId).slug : undefined);
  },

  // ---------- attention ----------

  async attentionLeaderboard({ ctx, query }) {
    const sort = query.sort ?? 'attention';
    const rowsOut = await ctx.attention.leaderboard(sort, query.category, query.limit ?? 50);
    return { modelVersion: ATTENTION_MODEL_VERSION, sort, capturedAt: rowsOut.reduce<string | null>((m, r) => (m === null || r.capturedAt > m ? r.capturedAt : m), null), rows: rowsOut };
  },

  async attentionHuman({ ctx, params }) {
    const world = await ctx.world.get();
    const snap = await ctx.attention.snapshot(humanBy(world, params.humanId!).slug);
    if (!snap) throw notFound('attention snapshot');
    return snap;
  },

  async attentionHistory({ ctx, params, query }) {
    return ctx.attention.history(humanBy(await ctx.world.get(), params.humanId!).slug, query.window ?? '7d');
  },

  async attentionModel({ ctx }) {
    return ctx.attention.model();
  },

  // ---------- rewards ----------

  async getRewards({ ctx, params }) { return ctx.rewards.view(params.wallet!); },
  async getRewardHistory({ ctx, params, query }) { return ctx.rewards.history(params.wallet!, query.cursor, query.limit); },
  async getDistribution({ ctx, params }) { return ctx.rewards.distribution(params.marketId!); },

  // ---------- portfolio / studio ----------

  async getPortfolio({ ctx, params }) {
    const world = await ctx.world.get();
    const owner = params.wallet!;
    const [lamports, accounts] = await withChain(async () => [await ctx.chain.getBalance(owner), await ctx.chain.getTokenAccounts(owner)] as const);
    let total = lamports;
    const holdings = accounts.flatMap((a) => {
      const t = ctx.indexer.token(a.mint), m = world.markets.get(a.mint);
      if (!t || !m) return [];
      const value = (a.amount * BigInt(m.priceLamportsX18)) / X18;
      total += value;
      return [{
        mint: a.mint, symbol: t.symbol, name: t.name, kind: t.kind, humanSlug: t.humanKey, imageSeed: world.coins.get(a.mint)?.imageSeed ?? world.humanRefs.get(t.humanKey)?.avatarSeed ?? a.mint.slice(0, 16),
        amount: a.amount.toString(), priceLamportsX18: m.priceLamportsX18, valueLamports: value.toString(), change24hBps: m.change24hBps,
      }];
    }).sort((a, b) => bcmp(a.valueLamports, b.valueLamports));
    return { wallet: owner, lamports: lamports.toString(), holdings, totalValueLamports: total.toString() };
  },

  async getStudio(req) {
    const { ctx } = req;
    const me = wallet(req);
    const world = await ctx.world.get();
    // "humans this wallet is the verified authority for" — confirmed against the chain, not the read model
    const mine: HumanSummary[] = [];
    for (const h of world.humans.values()) {
      if (h.authority !== me) continue;
      const onChain = await withChain(() => ctx.chain.getHuman(h.slug));
      if (onChain?.authority === me && onChain.identityStatus === 'IDENTITY_VERIFIED') mine.push(world.humanSummaries.get(h.slug)!);
    }
    const slugs = mine.map((h) => h.slug);
    const claims = await ctx.db.select().from(schema.humanClaims).where(eq(schema.humanClaims.claimantWallet, me)).orderBy(desc(schema.humanClaims.createdAt));
    const ar = schema.associationRequests;
    const incoming = slugs.length ? await ctx.db.select().from(ar).where(sql`${ar.humanId} IN (${sql.join(slugs.map((s) => sql`${s}`), sql`, `)})`).orderBy(desc(ar.createdAt)).limit(100) : [];
    const outgoing = await ctx.db.select().from(ar).where(eq(ar.requesterWallet, me)).orderBy(desc(ar.createdAt)).limit(100);
    const collabs = (await Promise.all(slugs.map((s) => collaborationViews(ctx, world, s)))).flat();
    return {
      wallet: me, humans: mine, claims: await claimViews(ctx, world, claims, () => true),
      authorizationsGranted: await authorizationViews(ctx, eq(schema.humanAuthorizations.grantor, me)),
      authorizationsReceived: await authorizationViews(ctx, eq(schema.humanAuthorizations.grantee, me)),
      incomingRequests: incoming.map((r) => associationRequestView(ctx, world, r)), outgoingRequests: outgoing.map((r) => associationRequestView(ctx, world, r)),
      coinsCreated: [...world.coins.values()].filter((c) => c.creatorWallet === me),
      collaborations: [...new Map(collabs.map((c) => [c.id, c])).values()],
    };
  },

  // ---------- ops ----------

  async opsStatus({ ctx }) {
    let dbOk = true;
    try { await rows(ctx.db, sql`SELECT 1`); } catch { dbOk = false; }
    const slot = await withChain(() => ctx.chain.getSlot());
    return {
      cluster: ctx.config.cluster, slot, tradingEnabled: ctx.config.tradingEnabled, uptimeSec: Math.round((Date.now() - ctx.startedAt) / 1000),
      indexer: {
        cursor: ctx.indexer.cursor, headSeq: ctx.indexer.headSeq(), lag: ctx.indexer.lag(), lastProcessedAt: ctx.indexer.lastProcessedAt ? iso(ctx.indexer.lastProcessedAt) : null,
        quarantined: await ctx.indexer.quarantinedCount(), parserVersion: PARSER_VERSION,
      },
      quotes: ctx.metrics.quoteStats(),
      transactions: await ctx.indexer.transactionStats(),
      realtime: { clients: ctx.gateway.clientCount, eventsPublished: ctx.metrics.eventsPublished },
      rewards: ctx.rewards.last,
      db: { ok: dbOk, driver: ctx.dbHandle.driver },
      simulatedActivity: ctx.simulatedActivity,
    };
  },
};

export { encodeCursor };
