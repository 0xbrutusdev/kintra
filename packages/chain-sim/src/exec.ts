/**
 * Instruction handlers ("programs") of the simulated cluster.
 *
 * A handler either completes or throws IxError; the caller owns the journal and rolls the
 * whole transaction back on a throw. Handlers therefore never need to clean up after themselves.
 */
import {
  COIN_CURVE_BOUNDS,
  FAUCET_MAX_LAMPORTS,
  FEATURE_FLAGS,
  FEE_CONFIG_VERSION,
  FEE_SPLITS,
  GRADUATED_FEE_BPS,
  HUMAN_CURVE,
  MathError,
  NATIVE_MINT,
  TOKEN_DECIMALS,
  TOKEN_TOTAL_SUPPLY,
  humanVaultAddress,
  isAuthorizationLive,
  mintAddress,
  poolAddress,
  programOf,
  quoteLeg,
  splitFee,
  type AuthorizationAccount,
  type BalanceDelta,
  type ChainEvent,
  type HumanAccount,
  type Instruction,
  type InstructionOf,
  type LegQuote,
  type MintAccount,
  type PoolAccount,
  type RelationshipAccount,
  type RelationshipStatus,
  type SimTransaction,
  type TxErrorCode,
} from '@kintra/shared';
import { GLOBAL_PAUSE_TARGET, REWARD_VAULT_ADDRESS, type Journal, type RewardEntry, type State } from './state';

export class IxError extends Error {
  constructor(
    public code: TxErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'IxError';
  }
}

function fail(code: TxErrorCode, message: string): never {
  throw new IxError(code, message);
}

/** Per-transaction execution context: journaled writes, events, logs and net balance deltas. */
export class Ctx {
  events: ChainEvent[] = [];
  logs: string[] = [];
  deltas = new Map<string, BalanceDelta>();

  constructor(
    readonly st: State,
    readonly j: Journal,
    readonly tx: SimTransaction,
    readonly signature: string,
    readonly slot: number,
    readonly blockTime: number,
  ) {}

  get signer(): string {
    return this.tx.feePayer;
  }

  get nowSec(): number {
    return Math.floor(this.blockTime / 1000);
  }

  balance(owner: string, mint: string): bigint {
    return this.st.balances.get(mint)?.get(owner) ?? 0n;
  }

  private write(owner: string, mint: string, next: bigint, delta: bigint): void {
    if (next < 0n) fail('PROGRAM_ERROR', 'balance underflow');
    let inner = this.st.balances.get(mint);
    if (!inner) {
      inner = new Map();
      this.j.set(this.st.balances, mint, inner);
    }
    this.j.set(inner, owner, next);
    const key = `${owner}\n${mint}`;
    const d = this.deltas.get(key);
    if (d) d.delta += delta;
    else this.deltas.set(key, { owner, mint, delta });
  }

  credit(owner: string, mint: string, amount: bigint): void {
    if (amount < 0n) fail('PROGRAM_ERROR', 'negative credit');
    if (amount === 0n) return;
    this.write(owner, mint, this.balance(owner, mint) + amount, amount);
  }

  debit(owner: string, mint: string, amount: bigint, code: TxErrorCode = 'INSUFFICIENT_FUNDS'): void {
    if (amount < 0n) fail('PROGRAM_ERROR', 'negative debit');
    if (amount === 0n) return;
    const cur = this.balance(owner, mint);
    if (cur < amount) fail(code, `insufficient balance of ${mint}: have ${cur}, need ${amount}`);
    this.write(owner, mint, cur - amount, -amount);
  }

  move(from: string, to: string, mint: string, amount: bigint, code: TxErrorCode = 'INSUFFICIENT_FUNDS'): void {
    this.debit(from, mint, amount, code);
    this.credit(to, mint, amount);
  }

  accrue(recipient: string, mint: string, amount: bigint): void {
    let inner = this.st.rewards.get(recipient);
    if (!inner) {
      inner = new Map<string, RewardEntry>();
      this.j.set(this.st.rewards, recipient, inner);
    }
    const e = inner.get(mint) ?? { accrued: 0n, claimed: 0n };
    this.j.set(inner, mint, { accrued: e.accrued + amount, claimed: e.claimed });
  }

  emit(e: ChainEvent): void {
    this.events.push(e);
  }

  log(message: string): void {
    this.logs.push(message);
  }
}

// ---------- shared checks ----------

function requireOperator(c: Ctx): void {
  if (c.signer !== c.st.operator) fail('UNAUTHORIZED', 'only the operator may execute this instruction');
}

function requireHuman(c: Ctx, humanKey: string): HumanAccount {
  return c.st.humans.get(humanKey) ?? fail('HUMAN_NOT_FOUND', `human ${humanKey} does not exist`);
}

function isVerifiedAuthority(h: HumanAccount, signer: string): boolean {
  return h.authority !== null && h.authority === signer && h.identityStatus === 'IDENTITY_VERIFIED';
}

function positive(raw: string, what: string): bigint {
  const v = BigInt(raw);
  if (v <= 0n) fail('ZERO_AMOUNT', `${what} must be positive`);
  return v;
}

/** Program-owned token accounts whose balance is tied to on-chain accounting. */
function isProgramOwned(st: State, address: string): boolean {
  return address === REWARD_VAULT_ADDRESS || st.pools.has(address);
}

/**
 * A TOKEN_ASSOCIATION grant is usable for (human, grantee, mint) only while it is live AND its
 * grantor is still the human's current, identity-verified authority.
 */
function usableAssociation(c: Ctx, id: string | null, human: HumanAccount, grantee: string, mint: string): AuthorizationAccount {
  if (id === null) fail('AUTHORIZATION_INVALID', 'an authorizationId is required');
  const a = c.st.authorizations.get(id) ?? fail('AUTHORIZATION_INVALID', `authorization ${id} does not exist`);
  if (!isAuthorizationLive(a, c.nowSec)) fail('AUTHORIZATION_INVALID', `authorization ${id} is revoked or expired`);
  if (a.scope !== 'TOKEN_ASSOCIATION') fail('AUTHORIZATION_INVALID', `authorization ${id} has scope ${a.scope}`);
  if (a.humanKey !== human.humanKey) fail('AUTHORIZATION_INVALID', `authorization ${id} is for another human`);
  if (a.grantee !== grantee) fail('AUTHORIZATION_INVALID', `authorization ${id} was granted to another wallet`);
  if (a.mint !== null && a.mint !== mint) fail('AUTHORIZATION_INVALID', `authorization ${id} is scoped to another mint`);
  if (human.authority === null || a.grantor !== human.authority) fail('AUTHORIZATION_INVALID', `authorization ${id} was granted by a superseded authority`);
  if (human.identityStatus !== 'IDENTITY_VERIFIED') fail('AUTHORIZATION_INVALID', `human ${human.humanKey} is not identity verified`);
  return a;
}

/** Stored status, except AUTHORIZED/OFFICIAL_PARTNERSHIP read as EXPIRED once the grant has expired. */
export function effectiveRelationshipStatus(st: State, r: RelationshipAccount, nowSec: number): RelationshipStatus {
  if (r.status !== 'AUTHORIZED' && r.status !== 'OFFICIAL_PARTNERSHIP') return r.status;
  const a = r.authorizationId === null ? undefined : st.authorizations.get(r.authorizationId);
  if (!a || a.revokedAt !== null) return 'REVOKED';
  return a.expiresAt !== null && a.expiresAt <= nowSec ? 'EXPIRED' : r.status;
}

function revokeAuthorization(c: Ctx, a: AuthorizationAccount): void {
  c.j.set(c.st.authorizations, a.authorizationId, { ...a, revokedAt: c.nowSec, revokedBy: c.signer });
  c.emit({ type: 'AuthorizationRevoked', authorizationId: a.authorizationId, humanKey: a.humanKey, revokedBy: c.signer, revokedAt: c.nowSec });
  c.log(`authorization ${a.authorizationId} revoked`);
  for (const r of [...c.st.relationships.values()]) {
    if (r.authorizationId !== a.authorizationId) continue;
    if (r.status !== 'AUTHORIZED' && r.status !== 'OFFICIAL_PARTNERSHIP') continue;
    // `a` is the pre-revocation record, so `previous` reports EXPIRED when the grant had lapsed.
    const previous = a.expiresAt !== null && a.expiresAt <= c.nowSec ? 'EXPIRED' : r.status;
    c.j.set(c.st.relationships, r.mint, { ...r, status: 'REVOKED', setBy: c.signer, version: r.version + 1, updatedSlot: c.slot });
    c.emit({ type: 'RelationshipChanged', mint: r.mint, humanKey: r.humanKey, previous, status: 'REVOKED', authorizationId: r.authorizationId, setBy: c.signer });
    c.log(`relationship of ${r.mint} -> REVOKED (authorization revoked)`);
  }
}

// ---------- pools ----------

function createPool(
  c: Ctx,
  a: { salt: string; name: string; symbol: string; uri: string; humanKey: string },
  kind: PoolAccount['kind'],
  quoteMint: string,
  curve: { virtualQuoteReserve: bigint; graduationThreshold: bigint; feeBps: number },
): { mint: MintAccount; pool: PoolAccount } {
  const mintAddr = mintAddress(c.signer, a.salt);
  if (c.st.mints.has(mintAddr) || mintAddr === NATIVE_MINT) fail('ALREADY_EXISTS', `mint ${mintAddr} already exists`);
  const address = poolAddress(mintAddr);
  if (c.st.pools.has(address)) fail('ALREADY_EXISTS', `pool ${address} already exists`);

  const mint: MintAccount = {
    mint: mintAddr,
    name: a.name,
    symbol: a.symbol,
    uri: a.uri,
    decimals: TOKEN_DECIMALS,
    supply: TOKEN_TOTAL_SUPPLY,
    creator: c.signer,
    kind,
    humanKey: a.humanKey,
    createdSlot: c.slot,
    createdSignature: c.signature,
  };
  const pool: PoolAccount = {
    address,
    kind,
    baseMint: mintAddr,
    quoteMint,
    humanKey: a.humanKey,
    creator: c.signer,
    status: 'BONDING',
    baseReserve: TOKEN_TOTAL_SUPPLY,
    quoteReserve: curve.virtualQuoteReserve,
    virtualQuoteReserve: curve.virtualQuoteReserve,
    graduationThreshold: curve.graduationThreshold,
    feeBps: curve.feeBps,
    bondingFeeBps: curve.feeBps,
    feeConfigVersion: FEE_CONFIG_VERSION,
    graduatedSlot: null,
    createdSlot: c.slot,
    updatedSlot: c.slot,
  };
  // Pool addresses are derivable before the pool exists, so somebody may have pre-funded it.
  // Sweep such donations to the protocol so the pool starts with exactly zero real quote.
  const donated = c.balance(address, quoteMint);
  c.j.set(c.st.mints, mintAddr, mint);
  c.j.set(c.st.pools, address, pool);
  c.credit(address, mintAddr, TOKEN_TOTAL_SUPPLY);
  c.emit({ type: 'PoolCreated', pool: { ...pool }, mint: { ...mint } });
  c.log(`created ${kind} pool ${address} for mint ${mintAddr} (${a.symbol}), quote ${quoteMint}`);
  if (donated > 0n) {
    c.move(address, REWARD_VAULT_ADDRESS, quoteMint, donated, 'PROGRAM_ERROR');
    c.accrue(c.st.operator, quoteMint, donated);
    c.emit({ type: 'FeeAccrued', pool: address, role: 'PROTOCOL', recipient: c.st.operator, humanKey: null, mint: quoteMint, amount: donated, feeConfigVersion: FEE_CONFIG_VERSION, legIndex: 0 });
    c.log(`swept ${donated} pre-funded ${quoteMint} to the protocol`);
  }
  return { mint, pool };
}

function createHumanPool(c: Ctx, a: InstructionOf<'dbc.create_human_pool'>['args']): void {
  requireOperator(c);
  const human = requireHuman(c, a.humanKey);
  if (human.mint !== null) fail('ALREADY_EXISTS', `human ${a.humanKey} already has a token mint`);
  const { mint } = createPool(c, a, 'HUMAN', NATIVE_MINT, HUMAN_CURVE);
  c.j.set(c.st.humans, human.humanKey, { ...human, mint: mint.mint, updatedSlot: c.slot });
}

function createCoinPool(c: Ctx, a: InstructionOf<'dbc.create_coin_pool'>['args']): void {
  const human = requireHuman(c, a.humanKey);
  const humanMint = human.mint ?? fail('INVALID_CONFIG', `human ${a.humanKey} has no human market to quote against`);

  const b = COIN_CURVE_BOUNDS;
  const virtualQuoteReserve = BigInt(a.curve.virtualQuoteReserve);
  const graduationThreshold = BigInt(a.curve.graduationThreshold);
  if (virtualQuoteReserve < b.minVirtualQuoteReserve || virtualQuoteReserve > b.maxVirtualQuoteReserve) fail('INVALID_CONFIG', 'virtualQuoteReserve is out of bounds');
  if (graduationThreshold < virtualQuoteReserve * b.minThresholdMultiple || graduationThreshold > virtualQuoteReserve * b.maxThresholdMultiple) {
    fail('INVALID_CONFIG', 'graduationThreshold is out of bounds');
  }
  if (!b.allowedFeeBps.includes(a.curve.feeBps)) fail('INVALID_CONFIG', `feeBps ${a.curve.feeBps} is not allowed`);

  const mintAddr = mintAddress(c.signer, a.salt);
  let authorizationId: string | null = null;
  if (a.relationship === 'AUTHORIZED') {
    authorizationId = usableAssociation(c, a.authorizationId, human, c.signer, mintAddr).authorizationId;
  } else {
    if (!FEATURE_FLAGS.unofficialAssociation) fail('UNAUTHORIZED', 'unofficial community association is disabled');
    if (a.authorizationId !== null) fail('INVALID_CONFIG', 'COMMUNITY_ASSOCIATED launches must not reference an authorization');
  }

  const { mint } = createPool(c, a, 'COMMUNITY', humanMint, { virtualQuoteReserve, graduationThreshold, feeBps: a.curve.feeBps });
  const rel: RelationshipAccount = { mint: mint.mint, humanKey: a.humanKey, status: a.relationship, authorizationId, setBy: c.signer, version: 1, updatedSlot: c.slot };
  c.j.set(c.st.relationships, mint.mint, rel);
  c.emit({ type: 'RelationshipChanged', mint: mint.mint, humanKey: a.humanKey, previous: null, status: a.relationship, authorizationId, setBy: c.signer });
}

function isPaused(st: State, target: string): boolean {
  return st.paused.get(target) === true;
}

function mathQuote(pool: PoolAccount, side: 'buy' | 'sell', amountIn: bigint): LegQuote {
  try {
    return quoteLeg({ baseReserve: pool.baseReserve, quoteReserve: pool.quoteReserve, feeBps: pool.feeBps }, side, amountIn);
  } catch (e) {
    if (e instanceof MathError) fail(e.code === 'INVALID_INPUT' ? 'PROGRAM_ERROR' : e.code, e.message);
    throw e;
  }
}

function swapRoute(c: Ctx, a: InstructionOf<'dbc.swap_route'>['args']): void {
  const amountIn = positive(a.amountIn, 'amountIn');
  const minAmountOut = BigInt(a.minAmountOut);

  const legs = a.legs.map((l) => {
    const pool = c.st.pools.get(l.pool) ?? fail('POOL_NOT_FOUND', `pool ${l.pool} does not exist`);
    return l.side === 'buy'
      ? { address: pool.address, side: l.side, inMint: pool.quoteMint, outMint: pool.baseMint }
      : { address: pool.address, side: l.side, inMint: pool.baseMint, outMint: pool.quoteMint };
  });
  if (legs.length < 1 || legs.length > 2) fail('INVALID_ROUTE', 'a route has 1 or 2 legs');
  if (legs.length === 2) {
    if (legs[0]!.address === legs[1]!.address) fail('INVALID_ROUTE', 'a route may not use the same pool twice');
    if (legs[0]!.outMint !== legs[1]!.inMint) fail('INVALID_ROUTE', 'leg 1 output mint does not match leg 2 input mint');
  }
  if (isPaused(c.st, GLOBAL_PAUSE_TARGET)) fail('PAUSED', 'trading is paused globally');
  for (const l of legs) if (isPaused(c.st, l.address)) fail('PAUSED', `pool ${l.address} is paused`);

  const have = c.balance(c.signer, legs[0]!.inMint);
  if (have < amountIn) fail('INSUFFICIENT_FUNDS', `insufficient balance of ${legs[0]!.inMint}: have ${have}, need ${amountIn}`);

  let amount = amountIn;
  legs.forEach((leg, legIndex) => {
    const pool = c.st.pools.get(leg.address)!;
    const q = mathQuote(pool, leg.side, amount);

    if (leg.side === 'buy') {
      c.move(c.signer, pool.address, pool.quoteMint, amount);
      c.move(pool.address, REWARD_VAULT_ADDRESS, pool.quoteMint, q.fee, 'PROGRAM_ERROR');
      c.move(pool.address, c.signer, pool.baseMint, q.amountOut, 'INSUFFICIENT_LIQUIDITY');
    } else {
      const gross = pool.quoteReserve - q.reservesAfter.quoteReserve;
      if (gross > pool.quoteReserve - pool.virtualQuoteReserve) fail('INSUFFICIENT_LIQUIDITY', 'not enough real quote liquidity');
      c.move(c.signer, pool.address, pool.baseMint, amount);
      c.move(pool.address, c.signer, pool.quoteMint, q.amountOut, 'INSUFFICIENT_LIQUIDITY');
      c.move(pool.address, REWARD_VAULT_ADDRESS, pool.quoteMint, q.fee, 'INSUFFICIENT_LIQUIDITY');
    }

    let next: PoolAccount = { ...pool, baseReserve: q.reservesAfter.baseReserve, quoteReserve: q.reservesAfter.quoteReserve, updatedSlot: c.slot };
    c.emit({
      type: 'Swap',
      legIndex,
      pool: pool.address,
      kind: pool.kind,
      trader: c.signer,
      side: leg.side,
      inputMint: leg.inMint,
      outputMint: leg.outMint,
      amountIn: amount,
      amountOut: q.amountOut,
      fee: q.fee,
      feeMint: pool.quoteMint,
      baseReserveAfter: next.baseReserve,
      quoteReserveAfter: next.quoteReserve,
      priceImpactBps: q.priceImpactBps,
    });
    c.log(`leg ${legIndex + 1}: ${leg.side} @ ${pool.address} in ${amount} ${leg.inMint} -> out ${q.amountOut} ${leg.outMint}, fee ${q.fee} ${pool.quoteMint}`);

    // The fee was charged under the schedule in force BEFORE this trade, so it is split that way too.
    const split = pool.status === 'GRADUATED' ? FEE_SPLITS.GRADUATED : pool.kind === 'HUMAN' ? FEE_SPLITS.HUMAN_BONDING : FEE_SPLITS.COMMUNITY_BONDING;
    for (const share of splitFee(q.fee, split)) {
      if (share.amount === 0n) continue;
      const recipient = share.role === 'CREATOR' ? pool.creator : share.role === 'HUMAN' ? humanVaultAddress(pool.humanKey) : c.st.operator;
      c.accrue(recipient, pool.quoteMint, share.amount);
      c.emit({
        type: 'FeeAccrued',
        pool: pool.address,
        role: share.role,
        recipient,
        humanKey: share.role === 'HUMAN' ? pool.humanKey : null,
        mint: pool.quoteMint,
        amount: share.amount,
        feeConfigVersion: pool.feeConfigVersion,
        legIndex,
      });
    }

    if (leg.side === 'buy' && next.status === 'BONDING' && next.quoteReserve - next.virtualQuoteReserve >= next.graduationThreshold) {
      next = { ...next, status: 'GRADUATED', feeBps: GRADUATED_FEE_BPS, graduatedSlot: c.slot };
      c.emit({ type: 'Graduated', pool: pool.address, realQuoteReserve: next.quoteReserve - next.virtualQuoteReserve, newFeeBps: GRADUATED_FEE_BPS });
      c.log(`pool ${pool.address} graduated; fee is now ${GRADUATED_FEE_BPS} bps`);
    }
    c.j.set(c.st.pools, pool.address, next);
    amount = q.amountOut;
  });

  if (amount < minAmountOut) fail('SLIPPAGE_EXCEEDED', `output ${amount} is below the minimum ${minAmountOut}`);
}

// ---------- registry / ecosystem ----------

function setClaimState(c: Ctx, a: InstructionOf<'registry.set_claim_state'>['args']): void {
  requireOperator(c);
  const h = requireHuman(c, a.humanKey);
  const next: HumanAccount = { ...h, identityStatus: a.identityStatus, authority: a.authority, version: h.version + 1, updatedSlot: c.slot };
  c.j.set(c.st.humans, h.humanKey, next);
  c.emit({ type: 'ClaimStateChanged', humanKey: h.humanKey, identityStatus: next.identityStatus, authority: next.authority, version: next.version });
  c.log(`human ${h.humanKey}: ${next.identityStatus}, authority ${next.authority ?? 'none'}, version ${next.version}`);
  if (h.authority !== null && h.authority !== a.authority) {
    for (const auth of [...c.st.authorizations.values()]) {
      if (auth.humanKey === h.humanKey && auth.grantor === h.authority && isAuthorizationLive(auth, c.nowSec)) revokeAuthorization(c, auth);
    }
  }
}

function authorize(c: Ctx, a: InstructionOf<'registry.authorize'>['args']): void {
  const h = requireHuman(c, a.humanKey);
  if (!isVerifiedAuthority(h, c.signer)) fail('UNAUTHORIZED', `signer is not the verified authority of ${a.humanKey}`);
  if (c.st.authorizations.has(a.authorizationId)) fail('ALREADY_EXISTS', `authorization ${a.authorizationId} already exists`);
  if (a.expiresAt !== null && a.expiresAt <= c.nowSec) fail('INVALID_CONFIG', 'expiresAt must be in the future');
  const auth: AuthorizationAccount = {
    authorizationId: a.authorizationId,
    humanKey: a.humanKey,
    grantor: c.signer,
    grantee: a.grantee,
    scope: a.scope,
    mint: a.mint,
    expiresAt: a.expiresAt,
    revokedAt: null,
    revokedBy: null,
    createdSlot: c.slot,
    createdSignature: c.signature,
  };
  c.j.set(c.st.authorizations, auth.authorizationId, auth);
  c.emit({ type: 'AuthorizationGranted', authorization: { ...auth } });
  c.log(`authorization ${auth.authorizationId}: ${auth.scope} for ${auth.grantee}`);
}

function revokeAuthorizationIx(c: Ctx, a: InstructionOf<'registry.revoke_authorization'>['args']): void {
  const h = requireHuman(c, a.humanKey);
  const auth = c.st.authorizations.get(a.authorizationId);
  if (!auth || auth.humanKey !== a.humanKey) fail('AUTHORIZATION_INVALID', `authorization ${a.authorizationId} does not exist for ${a.humanKey}`);
  const allowed = c.signer === c.st.operator || c.signer === auth.grantee || (h.authority !== null && c.signer === h.authority);
  if (!allowed) fail('UNAUTHORIZED', 'only the human authority, the grantee or the operator may revoke');
  if (!isAuthorizationLive(auth, c.nowSec)) fail('AUTHORIZATION_INVALID', `authorization ${a.authorizationId} is already revoked or expired`);
  revokeAuthorization(c, auth);
}

function setRelationship(c: Ctx, a: InstructionOf<'ecosystem.set_relationship'>['args']): void {
  const mint = c.st.mints.get(a.mint);
  if (!mint || mint.kind !== 'COMMUNITY') fail('INVALID_MINT', `${a.mint} is not a community coin`);
  const human = requireHuman(c, mint.humanKey);
  const rel = c.st.relationships.get(mint.mint) ?? fail('PROGRAM_ERROR', 'relationship account missing');

  let authorizationId: string | null = null;
  if (a.status === 'AUTHORIZED' || a.status === 'OFFICIAL_PARTNERSHIP') {
    if (!isVerifiedAuthority(human, c.signer)) fail('UNAUTHORIZED', `only the verified authority of ${human.humanKey} may make an association official`);
    authorizationId = usableAssociation(c, a.authorizationId, human, mint.creator, mint.mint).authorizationId;
  } else if (c.signer !== c.st.operator && (human.authority === null || c.signer !== human.authority)) {
    fail('UNAUTHORIZED', 'only the human authority or the operator may change this relationship');
  }

  const previous = effectiveRelationshipStatus(c.st, rel, c.nowSec);
  c.j.set(c.st.relationships, mint.mint, { ...rel, status: a.status, authorizationId, setBy: c.signer, version: rel.version + 1, updatedSlot: c.slot });
  c.emit({ type: 'RelationshipChanged', mint: mint.mint, humanKey: human.humanKey, previous, status: a.status, authorizationId, setBy: c.signer });
  c.log(`relationship of ${mint.mint}: ${previous} -> ${a.status}`);
}

function proposeCollaboration(c: Ctx, a: InstructionOf<'ecosystem.propose_collaboration'>['args']): void {
  if (a.humanKeyA === a.humanKeyB) fail('INVALID_CONFIG', 'a collaboration needs two different humans');
  const ha = requireHuman(c, a.humanKeyA);
  requireHuman(c, a.humanKeyB);
  if (!isVerifiedAuthority(ha, c.signer)) fail('UNAUTHORIZED', `signer is not the verified authority of ${a.humanKeyA}`);
  if (c.st.collaborations.has(a.collabId)) fail('ALREADY_EXISTS', `collaboration ${a.collabId} already exists`);
  const collab = { collabId: a.collabId, humanKeyA: a.humanKeyA, humanKeyB: a.humanKeyB, termsHash: a.termsHash, status: 'PROPOSED' as const, proposedBy: c.signer, approvedBy: null, revokedBy: null, updatedSlot: c.slot };
  c.j.set(c.st.collaborations, collab.collabId, collab);
  c.emit({ type: 'CollaborationChanged', collaboration: { ...collab } });
}

function approveCollaboration(c: Ctx, a: InstructionOf<'ecosystem.approve_collaboration'>['args']): void {
  const collab = c.st.collaborations.get(a.collabId) ?? fail('INVALID_CONFIG', `collaboration ${a.collabId} does not exist`);
  const hb = requireHuman(c, collab.humanKeyB);
  if (!isVerifiedAuthority(hb, c.signer)) fail('UNAUTHORIZED', `signer is not the verified authority of ${collab.humanKeyB}`);
  if (collab.status !== 'PROPOSED') fail('INVALID_CONFIG', `collaboration ${a.collabId} is ${collab.status}, not PROPOSED`);
  const next = { ...collab, status: 'ACTIVE' as const, approvedBy: c.signer, updatedSlot: c.slot };
  c.j.set(c.st.collaborations, next.collabId, next);
  c.emit({ type: 'CollaborationChanged', collaboration: { ...next } });
}

function revokeCollaboration(c: Ctx, a: InstructionOf<'ecosystem.revoke_collaboration'>['args']): void {
  const collab = c.st.collaborations.get(a.collabId) ?? fail('INVALID_CONFIG', `collaboration ${a.collabId} does not exist`);
  const authorities = [c.st.humans.get(collab.humanKeyA)?.authority, c.st.humans.get(collab.humanKeyB)?.authority];
  if (c.signer !== c.st.operator && !authorities.includes(c.signer)) fail('UNAUTHORIZED', 'only a participating human authority or the operator may revoke');
  if (collab.status === 'REVOKED') fail('INVALID_CONFIG', `collaboration ${a.collabId} is already revoked`);
  const next = { ...collab, status: 'REVOKED' as const, revokedBy: c.signer, updatedSlot: c.slot };
  c.j.set(c.st.collaborations, next.collabId, next);
  c.emit({ type: 'CollaborationChanged', collaboration: { ...next } });
}

// ---------- rewards ----------

function payOut(c: Ctx, recipient: string, mint: string, humanKey: string | null): void {
  const inner = c.st.rewards.get(recipient);
  const e = inner?.get(mint);
  const claimable = e ? e.accrued - e.claimed : 0n;
  if (!inner || !e || claimable <= 0n) fail('NOTHING_TO_CLAIM', `nothing to claim in ${mint}`);
  c.move(REWARD_VAULT_ADDRESS, c.signer, mint, claimable, 'PROGRAM_ERROR');
  c.j.set(inner, mint, { accrued: e.accrued, claimed: e.claimed + claimable });
  c.emit({ type: 'RewardClaimed', claimant: c.signer, humanKey, mint, amount: claimable });
  c.log(`claimed ${claimable} ${mint}${humanKey ? ` from the vault of ${humanKey}` : ''}`);
}

// ---------- dispatch ----------

export function executeInstruction(c: Ctx, ix: Instruction): void {
  c.log(`Program ${programOf(ix.ix)} invoke: ${ix.ix}`);
  switch (ix.ix) {
    case 'faucet.airdrop': {
      if (c.st.cluster !== 'kintra-localnet') fail('UNAUTHORIZED', 'the faucet only exists on kintra-localnet');
      const lamports = positive(ix.args.lamports, 'lamports');
      if (lamports > FAUCET_MAX_LAMPORTS) fail('FAUCET_LIMIT', `airdrop is limited to ${FAUCET_MAX_LAMPORTS} lamports`);
      c.credit(c.signer, NATIVE_MINT, lamports);
      c.emit({ type: 'Airdrop', recipient: c.signer, lamports });
      c.log(`airdropped ${lamports} lamports`);
      break;
    }
    case 'system.transfer': {
      const lamports = positive(ix.args.lamports, 'lamports');
      if (isProgramOwned(c.st, ix.args.to)) fail('PROGRAM_ERROR', 'destination is a program-owned account');
      c.move(c.signer, ix.args.to, NATIVE_MINT, lamports);
      c.emit({ type: 'Transfer', from: c.signer, to: ix.args.to, mint: NATIVE_MINT, amount: lamports });
      c.log(`transferred ${lamports} lamports to ${ix.args.to}`);
      break;
    }
    case 'token.transfer': {
      if (!c.st.mints.has(ix.args.mint)) fail('INVALID_MINT', `mint ${ix.args.mint} does not exist`);
      const amount = positive(ix.args.amount, 'amount');
      if (isProgramOwned(c.st, ix.args.to)) fail('PROGRAM_ERROR', 'destination is a program-owned account');
      c.move(c.signer, ix.args.to, ix.args.mint, amount);
      c.emit({ type: 'Transfer', from: c.signer, to: ix.args.to, mint: ix.args.mint, amount });
      c.log(`transferred ${amount} of ${ix.args.mint} to ${ix.args.to}`);
      break;
    }
    case 'registry.initialize_human': {
      requireOperator(c);
      if (c.st.humans.has(ix.args.humanKey)) fail('ALREADY_EXISTS', `human ${ix.args.humanKey} already exists`);
      c.j.set(c.st.humans, ix.args.humanKey, {
        humanKey: ix.args.humanKey,
        identityStatus: 'UNCLAIMED',
        authority: null,
        metadataHash: ix.args.metadataHash,
        version: 1,
        mint: null,
        updatedSlot: c.slot,
      });
      c.emit({ type: 'HumanInitialized', humanKey: ix.args.humanKey, metadataHash: ix.args.metadataHash });
      c.log(`initialized human ${ix.args.humanKey}`);
      break;
    }
    case 'registry.set_claim_state':
      return setClaimState(c, ix.args);
    case 'registry.authorize':
      return authorize(c, ix.args);
    case 'registry.revoke_authorization':
      return revokeAuthorizationIx(c, ix.args);
    case 'ecosystem.set_relationship':
      return setRelationship(c, ix.args);
    case 'ecosystem.propose_collaboration':
      return proposeCollaboration(c, ix.args);
    case 'ecosystem.approve_collaboration':
      return approveCollaboration(c, ix.args);
    case 'ecosystem.revoke_collaboration':
      return revokeCollaboration(c, ix.args);
    case 'dbc.create_human_pool':
      return createHumanPool(c, ix.args);
    case 'dbc.create_coin_pool':
      return createCoinPool(c, ix.args);
    case 'dbc.swap_route':
      return swapRoute(c, ix.args);
    case 'rewards.claim':
      return payOut(c, c.signer, ix.args.mint, null);
    case 'rewards.claim_human': {
      const h = requireHuman(c, ix.args.humanKey);
      if (!isVerifiedAuthority(h, c.signer)) fail('UNAUTHORIZED', `signer is not the verified authority of ${ix.args.humanKey}`);
      return payOut(c, humanVaultAddress(h.humanKey), ix.args.mint, h.humanKey);
    }
    case 'admin.set_paused': {
      requireOperator(c);
      const { target, paused } = ix.args;
      if (target !== GLOBAL_PAUSE_TARGET && !c.st.pools.has(target)) fail('POOL_NOT_FOUND', `pause target ${target} is neither 'global' nor a pool`);
      c.j.set(c.st.paused, target, paused);
      c.emit({ type: 'PauseChanged', target, paused });
      c.log(`${target} ${paused ? 'paused' : 'resumed'}`);
      break;
    }
  }
}
