/**
 * Launch flow (spec 07 §7, 14): draft -> quote/validate -> ONE atomic transaction
 * (create_coin_pool [+ creator's first buy]) -> verify from chain -> publish.
 * Authorization for an AUTHORIZED launch is read from the CHAIN, never from the database.
 */
import { and, eq } from 'drizzle-orm';
import {
  COIN_CURVE_BOUNDS, FEATURE_FLAGS, FEE_CONFIG_VERSION, GRADUATED_FEE_BPS, NATIVE_MINT, NETWORK_FEE_LAMPORTS, TOKEN_DECIMALS, TOKEN_TOTAL_SUPPLY, X18,
  composePriceX18, isAuthorizationLive, mintAddress, poolAddress, randomId, randomSalt, spotPriceX18, zSalt,
  type ApiErrorCode, type Instruction, type LaunchDraft, type LaunchInput, type LaunchQuote, type PoolAccount, type Quote, type Warning,
} from '@kintra/shared';
import type { AppContext } from '../context';
import { schema } from '../db/client';
import { ApiError, notFound, withChain } from '../errors';
import type { Handlers } from '../http/types';
import { wallet as sessionWallet } from '../http/types';
import { buildUnsigned, txErrorView } from '../chain/txs';
import { feeRecipients } from '../services/rewards';
import { relationshipLabel } from '../services/world';
import { iso } from '../util';

type Issue = LaunchQuote['issues'][number];
type DraftRow = typeof schema.launchDrafts.$inferSelect;

const draftView = (d: DraftRow): LaunchDraft => ({ id: d.id, wallet: d.wallet, input: d.input as LaunchDraft['input'], status: d.status as LaunchDraft['status'], mint: d.mint, createdAt: iso(d.createdAt), updatedAt: iso(d.updatedAt) });

interface Validated { quote: LaunchQuote; instructions: Instruction[] | null }

export async function validateLaunch(ctx: AppContext, wallet: string, input: LaunchInput, saltIn: string | undefined, draftId: string | null): Promise<Validated> {
  const { chain } = ctx;
  const issues: Issue[] = [];
  const warnings: Warning[] = [];
  const issue = (field: string, code: string, message: string) => issues.push({ field, code, message });
  const world = await ctx.world.get();

  let salt = saltIn ?? randomSalt();
  if (!zSalt.safeParse(salt).success) { issue('salt', 'LAUNCH_CONFIG_INVALID', 'salt must be 8-32 alphanumeric characters'); salt = randomSalt(); }
  const mint = mintAddress(wallet, salt);
  const pool = poolAddress(mint);

  return withChain(async () => {
    if (await chain.getMint(mint)) issue('salt', 'LAUNCH_CONFIG_INVALID', 'a token already exists for this wallet and salt; use a new salt');

    // --- human
    const humanRef = world.humanRefs.get(input.humanSlug) ?? null;
    const human = await chain.getHuman(input.humanSlug);
    const humanPool = human?.mint ? await chain.getPoolByMint(human.mint) : null;
    if (!humanRef || !human) issue('humanSlug', 'NOT_FOUND', 'this human profile does not exist');
    else if (!humanPool) issue('humanSlug', 'HUMAN_NOT_ELIGIBLE', 'this human has no human-token market to quote a coin against');

    // --- symbol
    const symbolTaken = ctx.indexer.allTokens().some((t) => t.symbol === input.symbol);
    if (symbolTaken || input.symbol === 'SOL') issue('symbol', 'SYMBOL_TAKEN', `the symbol ${input.symbol} is already in use`);

    // --- curve
    const b = COIN_CURVE_BOUNDS;
    const virtual = BigInt(input.curve.virtualQuoteReserve), threshold = BigInt(input.curve.graduationThreshold);
    let curveOk = true;
    if (virtual < b.minVirtualQuoteReserve || virtual > b.maxVirtualQuoteReserve) { curveOk = false; issue('curve.virtualQuoteReserve', 'LAUNCH_CONFIG_INVALID', `virtual quote reserve must be between ${b.minVirtualQuoteReserve} and ${b.maxVirtualQuoteReserve} raw units`); }
    if (threshold < virtual * b.minThresholdMultiple || threshold > virtual * b.maxThresholdMultiple) { curveOk = false; issue('curve.graduationThreshold', 'LAUNCH_CONFIG_INVALID', `graduation threshold must be ${b.minThresholdMultiple}x–${b.maxThresholdMultiple}x the virtual quote reserve`); }
    if (!b.allowedFeeBps.includes(input.curve.feeBps)) { curveOk = false; issue('curve.feeBps', 'LAUNCH_CONFIG_INVALID', `fee must be one of ${b.allowedFeeBps.join(', ')} bps`); }

    // --- relationship rules
    let label: LaunchQuote['relationship'] = null;
    const now = new Date(ctx.clock());
    if (input.relationship === 'AUTHORIZED') {
      let ok = false;
      if (human?.identityStatus === 'DISPUTED') issue('relationship', 'HUMAN_NOT_ELIGIBLE', 'the identity of this profile is disputed; authorized launches are blocked until the dispute is resolved');
      else if (!input.authorizationId) issue('authorizationId', 'AUTHORIZATION_REQUIRED', 'an AUTHORIZED launch needs a live TOKEN_ASSOCIATION authorization granted to your wallet by the verified profile authority');
      else {
        const a = await chain.getAuthorization(input.authorizationId);
        const nowSec = Math.floor(ctx.clock() / 1000);
        if (!a || a.humanKey !== input.humanSlug) issue('authorizationId', 'AUTHORIZATION_INVALID', 'this authorization does not exist for the selected human');
        else if (!isAuthorizationLive(a, nowSec)) issue('authorizationId', 'AUTHORIZATION_INVALID', 'this authorization has been revoked or has expired');
        else if (a.scope !== 'TOKEN_ASSOCIATION') issue('authorizationId', 'AUTHORIZATION_INVALID', `this authorization has scope ${a.scope}, not TOKEN_ASSOCIATION`);
        else if (a.grantee !== wallet) issue('authorizationId', 'AUTHORIZATION_INVALID', 'this authorization was granted to a different wallet');
        else if (a.mint !== null && a.mint !== mint) issue('authorizationId', 'AUTHORIZATION_INVALID', 'this authorization is scoped to a different token');
        else if (!human || human.identityStatus !== 'IDENTITY_VERIFIED' || human.authority !== a.grantor) issue('authorizationId', 'AUTHORIZATION_INVALID', 'the grantor is no longer the verified authority of this profile');
        else ok = true;
      }
      label = relationshipLabel('AUTHORIZED', input.authorizationId, now, ok);
    } else {
      if (!FEATURE_FLAGS.unofficialAssociation) issue('relationship', 'FEATURE_DISABLED', 'unofficial community association is disabled');
      if (!input.disclosureAccepted) issue('disclosureAccepted', 'DISCLOSURE_REQUIRED', 'you must acknowledge that this token is unofficial and not endorsed by the person');
      if (input.authorizationId) issue('authorizationId', 'LAUNCH_CONFIG_INVALID', 'a COMMUNITY_ASSOCIATED launch must not reference an authorization');
      label = relationshipLabel('COMMUNITY_ASSOCIATED', null, now, false);
      warnings.push({ code: 'UNOFFICIAL_RELATIONSHIP', severity: 'warn', message: label.disclosure });
    }
    if (human && human.identityStatus !== 'IDENTITY_VERIFIED') {
      warnings.push({ code: 'HUMAN_NOT_VERIFIED', severity: 'info', message: 'Nobody has verified control of this profile. The HUMAN fee share accrues in a vault that only a future verified authority can claim.' });
    }

    // --- curve preview against the to-be-created pool state
    const humanSpot = humanPool ? spotPriceX18(humanPool) : 0n;
    const newPool: PoolAccount = {
      address: pool, kind: 'COMMUNITY', baseMint: mint, quoteMint: human?.mint ?? NATIVE_MINT, humanKey: input.humanSlug, creator: wallet, status: 'BONDING',
      baseReserve: TOKEN_TOTAL_SUPPLY, quoteReserve: virtual, virtualQuoteReserve: virtual, graduationThreshold: threshold, feeBps: input.curve.feeBps,
      bondingFeeBps: input.curve.feeBps, feeConfigVersion: FEE_CONFIG_VERSION, graduatedSlot: null, createdSlot: 0, updatedSlot: 0,
    };
    let curve: LaunchQuote['curve'] = null;
    if (curveOk && humanPool) {
      const p0 = spotPriceX18(newPool);
      const p0Lamports = composePriceX18(p0, humanSpot);
      curve = {
        virtualQuoteReserve: virtual.toString(), graduationThreshold: threshold.toString(), feeBps: input.curve.feeBps, quoteSymbol: ctx.indexer.symbolOf(humanPool.baseMint),
        initialPriceX18: p0.toString(), initialPriceLamportsX18: p0Lamports.toString(), initialMarketCapLamports: ((p0Lamports * TOKEN_TOTAL_SUPPLY) / X18).toString(),
        graduationLamportsEquivalent: ((threshold * humanSpot) / X18).toString(),
      };
    }

    // --- optional creator first buy: SOL -> human token -> new coin, quoted against the new pool
    const initialBuyLamports = BigInt(input.initialBuyLamports);
    let initialBuy: Quote | null = null;
    let minOut = 0n;
    if (initialBuyLamports > 0n && curveOk && humanPool) {
      try {
        if (!ctx.config.tradingEnabled) throw new ApiError('TRADING_DISABLED', `trading is not enabled on cluster ${ctx.config.cluster}`);
        const c = await ctx.quotes.compute({ inputMint: NATIVE_MINT, outputMint: mint, amount: input.initialBuyLamports, slippageBps: input.slippageBps }, [{ pool: humanPool, side: 'buy' }, { pool: newPool, side: 'buy' }], { [mint]: input.symbol });
        minOut = c.minimumOutput;
        const q = ctx.quotes.toQuote(c, input.slippageBps, await chain.getSlot(), ctx.clock(), 'launch-preview');
        const fix = (m: string, s: string) => (m === mint ? input.symbol : s);
        initialBuy = {
          ...q, outputSymbol: input.symbol, outputDecimals: TOKEN_DECIMALS,
          routeLegs: q.routeLegs.map((l) => ({ ...l, inputSymbol: fix(l.inputMint, l.inputSymbol), outputSymbol: fix(l.outputMint, l.outputSymbol) })),
        };
        warnings.push(...q.warnings.filter((w) => w.code === 'HIGH_PRICE_IMPACT' || w.code === 'GRADUATION_TRIGGER'));
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        issue('initialBuyLamports', e.code, e.message);
      }
    }

    const total = NETWORK_FEE_LAMPORTS + initialBuyLamports;
    const balance = await chain.getBalance(wallet);
    if (balance < total) warnings.push({ code: 'INSUFFICIENT_FUNDS', severity: 'danger', message: 'This wallet does not hold enough SOL for the network fee plus the initial buy.' });

    const feeSplit = human ? feeRecipients({ kind: 'COMMUNITY', creator: wallet, humanKey: input.humanSlug }, false, chain.operator) : [];
    const quote: LaunchQuote = {
      valid: issues.length === 0, issues, human: humanRef, relationship: label, salt, mint, poolAddress: pool, curve, feeSplit, graduatedFeeBps: GRADUATED_FEE_BPS,
      graduatedFeeSplit: human ? feeRecipients({ kind: 'COMMUNITY', creator: wallet, humanKey: input.humanSlug }, true, chain.operator) : [],
      costs: { networkFeeLamports: NETWORK_FEE_LAMPORTS.toString(), initialBuyLamports: initialBuyLamports.toString(), totalLamports: total.toString() },
      initialBuy,
      irreversible: [
        'Token name and symbol', 'Fixed total supply of 1,000,000,000 tokens (no further minting)', 'The human profile this token is linked to',
        'Quote asset (the human token) and the two-leg SOL route', 'Bonding-curve parameters: virtual quote reserve and graduation threshold',
        `Trade fee (${input.curve.feeBps} bps while bonding; ${GRADUATED_FEE_BPS} bps after graduation) and the fee split at config version ${FEE_CONFIG_VERSION}`,
        'The creator wallet that receives the creator fee share', 'The launch itself: a created pool cannot be deleted',
        ...(initialBuyLamports > 0n ? ['The initial buy executes in the same transaction and cannot be undone'] : []),
      ],
      warnings,
    };
    if (!quote.valid) return { quote, instructions: null };
    const instructions: Instruction[] = [{
      ix: 'dbc.create_coin_pool',
      args: {
        salt, name: input.name, symbol: input.symbol, uri: draftId ? `kintra:draft:${draftId}` : '', humanKey: input.humanSlug, relationship: input.relationship,
        authorizationId: input.relationship === 'AUTHORIZED' ? input.authorizationId : null, curve: input.curve,
      },
    }];
    if (initialBuyLamports > 0n && humanPool) {
      instructions.push({ ix: 'dbc.swap_route', args: { legs: [{ pool: humanPool.address, side: 'buy' }, { pool, side: 'buy' }], amountIn: initialBuyLamports.toString(), minAmountOut: minOut.toString() } });
    }
    return { quote, instructions };
  });
}

const ISSUE_TO_ERROR: Record<string, ApiErrorCode> = {
  SYMBOL_TAKEN: 'SYMBOL_TAKEN', AUTHORIZATION_REQUIRED: 'AUTHORIZATION_REQUIRED', AUTHORIZATION_INVALID: 'AUTHORIZATION_INVALID', HUMAN_NOT_ELIGIBLE: 'HUMAN_NOT_ELIGIBLE',
  NOT_FOUND: 'NOT_FOUND', TRADING_DISABLED: 'TRADING_DISABLED', MARKET_PAUSED: 'MARKET_PAUSED', FEATURE_DISABLED: 'FEATURE_DISABLED',
  AMOUNT_TOO_SMALL: 'AMOUNT_TOO_SMALL', INSUFFICIENT_LIQUIDITY: 'INSUFFICIENT_LIQUIDITY', SLIPPAGE_OUT_OF_RANGE: 'SLIPPAGE_OUT_OF_RANGE',
};

export const launchHandlers: Pick<Handlers, 'createLaunchDraft' | 'getLaunchDraft' | 'launchQuote' | 'launchTransaction' | 'launchVerify'> = {
  async createLaunchDraft(req) {
    const { ctx, body } = req;
    const me = sessionWallet(req);
    const d = schema.launchDrafts;
    const now = new Date(ctx.clock());
    if (body.id) {
      const [existing] = await ctx.db.select().from(d).where(eq(d.id, body.id));
      if (!existing) throw notFound('draft');
      if (existing.wallet !== me) throw new ApiError('FORBIDDEN', 'this draft belongs to another wallet');
      if (existing.status !== 'DRAFT') throw new ApiError('CONFLICT', 'this draft has already been launched');
      const [row] = await ctx.db.update(d).set({ input: body.input, updatedAt: now }).where(and(eq(d.id, body.id), eq(d.wallet, me))).returning();
      return draftView(row!);
    }
    const [row] = await ctx.db.insert(d).values({ id: randomId('drf_'), wallet: me, input: body.input, createdAt: now, updatedAt: now }).returning();
    return draftView(row!);
  },

  async getLaunchDraft(req) {
    const [row] = await req.ctx.db.select().from(schema.launchDrafts).where(eq(schema.launchDrafts.id, req.params.id!));
    // owner only; do not reveal whether another wallet's draft exists
    if (!row || row.wallet !== sessionWallet(req)) throw notFound('draft');
    return draftView(row);
  },

  async launchQuote({ ctx, body }) {
    return (await validateLaunch(ctx, body.wallet, body.input, body.salt, null)).quote;
  },

  async launchTransaction(req) {
    const { ctx, body } = req;
    const me = sessionWallet(req);
    if (body.wallet !== me) throw new ApiError('FORBIDDEN', 'the launch wallet must be the signed-in wallet');
    if (!ctx.config.tradingEnabled) throw new ApiError('TRADING_DISABLED', `launching is not enabled on cluster ${ctx.config.cluster}`);
    const d = schema.launchDrafts;
    const [draft] = await ctx.db.select().from(d).where(eq(d.id, body.draftId));
    if (!draft || draft.wallet !== me) throw notFound('draft');
    if (draft.status !== 'DRAFT') throw new ApiError('CONFLICT', 'this draft has already been launched');
    const { quote, instructions } = await validateLaunch(ctx, me, body.input, body.salt, draft.id);
    if (!quote.valid || !instructions || !quote.mint || !quote.poolAddress) {
      const first = quote.issues[0]!;
      throw new ApiError(ISSUE_TO_ERROR[first.code] ?? 'LAUNCH_CONFIG_INVALID', first.message, { issues: quote.issues });
    }
    // the indexer joins this draft's metadata through the mint uri once the pool exists on-chain
    await ctx.db.update(d).set({ input: body.input, salt: quote.salt, updatedAt: new Date(ctx.clock()) }).where(eq(d.id, draft.id));
    return { draftId: draft.id, mint: quote.mint, poolAddress: quote.poolAddress, unsigned: await buildUnsigned(ctx, me, instructions) };
  },

  /** Publish only after authoritative verification from chain data. Idempotent. */
  async launchVerify({ ctx, body }) {
    const tx = await withChain(() => ctx.chain.getTransaction(body.signature));
    if (!tx) return { signature: body.signature, state: 'NOT_FOUND', error: null, coin: null };
    if (tx.status === 'failed') return { signature: body.signature, state: 'FAILED', error: txErrorView(tx.error), coin: null };
    const created = tx.events.find((e) => e.type === 'PoolCreated' && e.pool.kind === 'COMMUNITY');
    if (!created || created.type !== 'PoolCreated') throw new ApiError('TRANSACTION_MISMATCH', 'this transaction did not create a community coin pool');
    // verify the accounts exist on-chain as the event says
    const [mint, pool] = await withChain(async () => [await ctx.chain.getMint(created.mint.mint), await ctx.chain.getPool(created.pool.address)] as const);
    if (!mint || !pool || pool.baseMint !== mint.mint || mint.createdSignature !== tx.signature) throw new ApiError('TRANSACTION_MISMATCH', 'mint and pool could not be verified on-chain');
    await ctx.indexer.waitFor(tx.seq);
    ctx.world.invalidate();
    const coin = (await ctx.world.get()).coins.get(mint.mint) ?? null;
    return { signature: body.signature, state: 'CONFIRMED', error: null, coin };
  },
};
