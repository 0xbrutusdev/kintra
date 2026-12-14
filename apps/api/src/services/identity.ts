/**
 * Identity claims & admin decisions (spec 09). Workflow state lives in Postgres; the identity
 * STATE and the authority wallet live on-chain and are only changed by operator-signed
 * `registry.set_claim_state` transactions whose signatures are recorded with the decision.
 * Every transition is appended to the claim history; every admin decision to `admin_actions`.
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import { randomId, type ClaimView, type IdentityStatus } from '@kintra/shared';
import type { AppContext } from '../context';
import { schema, type Tx } from '../db/client';
import { ApiError, notFound, withChain } from '../errors';
import { operatorSend } from '../chain/txs';
import { claimViews } from './views';

const ACTIVE = ['SUBMITTED', 'IN_REVIEW', 'APPEALED'];

export async function audit(db: Tx, a: { admin: string; action: string; entityType: string; entityId: string; reason: string; signature?: string | null }): Promise<void> {
  await db.insert(schema.adminActions).values({ id: randomId('adm_'), admin: a.admin, action: a.action, entityType: a.entityType, entityId: a.entityId, reason: a.reason, signature: a.signature ?? null });
}

async function setChainState(ctx: AppContext, humanKey: string, identityStatus: IdentityStatus, authority: string | null): Promise<string> {
  const tx = await operatorSend(ctx, [{ ix: 'registry.set_claim_state', args: { humanKey, identityStatus, authority } }]);
  return tx.signature;
}

async function view(ctx: AppContext, id: string, showEvidence: boolean): Promise<ClaimView> {
  ctx.world.invalidate();
  const [row] = await ctx.db.select().from(schema.humanClaims).where(eq(schema.humanClaims.id, id));
  const [v] = await claimViews(ctx, await ctx.world.get(), row ? [row] : [], () => showEvidence);
  if (!v) throw notFound('claim');
  return v;
}

export async function submitClaim(
  ctx: AppContext, claimant: string, slug: string,
  input: { evidenceCategory: string; evidenceRef: string; statement: string; representative: boolean },
): Promise<ClaimView> {
  const c = schema.humanClaims;
  const onChain = await withChain(() => ctx.chain.getHuman(slug));
  const [human] = await ctx.db.select().from(schema.humans).where(eq(schema.humans.slug, slug));
  if (!human || !onChain) throw notFound('human');
  if (onChain.identityStatus === 'IDENTITY_VERIFIED' && onChain.authority === claimant) throw new ApiError('CONFLICT', 'this wallet is already the verified authority of this profile');
  const [existing] = await ctx.db.select().from(c).where(and(eq(c.humanId, slug), eq(c.claimantWallet, claimant), inArray(c.status, ACTIVE)));
  if (existing) throw new ApiError('CONFLICT', 'this wallet already has an active claim for this profile', { claimId: existing.id });
  const id = randomId('clm_');
  await ctx.db.transaction(async (tx) => {
    await tx.insert(c).values({ id, humanId: slug, claimantWallet: claimant, status: 'SUBMITTED', evidenceCategory: input.evidenceCategory, evidenceRef: input.evidenceRef, statement: input.statement, representative: input.representative });
    await tx.insert(schema.humanClaimHistory).values({ claimId: id, actor: claimant, action: 'SUBMITTED', note: null });
  });
  if (onChain.identityStatus === 'UNCLAIMED' || onChain.identityStatus === 'REJECTED') {
    const signature = await setChainState(ctx, slug, 'CLAIM_REQUESTED', onChain.authority);
    await ctx.db.update(c).set({ chainSignature: signature }).where(eq(c.id, id));
  }
  ctx.log.info({ claimId: id, human: slug }, 'claim submitted'); // evidence is never logged
  return view(ctx, id, true);
}

export async function appealClaim(ctx: AppContext, claimant: string, claimId: string, statement: string): Promise<ClaimView> {
  const c = schema.humanClaims;
  const [claim] = await ctx.db.select().from(c).where(eq(c.id, claimId));
  if (!claim || claim.claimantWallet !== claimant) throw notFound('claim');
  if (claim.status !== 'REJECTED') throw new ApiError('CONFLICT', `only a rejected claim can be appealed (this claim is ${claim.status})`);
  await ctx.db.transaction(async (tx) => {
    await tx.update(c).set({ status: 'APPEALED', updatedAt: new Date(ctx.clock()) }).where(eq(c.id, claimId));
    await tx.insert(schema.humanClaimHistory).values({ claimId, actor: claimant, action: 'APPEALED', note: statement });
  });
  return view(ctx, claimId, true);
}

export async function decideClaim(
  ctx: AppContext, admin: string, claimId: string, decision: 'START_REVIEW' | 'APPROVE' | 'REJECT' | 'MARK_DISPUTED', reason: string,
): Promise<ClaimView> {
  const c = schema.humanClaims;
  const [claim] = await ctx.db.select().from(c).where(eq(c.id, claimId));
  if (!claim) throw notFound('claim');
  const slug = claim.humanId;
  const onChain = await withChain(() => ctx.chain.getHuman(slug));
  if (!onChain) throw notFound('human');
  const cur = onChain.identityStatus;
  const unsettled = cur === 'UNCLAIMED' || cur === 'CLAIM_REQUESTED' || cur === 'REVIEW_PENDING' || cur === 'REJECTED';
  let next = claim.status;
  let signature: string | null = null;

  switch (decision) {
    case 'START_REVIEW':
      if (claim.status !== 'SUBMITTED' && claim.status !== 'APPEALED') throw new ApiError('CONFLICT', `claim is ${claim.status}; only SUBMITTED or APPEALED claims can enter review`);
      if (unsettled && cur !== 'REVIEW_PENDING') signature = await setChainState(ctx, slug, 'REVIEW_PENDING', onChain.authority);
      next = 'IN_REVIEW';
      break;
    case 'APPROVE':
      if (!ACTIVE.includes(claim.status)) throw new ApiError('CONFLICT', `claim is ${claim.status}; only an active claim can be approved`);
      // sets identity state AND the authority wallet on-chain; a changed authority revokes the old one's grants on-chain
      signature = await setChainState(ctx, slug, 'IDENTITY_VERIFIED', claim.claimantWallet);
      next = 'APPROVED';
      break;
    case 'REJECT': {
      if (!ACTIVE.includes(claim.status)) throw new ApiError('CONFLICT', `claim is ${claim.status}; only an active claim can be rejected`);
      const others = await ctx.db.select({ id: c.id }).from(c).where(and(eq(c.humanId, slug), ne(c.id, claimId), inArray(c.status, ACTIVE)));
      // never downgrade a verified/disputed profile because somebody else's claim was rejected
      if ((cur === 'CLAIM_REQUESTED' || cur === 'REVIEW_PENDING') && others.length === 0) signature = await setChainState(ctx, slug, 'REJECTED', null);
      next = 'REJECTED';
      break;
    }
    case 'MARK_DISPUTED':
      // identity becomes DISPUTED; the authority is kept on record but can no longer act (the chain requires IDENTITY_VERIFIED)
      if (cur !== 'DISPUTED') signature = await setChainState(ctx, slug, 'DISPUTED', onChain.authority);
      break;
  }

  await ctx.db.transaction(async (tx) => {
    await tx.update(c).set({ status: next, decisionReason: reason, reviewedBy: admin, updatedAt: new Date(ctx.clock()), ...(signature ? { chainSignature: signature } : {}) }).where(eq(c.id, claimId));
    await tx.insert(schema.humanClaimHistory).values({ claimId, actor: admin, action: decision, note: reason });
    await audit(tx, { admin, action: `CLAIM_${decision}`, entityType: 'claim', entityId: claimId, reason, signature });
  });
  ctx.log.info({ claimId, human: slug, decision, signature }, 'claim decision recorded');
  return view(ctx, claimId, true);
}
