/** Shared DTO builders over the read models. */
import { desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import {
  GRADUATED_FEE_BPS, IDENTITY_COPY, RISK_DISCLOSURES, TOKEN_TOTAL_SUPPLY, classifyFailure,
  type AssociationRequest, type AuthorizationView, type ClaimView, type CoinDetail, type CollaborationView, type ConfirmedTransaction,
  type HumanDetail, type HumanRef, type ReportView, type Trade, type TradeVerification,
} from '@kintra/shared';
import type { AppContext } from '../context';
import { rows, schema } from '../db/client';
import { notFound, withChain } from '../errors';
import { SYSTEM_ACCOUNTS, deltaViews, txErrorView } from '../chain/txs';
import { tradeRowToDto } from '../indexer/indexer';
import { decodeCursor, encodeCursor, iso } from '../util';
import { feeRecipients } from './rewards';
import type { World } from './world';

type AuthRow = typeof schema.humanAuthorizations.$inferSelect;
type ClaimRow = typeof schema.humanClaims.$inferSelect;
type ReqRow = typeof schema.associationRequests.$inferSelect;
type ReportRow = typeof schema.reports.$inferSelect;

/** Resolve `humanId` path/query values: id and slug are the same string in this build. */
export function humanBy(world: World, idOrSlug: string): HumanRef {
  const h = world.humanRefs.get(idOrSlug);
  if (!h) throw notFound('human');
  return h;
}

export function authorizationView(ctx: AppContext, a: AuthRow): AuthorizationView {
  const now = ctx.clock();
  return {
    id: a.id, humanSlug: a.humanId, grantor: a.grantor, grantee: a.grantee, scope: a.scope as AuthorizationView['scope'], mint: a.mint,
    mintSymbol: a.mint ? ctx.indexer.token(a.mint)?.symbol ?? null : null, expiresAt: a.expiresAt ? iso(a.expiresAt) : null, revokedAt: a.revokedAt ? iso(a.revokedAt) : null,
    status: a.revokedAt ? 'REVOKED' : a.expiresAt && a.expiresAt.getTime() <= now ? 'EXPIRED' : 'ACTIVE', createdAt: iso(a.createdAt), createdSignature: a.createdSignature,
  };
}

export async function authorizationViews(ctx: AppContext, where: SQL): Promise<AuthorizationView[]> {
  const r = await ctx.db.select().from(schema.humanAuthorizations).where(where).orderBy(desc(schema.humanAuthorizations.createdSlot));
  return r.map((a) => authorizationView(ctx, a));
}

export async function collaborationViews(ctx: AppContext, world: World, slug?: string): Promise<CollaborationView[]> {
  const c = schema.collaborations;
  const list = await ctx.db.select().from(c).where(slug ? or(eq(c.humanA, slug), eq(c.humanB, slug)) : undefined).orderBy(desc(c.updatedAt));
  if (list.length === 0) return [];
  const notes = await ctx.db.select().from(schema.collaborationNotes).where(inArray(schema.collaborationNotes.collabId, list.map((x) => x.id)));
  const noteBy = new Map(notes.map((n) => [n.collabId, n.note]));
  const out: CollaborationView[] = [];
  for (const x of list) {
    const a = world.humanRefs.get(x.humanA), b = world.humanRefs.get(x.humanB);
    if (!a || !b) continue;
    out.push({ id: x.id, humanA: a, humanB: b, status: x.status as CollaborationView['status'], note: noteBy.get(x.id) ?? '', proposedBy: x.proposedBy, createdAt: iso(x.createdAt), updatedAt: iso(x.updatedAt), signature: x.signature });
  }
  return out;
}

/** `evidenceRef` is returned only when `showEvidence` (claimant or admin). */
export async function claimViews(ctx: AppContext, world: World, claims: ClaimRow[], showEvidence: (c: ClaimRow) => boolean): Promise<ClaimView[]> {
  if (claims.length === 0) return [];
  const hist = await ctx.db.select().from(schema.humanClaimHistory).where(inArray(schema.humanClaimHistory.claimId, claims.map((c) => c.id))).orderBy(schema.humanClaimHistory.id);
  const out: ClaimView[] = [];
  for (const c of claims) {
    const human = world.humanRefs.get(c.humanId);
    if (!human) continue;
    out.push({
      id: c.id, human, claimantWallet: c.claimantWallet, status: c.status as ClaimView['status'], evidenceCategory: c.evidenceCategory as ClaimView['evidenceCategory'],
      evidenceRef: showEvidence(c) ? c.evidenceRef : null, statement: c.statement, representative: c.representative, decisionReason: c.decisionReason, reviewedBy: c.reviewedBy,
      createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt),
      history: hist.filter((h) => h.claimId === c.id).map((h) => ({ at: iso(h.at), actor: h.actor, action: h.action, note: h.note })),
    });
  }
  return out;
}

export function associationRequestView(ctx: AppContext, world: World, r: ReqRow): AssociationRequest {
  return {
    id: r.id, human: humanBy(world, r.humanId), requesterWallet: r.requesterWallet, mint: r.mint, mintSymbol: ctx.indexer.symbolOf(r.mint),
    requestedStatus: r.requestedStatus as AssociationRequest['requestedStatus'], note: r.note, status: r.status as AssociationRequest['status'],
    createdAt: iso(r.createdAt), decidedAt: r.decidedAt ? iso(r.decidedAt) : null,
  };
}

export function reportView(r: ReportRow): ReportView {
  return {
    id: r.id, type: r.type as ReportView['type'], humanSlug: r.humanSlug, mint: r.mint, reporterWallet: r.reporterWallet, details: r.details,
    status: r.status as ReportView['status'], resolution: r.resolution, createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
  };
}

// ---------- trades ----------

type TradeSel = typeof schema.trades.$inferSelect;

export async function tradesToDto(ctx: AppContext, list: TradeSel[]): Promise<Trade[]> {
  if (list.length === 0) return [];
  const legs = await ctx.db.select().from(schema.tradeLegs).where(inArray(schema.tradeLegs.tradeId, list.map((t) => t.id)));
  const by = new Map<string, (typeof legs)[number][]>();
  for (const l of legs) (by.get(l.tradeId) ?? by.set(l.tradeId, []).get(l.tradeId)!).push(l);
  return list.map((t) => tradeRowToDto(t, by.get(t.id) ?? [], ctx.indexer.symbolOf(t.mint)));
}

export async function listTrades(ctx: AppContext, f: { mint?: string; wallet?: string; humanSlug?: string; cursor?: string; limit?: number }): Promise<{ items: Trade[]; nextCursor: string | null }> {
  const t = schema.trades;
  const n = Math.min(100, Math.max(1, f.limit ?? 30));
  const before = Number(decodeCursor(f.cursor) ?? 0) || null;
  const conds: SQL[] = [sql`${t.status} = 'CONFIRMED'`];
  if (f.mint) {
    // a market's tape includes routed trades that crossed its pool (e.g. the human-token leg of a coin trade)
    const pool = ctx.indexer.poolByMint(f.mint)?.address ?? '';
    conds.push(sql`(${t.mint} = ${f.mint} OR ${t.id} IN (SELECT trade_id FROM trade_legs WHERE pool = ${pool}))`);
  }
  if (f.wallet) conds.push(sql`${t.wallet} = ${f.wallet}`);
  if (f.humanSlug) conds.push(sql`${t.humanKey} = ${f.humanSlug}`);
  if (before) conds.push(sql`${t.seq} < ${before}`);
  const list = await ctx.db.select().from(t).where(sql.join(conds, sql` AND `)).orderBy(desc(t.seq), desc(t.id)).limit(n + 1);
  const page = list.slice(0, n);
  return { items: await tradesToDto(ctx, page), nextCursor: list.length > n ? encodeCursor(page[page.length - 1]!.seq) : null };
}

/**
 * Verification of a signature. Everything is derived from the CHAIN transaction (status,
 * error, balance deltas); the indexed trade row is attached after the indexer has processed
 * that transaction. Never reads the quote. Idempotent.
 */
export async function verifyTrade(ctx: AppContext, signature: string): Promise<TradeVerification> {
  const tx: ConfirmedTransaction | null = await withChain(() => ctx.chain.getTransaction(signature));
  if (!tx) return { signature, state: 'NOT_FOUND', slot: null, error: null, balanceDeltas: [], trade: null };
  await ctx.indexer.waitFor(tx.seq);
  const [row] = await ctx.db.select().from(schema.trades).where(eq(schema.trades.id, signature));
  const trade = row ? (await tradesToDto(ctx, [row]))[0]! : null;
  return {
    signature, state: tx.status === 'confirmed' ? 'CONFIRMED' : 'FAILED', slot: tx.slot, error: txErrorView(tx.error),
    balanceDeltas: await deltaViews(ctx, tx.balanceDeltas), trade,
  };
}

// ---------- details ----------

export async function humanDetail(ctx: AppContext, world: World, slug: string): Promise<HumanDetail> {
  const summary = world.humanSummaries.get(slug);
  const row = world.humans.get(slug);
  if (!summary || !row) throw notFound('human');
  const [approved] = await ctx.db.select({ c: schema.humanClaims.evidenceCategory }).from(schema.humanClaims)
    .where(sql`${schema.humanClaims.humanId} = ${slug} AND ${schema.humanClaims.status} = 'APPROVED'`).orderBy(desc(schema.humanClaims.updatedAt)).limit(1);
  const vault = await withChain(() => ctx.chain.getHumanVault(slug));
  const disclosures = [
    IDENTITY_COPY[row.identityStatus]?.disclosure ?? '',
    'Identity status and token relationship are separate: check the relationship label on every linked token.',
    ...(row.isFictional ? ['This is a fictional demo profile on a simulated cluster. It does not represent a real person.'] : []),
    RISK_DISCLOSURES[4],
  ].filter(Boolean);
  return {
    ...summary, links: row.links, evidenceCategory: row.identityStatus === 'IDENTITY_VERIFIED' || row.identityStatus === 'DISPUTED' ? approved?.c ?? null : null,
    authority: row.authority, verifiedAt: row.verifiedAt ? iso(row.verifiedAt) : null, registryVersion: row.registryVersion,
    linkedCoins: (world.coinsByHuman.get(slug) ?? []).filter((c) => c.moderation !== 'HIDDEN').sort((a, b) => (BigInt(b.market.marketCapLamports) > BigInt(a.market.marketCapLamports) ? 1 : -1)),
    authorizations: await authorizationViews(ctx, eq(schema.humanAuthorizations.humanId, slug)),
    collaborations: await collaborationViews(ctx, world, slug),
    humanVault: ctx.rewards.balanceViews(world, vault), disclosures,
  };
}

export async function coinDetail(ctx: AppContext, world: World, mint: string): Promise<CoinDetail> {
  const coin = world.coins.get(mint);
  if (!coin) throw notFound('coin');
  const humanMarket = coin.human.mint ? world.markets.get(coin.human.mint) : undefined;
  if (!humanMarket) throw notFound('human market');
  const pool = ctx.indexer.poolByMint(mint)!;
  const all = await withChain(() => ctx.chain.getTokenHolders(mint, 10_000));
  const real = all.holders.filter((h) => !world.poolAddresses.has(h.owner) && !SYSTEM_ACCOUNTS.has(h.owner));
  const circulating = real.reduce((s, h) => s + h.amount, 0n);
  const share = (a: bigint) => (circulating > 0n ? Number((a * 10_000n) / circulating) : 0);
  const [cfg] = await ctx.db.select().from(schema.launchConfigs).where(eq(schema.launchConfigs.mint, mint));
  const [meta] = await ctx.db.select().from(schema.coinMetadata).where(eq(schema.coinMetadata.mint, mint));
  const history = await ctx.db.select().from(schema.relationshipEvents).where(eq(schema.relationshipEvents.mint, mint)).orderBy(schema.relationshipEvents.id);
  return {
    ...coin, humanMarket,
    holders: real.slice(0, 20).map((h) => ({ owner: h.owner, amount: h.amount.toString(), shareBps: share(h.amount), label: h.owner === coin.creatorWallet ? 'Creator' : null })),
    holderCount: real.length,
    top10ConcentrationBps: Math.min(10_000, share(real.slice(0, 10).reduce((s, h) => s + h.amount, 0n))),
    feeSplit: feeRecipients(pool, false, ctx.chain.operator),
    graduatedFeeBps: GRADUATED_FEE_BPS,
    graduatedFeeSplit: feeRecipients(pool, true, ctx.chain.operator),
    launchConfig: {
      virtualQuoteReserve: String(cfg?.virtualQuoteReserve ?? pool.virtualQuoteReserve), graduationThreshold: String(cfg?.graduationThreshold ?? pool.graduationThreshold),
      feeBps: cfg?.feeBps ?? pool.bondingFeeBps, feeConfigVersion: cfg?.feeConfigVersion ?? pool.feeConfigVersion,
    },
    links: meta?.links ?? [],
    relationshipHistory: history.map((e) => ({ at: iso(e.at), slot: e.slot, signature: e.signature, previous: e.previous as never, status: e.status as never, authorizationId: e.authorizationId, setBy: e.setBy })),
    riskDisclosures: [...RISK_DISCLOSURES],
  };
}

export { TOKEN_TOTAL_SUPPLY, classifyFailure, rows };
