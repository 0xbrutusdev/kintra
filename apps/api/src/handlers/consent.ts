/**
 * Auth, identity & consent, collaborations, reports, moderation, reward claims.
 *
 * Every endpoint that returns a transaction for a human authority to sign first checks, ON
 * CHAIN, that the session wallet really is that authority — the database is never trusted for it.
 */
import { and, desc, eq, inArray, sql, type AnyColumn } from 'drizzle-orm';
import {
  isAuthorizationLive, randomId,
  type HumanAccount, type Instruction,
} from '@kintra/shared';
import type { AppContext } from '../context';
import { schema } from '../db/client';
import { ApiError, notFound, withChain } from '../errors';
import type { Handlers } from '../http/types';
import { wallet } from '../http/types';
import { buildUnsigned, operatorSend } from '../chain/txs';
import { grantAdmin, issueNonce, revokeSession, verifySignIn } from '../services/auth';
import { appealClaim, audit, decideClaim, submitClaim } from '../services/identity';
import { associationRequestView, claimViews, humanBy, reportView } from '../services/views';
import { decodeCursor, encodeCursor, iso, sha256Hex } from '../util';

/** Read the human from the chain and require `signer` to be its identity-verified authority. */
async function requireAuthority(ctx: AppContext, slug: string, signer: string): Promise<HumanAccount> {
  const h = await withChain(() => ctx.chain.getHuman(slug));
  if (!h) throw notFound('human');
  if (h.identityStatus !== 'IDENTITY_VERIFIED') throw new ApiError('HUMAN_NOT_ELIGIBLE', 'this profile is not identity verified, so nobody can act as its authority');
  if (h.authority !== signer) throw new ApiError('FORBIDDEN', 'the signed-in wallet is not the on-chain authority of this profile');
  return h;
}

async function requireUsableAssociation(ctx: AppContext, id: string | null, human: HumanAccount, mint: string, creator: string): Promise<void> {
  if (!id) throw new ApiError('AUTHORIZATION_REQUIRED', 'an authorizationId is required to make an association official');
  const a = await withChain(() => ctx.chain.getAuthorization(id));
  const nowSec = Math.floor(ctx.clock() / 1000);
  if (!a || a.humanKey !== human.humanKey || a.scope !== 'TOKEN_ASSOCIATION' || !isAuthorizationLive(a, nowSec) || a.grantee !== creator
    || (a.mint !== null && a.mint !== mint) || a.grantor !== human.authority) {
    throw new ApiError('AUTHORIZATION_INVALID', 'no live TOKEN_ASSOCIATION authorization from the current authority covers this token and its creator');
  }
}

/** `status` query: one value or a comma-separated list (e.g. SUBMITTED,IN_REVIEW,APPEALED). */
function statusFilter(col: AnyColumn, raw: string | undefined) {
  const list = (raw ?? '').split(',').map((x) => x.trim().toUpperCase()).filter((x) => /^[A-Z_]{2,30}$/.test(x)).slice(0, 10);
  return list.length ? inArray(col, list) : undefined;
}

async function communityCoin(ctx: AppContext, mint: string, slug: string) {
  const m = await withChain(() => ctx.chain.getMint(mint));
  if (!m || m.kind !== 'COMMUNITY') throw notFound('coin');
  if (m.humanKey !== slug) throw new ApiError('VALIDATION_FAILED', 'this coin is linked to a different human profile');
  return m;
}

export const consentHandlers: Pick<Handlers,
  'authNonce' | 'authVerify' | 'authSession' | 'authLogout' | 'devOperatorSession' | 'createClaim' | 'appealClaim' | 'createAuthorization' | 'revokeAuthorization'
  | 'setRelationship' | 'createAssociationRequest' | 'decideAssociationRequest' | 'createReport' | 'createCollaboration' | 'approveCollaboration' | 'revokeCollaboration'
  | 'rewardClaimTransaction' | 'adminListClaims' | 'adminDecideClaim' | 'adminListReports' | 'adminResolveReport' | 'adminModerateCoin' | 'adminListActions'> = {

  // ---------- auth ----------

  async authNonce({ ctx, body }) { return issueNonce(ctx, body.wallet); },

  async authVerify(req) {
    const { session, token, expiresAt } = await verifySignIn(req.ctx, req.body.wallet, req.body.nonce, req.body.signature);
    req.setSessionCookie(token, expiresAt);
    return session;
  },

  async authSession({ session }) {
    return { session: session ? { wallet: session.wallet, roles: session.roles, expiresAt: iso(session.expiresAt) } : null };
  },

  async authLogout(req) {
    if (req.session) await revokeSession(req.ctx, req.session.id);
    req.clearSessionCookie();
    return { ok: true as const };
  },

  async devOperatorSession(req) {
    // exists only on localnet with dev tools; indistinguishable from an unknown route elsewhere
    if (!req.ctx.config.isLocalnet || !req.ctx.config.enableDevTools) throw new ApiError('NOT_FOUND', 'route not found');
    req.ctx.log.warn({ wallet: req.session!.wallet }, 'DEV TOOL: ADMIN role granted to session');
    return grantAdmin(req.ctx, req.session!);
  },

  // ---------- claims ----------

  async createClaim(req) { return submitClaim(req.ctx, wallet(req), req.params.slug!, req.body); },
  async appealClaim(req) { return appealClaim(req.ctx, wallet(req), req.params.id!, req.body.statement); },

  // ---------- authorizations & relationships (unsigned transactions for the authority) ----------

  async createAuthorization(req) {
    const { ctx, body, params } = req;
    await requireAuthority(ctx, params.slug!, wallet(req));
    let expiresAt: number | null = null;
    if (body.expiresAt !== null) {
      const ms = Date.parse(body.expiresAt);
      if (!Number.isFinite(ms)) throw new ApiError('VALIDATION_FAILED', 'expiresAt is not a valid ISO timestamp');
      if (ms <= ctx.clock()) throw new ApiError('VALIDATION_FAILED', 'expiresAt must be in the future');
      expiresAt = Math.floor(ms / 1000);
    }
    if (body.mint) await communityCoin(ctx, body.mint, params.slug!);
    const authorizationId = randomId('auth_');
    const unsigned = await buildUnsigned(ctx, wallet(req), [{ ix: 'registry.authorize', args: { humanKey: params.slug!, authorizationId, grantee: body.grantee, scope: body.scope, mint: body.mint, expiresAt } }]);
    return { authorizationId, unsigned };
  },

  async revokeAuthorization(req) {
    const { ctx, params } = req;
    const me = wallet(req);
    const [a, h] = await withChain(async () => [await ctx.chain.getAuthorization(params.id!), await ctx.chain.getHuman(params.slug!)] as const);
    if (!h) throw notFound('human');
    if (!a || a.humanKey !== params.slug) throw notFound('authorization');
    if (me !== h.authority && me !== a.grantee && me !== ctx.chain.operator) throw new ApiError('FORBIDDEN', 'only the profile authority, the grantee or the operator can revoke this authorization');
    if (!isAuthorizationLive(a, Math.floor(ctx.clock() / 1000))) throw new ApiError('CONFLICT', 'this authorization is already revoked or expired');
    return { unsigned: await buildUnsigned(ctx, me, [{ ix: 'registry.revoke_authorization', args: { humanKey: params.slug!, authorizationId: params.id! } }]) };
  },

  async setRelationship(req) {
    const { ctx, body, params } = req;
    const me = wallet(req);
    const mint = await communityCoin(ctx, body.mint, params.slug!);
    let authorizationId: string | null = null;
    if (body.status === 'AUTHORIZED' || body.status === 'OFFICIAL_PARTNERSHIP') {
      const human = await requireAuthority(ctx, params.slug!, me);
      await requireUsableAssociation(ctx, body.authorizationId, human, mint.mint, mint.creator);
      authorizationId = body.authorizationId;
    } else {
      const h = await withChain(() => ctx.chain.getHuman(params.slug!));
      if (!h) throw notFound('human');
      if (me !== h.authority && me !== ctx.chain.operator) throw new ApiError('FORBIDDEN', 'only the profile authority or the operator can change this relationship');
    }
    return { unsigned: await buildUnsigned(ctx, me, [{ ix: 'ecosystem.set_relationship', args: { mint: body.mint, status: body.status, authorizationId } }]) };
  },

  // ---------- association requests ----------

  async createAssociationRequest(req) {
    const { ctx, body, params } = req;
    const me = wallet(req);
    const world = await ctx.world.get();
    humanBy(world, params.slug!);
    const mint = await communityCoin(ctx, body.mint, params.slug!);
    if (mint.creator !== me) throw new ApiError('FORBIDDEN', 'only the creator of this coin can request an association');
    const h = await withChain(() => ctx.chain.getHuman(params.slug!));
    if (!h || h.identityStatus !== 'IDENTITY_VERIFIED') throw new ApiError('HUMAN_NOT_ELIGIBLE', 'this profile has no verified authority who could approve the request');
    const rel = await withChain(() => ctx.chain.getRelationship(body.mint));
    if (rel && (rel.status === 'AUTHORIZED' || rel.status === 'OFFICIAL_PARTNERSHIP')) throw new ApiError('CONFLICT', 'this coin already has an official relationship');
    const ar = schema.associationRequests;
    const [pending] = await ctx.db.select().from(ar).where(and(eq(ar.mint, body.mint), eq(ar.status, 'PENDING')));
    if (pending) throw new ApiError('CONFLICT', 'there is already a pending request for this coin', { requestId: pending.id });
    const [row] = await ctx.db.insert(ar).values({ id: randomId('req_'), humanId: params.slug!, requesterWallet: me, mint: body.mint, requestedStatus: body.requestedStatus, note: body.note, createdAt: new Date(ctx.clock()) }).returning();
    ctx.world.invalidate(); // label overlay becomes AUTHORIZATION_PENDING
    return associationRequestView(ctx, world, row!);
  },

  async decideAssociationRequest(req) {
    const { ctx, body, params } = req;
    const me = wallet(req);
    const ar = schema.associationRequests;
    const [r] = await ctx.db.select().from(ar).where(eq(ar.id, params.id!));
    if (!r) throw notFound('association request');
    if (r.status !== 'PENDING') throw new ApiError('CONFLICT', `this request is already ${r.status}`);
    const world = await ctx.world.get();
    if (body.decision === 'WITHDRAW') {
      if (r.requesterWallet !== me) throw new ApiError('FORBIDDEN', 'only the requester can withdraw this request');
      const [row] = await ctx.db.update(ar).set({ status: 'WITHDRAWN', decidedAt: new Date(ctx.clock()) }).where(and(eq(ar.id, r.id), eq(ar.status, 'PENDING'))).returning();
      ctx.world.invalidate();
      return { request: associationRequestView(ctx, world, row ?? r), authorizationId: null, unsigned: null };
    }
    await requireAuthority(ctx, r.humanId, me);
    if (body.decision === 'REJECT') {
      const [row] = await ctx.db.update(ar).set({ status: 'REJECTED', decidedAt: new Date(ctx.clock()) }).where(and(eq(ar.id, r.id), eq(ar.status, 'PENDING'))).returning();
      ctx.world.invalidate();
      return { request: associationRequestView(ctx, world, row ?? r), authorizationId: null, unsigned: null };
    }
    // APPROVE: one atomic transaction — scoped grant + relationship. The request stays PENDING until
    // the indexer sees the relationship change on-chain; the chain, not this row, makes it official.
    const mint = await communityCoin(ctx, r.mint, r.humanId);
    if (mint.creator !== r.requesterWallet) throw new ApiError('TRANSACTION_MISMATCH', 'the requester is not the on-chain creator of this coin');
    const authorizationId = randomId('auth_');
    const instructions: Instruction[] = [
      { ix: 'registry.authorize', args: { humanKey: r.humanId, authorizationId, grantee: r.requesterWallet, scope: 'TOKEN_ASSOCIATION', mint: r.mint, expiresAt: null } },
      { ix: 'ecosystem.set_relationship', args: { mint: r.mint, status: r.requestedStatus as 'AUTHORIZED' | 'OFFICIAL_PARTNERSHIP', authorizationId } },
    ];
    const unsigned = await buildUnsigned(ctx, me, instructions);
    await ctx.db.update(ar).set({ authorizationId }).where(eq(ar.id, r.id));
    return { request: associationRequestView(ctx, world, r), authorizationId, unsigned };
  },

  // ---------- reports ----------

  async createReport({ ctx, body, session }) {
    if (!body.humanSlug && !body.mint) throw new ApiError('VALIDATION_FAILED', 'a report must reference a human profile or a coin');
    const world = await ctx.world.get();
    if (body.humanSlug) humanBy(world, body.humanSlug);
    if (body.mint && !ctx.indexer.token(body.mint)) throw notFound('coin');
    const now = new Date(ctx.clock());
    const [row] = await ctx.db.insert(schema.reports).values({
      id: randomId('rpt_'), type: body.type, humanSlug: body.humanSlug ?? null, mint: body.mint ?? null, reporterWallet: session?.wallet ?? null, details: body.details,
      contact: body.contact ?? null, createdAt: now, updatedAt: now,
    }).returning();
    return reportView(row!);
  },

  // ---------- collaborations ----------

  async createCollaboration(req) {
    const { ctx, body } = req;
    const me = wallet(req);
    if (body.humanSlugA === body.humanSlugB) throw new ApiError('VALIDATION_FAILED', 'a collaboration needs two different humans');
    await requireAuthority(ctx, body.humanSlugA, me);
    if (!(await withChain(() => ctx.chain.getHuman(body.humanSlugB)))) throw notFound('human');
    const collabId = randomId('col_');
    const unsigned = await buildUnsigned(ctx, me, [{ ix: 'ecosystem.propose_collaboration', args: { collabId, humanKeyA: body.humanSlugA, humanKeyB: body.humanSlugB, termsHash: sha256Hex(body.note) } }]);
    await ctx.db.insert(schema.collaborationNotes).values({ collabId, note: body.note, createdBy: me });
    return { collabId, unsigned };
  },

  async approveCollaboration(req) {
    const { ctx, params } = req;
    const c = await withChain(() => ctx.chain.getCollaboration(params.id!));
    if (!c) throw notFound('collaboration');
    if (c.status !== 'PROPOSED') throw new ApiError('CONFLICT', `this collaboration is ${c.status}, not PROPOSED`);
    await requireAuthority(ctx, c.humanKeyB, wallet(req));
    return { unsigned: await buildUnsigned(ctx, wallet(req), [{ ix: 'ecosystem.approve_collaboration', args: { collabId: c.collabId } }]) };
  },

  async revokeCollaboration(req) {
    const { ctx, params } = req;
    const me = wallet(req);
    const c = await withChain(() => ctx.chain.getCollaboration(params.id!));
    if (!c) throw notFound('collaboration');
    if (c.status === 'REVOKED') throw new ApiError('CONFLICT', 'this collaboration is already revoked');
    const [a, b] = await withChain(async () => [await ctx.chain.getHuman(c.humanKeyA), await ctx.chain.getHuman(c.humanKeyB)] as const);
    if (me !== a?.authority && me !== b?.authority && me !== ctx.chain.operator) throw new ApiError('FORBIDDEN', 'only a participating profile authority or the operator can revoke this collaboration');
    return { unsigned: await buildUnsigned(ctx, me, [{ ix: 'ecosystem.revoke_collaboration', args: { collabId: c.collabId } }]) };
  },

  // ---------- rewards ----------

  async rewardClaimTransaction({ ctx, body }) { return ctx.rewards.claimTransaction(body); },

  // ---------- admin ----------

  async adminListClaims({ ctx, query }) {
    const c = schema.humanClaims;
    const list = await ctx.db.select().from(c).where(statusFilter(c.status, query.status)).orderBy(desc(c.updatedAt)).limit(200);
    return claimViews(ctx, await ctx.world.get(), list, () => true);
  },

  async adminDecideClaim(req) { return decideClaim(req.ctx, wallet(req), req.params.id!, req.body.decision, req.body.reason); },

  async adminListReports({ ctx, query }) {
    const r = schema.reports;
    return (await ctx.db.select().from(r).where(statusFilter(r.status, query.status)).orderBy(desc(r.createdAt)).limit(200)).map(reportView);
  },

  async adminResolveReport(req) {
    const { ctx, body, params } = req;
    const r = schema.reports;
    const [existing] = await ctx.db.select().from(r).where(eq(r.id, params.id!));
    if (!existing) throw notFound('report');
    if (existing.status !== 'OPEN') throw new ApiError('CONFLICT', `this report is already ${existing.status}`);
    const row = await ctx.db.transaction(async (tx) => {
      const [u] = await tx.update(r).set({ status: body.status, resolution: body.resolution, updatedAt: new Date(ctx.clock()) }).where(eq(r.id, existing.id)).returning();
      await audit(tx, { admin: wallet(req), action: `REPORT_${body.status}`, entityType: 'report', entityId: existing.id, reason: body.resolution });
      return u!;
    });
    return reportView(row);
  },

  async adminModerateCoin(req) {
    const { ctx, body, params } = req;
    const mint = params.mint!;
    const coin = (await ctx.world.get()).coins.get(mint);
    if (!coin) throw notFound('coin');
    let signature: string | null = null;
    if (body.action === 'FLAG' || body.action === 'HIDE' || body.action === 'RESTORE') {
      const state = body.action === 'FLAG' ? 'FLAGGED' : body.action === 'HIDE' ? 'HIDDEN' : 'VISIBLE';
      await ctx.db.insert(schema.coinModeration).values({ mint, state }).onConflictDoUpdate({ target: schema.coinModeration.mint, set: { state, updatedAt: new Date(ctx.clock()) } });
    } else if (body.action === 'REVOKE_RELATIONSHIP') {
      signature = (await operatorSend(ctx, [{ ix: 'ecosystem.set_relationship', args: { mint, status: 'REVOKED', authorizationId: null } }])).signature;
    } else {
      signature = (await operatorSend(ctx, [{ ix: 'admin.set_paused', args: { target: coin.market.poolAddress, paused: body.action === 'PAUSE_MARKET' } }])).signature;
    }
    await audit(ctx.db, { admin: wallet(req), action: `COIN_${body.action}`, entityType: 'coin', entityId: mint, reason: body.reason, signature });
    ctx.world.invalidate();
    return (await ctx.world.get()).coins.get(mint)!;
  },

  async adminListActions({ ctx, query }) {
    const a = schema.adminActions;
    const n = Math.min(100, Math.max(1, query.limit ?? 50));
    const before = Number(decodeCursor(query.cursor) ?? 0) || null;
    const list = await ctx.db.select().from(a).where(before ? sql`${a.n} < ${before}` : undefined).orderBy(desc(a.n)).limit(n + 1);
    const page = list.slice(0, n);
    return {
      items: page.map((x) => ({ id: x.id, admin: x.admin, action: x.action, entityType: x.entityType, entityId: x.entityId, reason: x.reason, signature: x.signature, createdAt: iso(x.createdAt) })),
      nextCursor: list.length > n ? encodeCursor(page[page.length - 1]!.n) : null,
    };
  },
};
