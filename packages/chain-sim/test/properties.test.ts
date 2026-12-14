/**
 * Property tests: random sequences of operations (valid and invalid) from several wallets.
 * After EVERY transaction the accounting invariants must hold, the recorded balance deltas must
 * equal the real balance changes, simulation must have predicted the outcome, quotes must equal
 * execution, and failures must leave everything but the network fee untouched.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  ChainSendError,
  MathError,
  NATIVE_MINT,
  NETWORK_FEE_LAMPORTS,
  TOKEN_TOTAL_SUPPLY,
  keypairFromSeed,
  mintAddress,
  poolAddress,
  quoteRoute,
  signTx,
  splitFee,
  FEE_SPLITS,
  type ChainEvent,
  type Instruction,
  type Keypair,
  type RouteQuote,
} from '@kintra/shared';
import { FEE_SINK_ADDRESS, REWARD_VAULT_ADDRESS, restoreSimChain } from '../src';
import { SOL, STANDARD_CURVE, accountsOf, airdrop, balanceDiff, balanceMap, coinPoolIx, deltaStrings, funded, setupCoin, setupHuman, swap, world, type Market, type World } from './harness';

const SEED = 20261213;
const slipArb = fc.constantFrom('none' as const, 'none' as const, 'exact' as const, 'over' as const);
const idx = fc.nat({ max: 1000 });
const lamportsArb = fc.oneof(
  { weight: 2, arbitrary: fc.bigInt({ min: 1n, max: 60n * SOL }) },
  { weight: 5, arbitrary: fc.bigInt({ min: 1_000_000n, max: 2n * SOL }) },
  { weight: 1, arbitrary: fc.bigInt({ min: 0n, max: 2_000n }) },
);
const bpsArb = fc.oneof({ weight: 5, arbitrary: fc.integer({ min: 1, max: 10_000 }) }, { weight: 1, arbitrary: fc.constantFrom(10_000, 12_000, 0) });
const statusArb = fc.constantFrom('IDENTITY_VERIFIED' as const, 'IDENTITY_VERIFIED' as const, 'DISPUTED' as const, 'UNCLAIMED' as const);
const relArb = fc.constantFrom('COMMUNITY_ASSOCIATED' as const, 'AUTHORIZED' as const, 'OFFICIAL_PARTNERSHIP' as const, 'REVOKED' as const);

const opArb = fc.oneof(
  { weight: 2, arbitrary: fc.record({ k: fc.constant('airdrop' as const), who: idx, sol: fc.integer({ min: 1, max: 110 }) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('sol' as const), who: idx, to: idx, lamports: lamportsArb }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('token' as const), who: idx, to: idx, mint: idx, bps: bpsArb }) },
  { weight: 9, arbitrary: fc.record({ k: fc.constant('swap1' as const), who: idx, pool: idx, side: fc.constantFrom('buy' as const, 'sell' as const), lamports: lamportsArb, bps: bpsArb, slip: slipArb }) },
  { weight: 9, arbitrary: fc.record({ k: fc.constant('route' as const), who: idx, coin: idx, dir: fc.constantFrom('buy' as const, 'sell' as const), lamports: lamportsArb, bps: bpsArb, slip: slipArb }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('badRoute' as const), who: idx, a: idx, b: idx, sideA: fc.constantFrom('buy' as const, 'sell' as const), sideB: fc.constantFrom('buy' as const, 'sell' as const), lamports: lamportsArb }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('createCoin' as const), who: idx, human: idx, salt: fc.integer({ min: 0, max: 5 }), authIdx: fc.option(idx), fee: fc.constantFrom(50, 100, 200, 75) }) },
  { weight: 4, arbitrary: fc.record({ k: fc.constant('claim' as const), who: idx, mint: idx }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('claimHuman' as const), who: idx, human: idx, mint: idx }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('pause' as const), who: idx, target: idx, paused: fc.constantFrom(true, false, false, false) }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('authorize' as const), who: idx, human: idx, grantee: idx, expires: fc.option(fc.integer({ min: -5, max: 20 }), { freq: 3 }) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('revoke' as const), who: idx, authIdx: idx }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('claimState' as const), who: idx, human: idx, status: statusArb, authority: fc.option(idx) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('setRel' as const), who: idx, coin: idx, status: relArb, authIdx: fc.option(idx) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('unfunded' as const), who: idx, mode: fc.constantFrom('transfer' as const, 'airdropThenFail' as const, 'bootstrap' as const) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant('multiFail' as const), who: idx, to: idx, lamports: lamportsArb }) },
);
type Op = typeof opArb extends fc.Arbitrary<infer T> ? T : never;

interface Model {
  w: World;
  actors: Keypair[];
  humans: Market[];
  coins: { mint: string; pool: string }[];
  authIds: string[];
}

async function setup(): Promise<Model> {
  const w = world();
  const humans = [await setupHuman(w, 'mira-okafor', 'humanmira01'), await setupHuman(w, 'kofi-mensah', 'humankofi01')];
  const traders = [await funded(w, 't0'), await funded(w, 't1'), await funded(w, 't2'), await funded(w, 't3', 3)];
  const coins = [await setupCoin(w, humans[0]!, traders[0]!, 'seedcoin001'), await setupCoin(w, humans[1]!, traders[1]!, 'seedcoin002')];
  // some human-token inventory so coin pools are reachable from the first operation
  await w.ok(traders[0]!, swap([{ pool: humans[0]!.pool, side: 'buy' }], SOL));
  await w.ok(traders[1]!, swap([{ pool: humans[1]!.pool, side: 'buy' }], SOL));
  return { w, actors: [...traders, w.operator, humans[0]!.authority, humans[1]!.authority], humans, coins, authIds: [] };
}

const pick = <T>(xs: T[], i: number): T => xs[i % xs.length]!;
const frac = (amount: bigint, bps: number) => (amount * BigInt(bps)) / 10_000n;

async function expectedRoute(m: Model, legs: { pool: string; side: 'buy' | 'sell' }[], amountIn: bigint): Promise<RouteQuote | null> {
  const pools = await Promise.all(legs.map((l) => m.w.chain.getPool(l.pool)));
  if (pools.some((p) => p === null)) return null;
  try {
    return quoteRoute(legs.map((l, i) => ({ pool: { baseReserve: pools[i]!.baseReserve, quoteReserve: pools[i]!.quoteReserve, feeBps: pools[i]!.feeBps }, side: l.side })), amountIn);
  } catch (e) {
    if (e instanceof MathError) return null;
    throw e;
  }
}

interface Planned {
  signer: Keypair;
  ixs: Instruction[];
  expected?: RouteQuote | null;
  slip?: 'none' | 'exact' | 'over';
}

async function plan(m: Model, op: Op): Promise<Planned> {
  const { w } = m;
  let signer = pick(m.actors, op.who);
  /** Usually trade from a wallet that actually holds the input token, so sells are not all ZERO_AMOUNT. */
  const preferHolder = async (mint: string) => {
    if (op.who % 7 === 0) return;
    for (let i = 0; i < m.actors.length; i++) {
      const candidate = pick(m.actors, op.who + i);
      if ((await w.chain.getTokenBalance(candidate.publicKey, mint)) > 0n) {
        signer = candidate;
        return;
      }
    }
  };
  const allPools = [...m.humans.map((h) => h.pool), ...m.coins.map((c) => c.pool)];
  const allMints = [NATIVE_MINT, ...m.humans.map((h) => h.mint), ...m.coins.map((c) => c.mint)];
  const withSlip = async (legs: { pool: string; side: 'buy' | 'sell' }[], amountIn: bigint, slip: 'none' | 'exact' | 'over'): Promise<Planned> => {
    const expected = await expectedRoute(m, legs, amountIn);
    const min = slip === 'none' || !expected ? 0n : slip === 'exact' ? expected.amountOut : expected.amountOut + 1n;
    return { signer, ixs: [swap(legs, amountIn, min)], expected, slip };
  };

  switch (op.k) {
    case 'airdrop':
      return { signer, ixs: [airdrop(op.sol)] };
    case 'sol':
      return { signer, ixs: [{ ix: 'system.transfer', args: { to: pick([...m.actors.map((a) => a.publicKey), ...allPools, REWARD_VAULT_ADDRESS, FEE_SINK_ADDRESS, poolAddress(mintAddress(signer.publicKey, 'randcoin0001'))], op.to), lamports: op.lamports.toString() } }] };
    case 'token': {
      const mint = pick(allMints, op.mint);
      const to = pick([...m.actors.map((a) => a.publicKey), ...allPools, poolAddress(mintAddress(signer.publicKey, 'randcoin0002'))], op.to);
      return { signer, ixs: [{ ix: 'token.transfer', args: { mint, to, amount: frac(await w.chain.getTokenBalance(signer.publicKey, mint), op.bps).toString() } }] };
    }
    case 'swap1': {
      const pool = (await w.chain.getPool(pick(allPools, op.pool)))!;
      const inMint = op.side === 'buy' ? pool.quoteMint : pool.baseMint;
      if (inMint !== NATIVE_MINT) await preferHolder(inMint);
      const amountIn = inMint === NATIVE_MINT ? op.lamports : frac(await w.chain.getTokenBalance(signer.publicKey, inMint), op.bps);
      return withSlip([{ pool: pool.address, side: op.side }], amountIn, op.slip);
    }
    case 'route': {
      const coin = pick(m.coins, op.coin);
      const humanPool = (await w.chain.getPool(coin.pool))!.quoteMint;
      const hp = poolAddress(humanPool);
      if (op.dir === 'sell') await preferHolder(coin.mint);
      return op.dir === 'buy'
        ? withSlip([{ pool: hp, side: 'buy' }, { pool: coin.pool, side: 'buy' }], op.lamports, op.slip)
        : withSlip([{ pool: coin.pool, side: 'sell' }, { pool: hp, side: 'sell' }], frac(await w.chain.getTokenBalance(signer.publicKey, coin.mint), op.bps), op.slip);
    }
    case 'badRoute':
      return { signer, ixs: [swap([{ pool: pick([...allPools, allMints[1]!], op.a), side: op.sideA }, { pool: pick(allPools, op.b), side: op.sideB }], op.lamports)] };
    case 'createCoin': {
      const human = pick(m.humans, op.human);
      const salt = `randcoin000${op.salt}`;
      const authorizationId = op.authIdx === null || m.authIds.length === 0 ? null : pick(m.authIds, op.authIdx);
      return { signer, ixs: [coinPoolIx(human.humanKey, salt, { relationship: authorizationId ? 'AUTHORIZED' : 'COMMUNITY_ASSOCIATED', authorizationId, curve: { ...STANDARD_CURVE, feeBps: op.fee } })] };
    }
    case 'claim':
      // biased towards wallets and mints that actually accrue (operator = PROTOCOL share, traders 0/1 = coin creators)
      return { signer: pick([w.operator, m.actors[0]!, m.actors[1]!, signer], op.who), ixs: [{ ix: 'rewards.claim', args: { mint: pick(op.mint % 4 === 0 ? allMints : allMints.slice(0, 3), op.mint) } }] };
    case 'claimHuman': {
      const human = pick(m.humans, op.human);
      const current = (await w.chain.getHuman(human.humanKey))!.authority;
      const by = op.who % 4 === 0 ? signer : (m.actors.find((a) => a.publicKey === current) ?? signer);
      return { signer: by, ixs: [{ ix: 'rewards.claim_human', args: { humanKey: human.humanKey, mint: pick(op.mint % 4 === 0 ? allMints : allMints.slice(0, 3), op.mint) } }] };
    }
    case 'pause':
      // mostly the operator, sometimes an unauthorized wallet
      return { signer: op.who % 5 === 0 ? signer : w.operator, ixs: [{ ix: 'admin.set_paused', args: { target: pick(['global', ...allPools], op.target), paused: op.paused } }] };
    case 'authorize': {
      const human = pick(m.humans, op.human);
      const current = (await w.chain.getHuman(human.humanKey))!.authority;
      const by = op.who % 4 === 0 ? signer : (m.actors.find((a) => a.publicKey === current) ?? signer);
      const id = `auth-${String(m.authIds.length).padStart(6, '0')}`;
      m.authIds.push(id);
      return { signer: by, ixs: [{ ix: 'registry.authorize', args: { humanKey: human.humanKey, authorizationId: id, grantee: pick(m.actors, op.grantee).publicKey, scope: 'TOKEN_ASSOCIATION', mint: null, expiresAt: op.expires === null ? null : Math.floor(w.clock.t / 1000) + op.expires } }] };
    }
    case 'revoke': {
      const id = m.authIds.length ? pick(m.authIds, op.authIdx) : 'auth-missing';
      const humanKey = (await w.chain.getAuthorization(id))?.humanKey ?? m.humans[0]!.humanKey;
      // mostly the operator (always entitled), sometimes whoever was picked (grantee, authority or a stranger)
      return { signer: op.who % 3 === 0 ? signer : w.operator, ixs: [{ ix: 'registry.revoke_authorization', args: { humanKey, authorizationId: id } }] };
    }
    case 'claimState':
      return { signer: op.who % 6 === 0 ? signer : w.operator, ixs: [{ ix: 'registry.set_claim_state', args: { humanKey: pick(m.humans, op.human).humanKey, identityStatus: op.status, authority: op.authority === null ? null : pick(m.actors, op.authority).publicKey } }] };
    case 'setRel': {
      const coin = pick(m.coins, op.coin);
      const humanKey = (await w.chain.getRelationship(coin.mint))!.humanKey;
      const current = (await w.chain.getHuman(humanKey))!.authority;
      const by = op.who % 3 === 0 ? signer : (m.actors.find((a) => a.publicKey === current) ?? signer);
      return { signer: by, ixs: [{ ix: 'ecosystem.set_relationship', args: { mint: coin.mint, status: op.status, authorizationId: op.authIdx === null || !m.authIds.length ? null : pick(m.authIds, op.authIdx) } }] };
    }
    case 'unfunded': {
      // a wallet that may hold no lamports at all: it can only land a transaction that starts with an airdrop
      const fresh = keypairFromSeed('unfunded:' + (op.who % 4));
      const to = m.actors[0]!.publicKey;
      if (op.mode === 'transfer') return { signer: fresh, ixs: [{ ix: 'system.transfer', args: { to, lamports: '1' } }] };
      if (op.mode === 'bootstrap') return { signer: fresh, ixs: [airdrop(1), { ix: 'system.transfer', args: { to, lamports: '1000' } }] };
      return { signer: fresh, ixs: [airdrop(1), { ix: 'rewards.claim', args: { mint: to } }] };
    }
    case 'multiFail': {
      // real effects first (transfer, swap, claim attempt), then an instruction that can never succeed
      const to = pick(m.actors, op.to).publicKey;
      return {
        signer,
        ixs: [
          { ix: 'system.transfer', args: { to, lamports: (op.lamports + 1n).toString() } },
          swap([{ pool: m.humans[0]!.pool, side: 'buy' }, { pool: m.coins[0]!.pool, side: 'buy' }], op.lamports + 1_000_000n),
          { ix: 'token.transfer', args: { mint: to, to, amount: '1' } },
        ],
      };
    }
  }
}

const stats = { confirmed: 0, failed: 0, rejected: 0, swaps: 0, twoLeg: 0, graduated: 0, claims: 0, slippage: 0, revoked: 0, coins: 0, codes: new Set<string>() };

async function step(m: Model, op: Op): Promise<void> {
  const { w } = m;
  w.tick(op.k === 'authorize' ? 3 : 1);
  const p = await plan(m, op);
  const tx = await w.build(p.signer, p.ixs);

  const before = w.chain.snapshot();
  const accountsBefore = accountsOf(w.chain);
  const balancesBefore = balanceMap(w.chain);
  const feeOnly = [`${FEE_SINK_ADDRESS}|${NATIVE_MINT}=${NETWORK_FEE_LAMPORTS}`, `${p.signer.publicKey}|${NATIVE_MINT}=-${NETWORK_FEE_LAMPORTS}`].sort();

  const sim = await w.chain.simulate(tx);
  expect(w.chain.snapshot()).toBe(before); // simulation never mutates

  let signature: string;
  try {
    ({ signature } = await w.chain.send(signTx(tx, p.signer)));
  } catch (e) {
    if (!(e instanceof ChainSendError)) throw e;
    stats.rejected++;
    stats.codes.add(e.code);
    expect(sim).toMatchObject({ ok: false, error: { code: e.code, instructionIndex: null } });
    expect(w.chain.snapshot()).toBe(before); // a transaction that never lands changes nothing at all
    return;
  }
  const t = (await w.chain.getTransaction(signature))!;

  // simulation predicted the landed result exactly
  expect(sim.ok).toBe(t.status === 'confirmed');
  expect(sim.error).toEqual(t.error);
  // (a simulation has no signature yet, so created-by-signature fields read "simulated")
  const simEvents = structuredClone(sim.events);
  for (const e of simEvents) {
    if (e.type === 'AuthorizationGranted') e.authorization.createdSignature = signature;
    if (e.type === 'PoolCreated') e.mint.createdSignature = signature;
  }
  expect(simEvents).toEqual(t.events);
  expect(sim.balanceDeltas).toEqual(t.balanceDeltas);

  // recorded deltas are the real balance changes
  expect(balanceDiff(balancesBefore, balanceMap(w.chain))).toEqual(deltaStrings(t));

  if (t.status === 'failed') {
    stats.failed++;
    stats.codes.add(t.error!.code);
    if (t.error!.code === 'SLIPPAGE_EXCEEDED') stats.slippage++;
    // atomicity: nothing but the network fee
    expect(t.events).toEqual([]);
    expect(deltaStrings(t)).toEqual(feeOnly);
    const accountsAfter = accountsOf(w.chain);
    delete accountsBefore.balances;
    delete accountsAfter.balances;
    expect(accountsAfter).toEqual(accountsBefore);
  } else {
    stats.confirmed++;
    const swaps = t.events.filter((e): e is Extract<ChainEvent, { type: 'Swap' }> => e.type === 'Swap');
    if (p.expected !== undefined && swaps.length) {
      // quote on the pre-state === execution, leg by leg
      expect(p.expected).not.toBeNull();
      expect(swaps.map((s) => [s.amountIn, s.amountOut, s.fee, s.priceImpactBps])).toEqual(p.expected!.legs.map((l) => [l.amountIn, l.amountOut, l.fee, l.priceImpactBps]));
      expect(swaps.at(-1)!.amountOut).toBe(p.expected!.amountOut);
      stats.swaps++;
      if (swaps.length === 2) stats.twoLeg++;
    }
    // every fee is split exactly
    t.events.forEach((e, i) => {
      if (e.type !== 'Swap') return;
      let sum = 0n;
      for (let j = i + 1; t.events[j]?.type === 'FeeAccrued'; j++) sum += (t.events[j] as Extract<ChainEvent, { type: 'FeeAccrued' }>).amount;
      expect(sum).toBe(e.fee);
    });
    for (const e of t.events) {
      if (e.type === 'Graduated') stats.graduated++;
      if (e.type === 'RewardClaimed') stats.claims++;
      if (e.type === 'AuthorizationRevoked') stats.revoked++;
      if (e.type === 'PoolCreated') {
        stats.coins++;
        m.coins.push({ mint: e.mint.mint, pool: e.pool.address });
      }
    }
  }
  // a swap asking for more than the exact quote can never confirm
  if (p.slip === 'over' && p.expected) expect(t.status).toBe('failed');

  expect(w.chain.audit()).toEqual([]);
}

/** The invariants re-derived independently of `audit()`, from the snapshot alone. */
function independentAudit(m: Model): void {
  const s = JSON.parse(m.w.chain.snapshot(), (_k, v) => (v && typeof v === 'object' && typeof v.$n === 'string' ? BigInt(v.$n) : v)) as {
    balances: [string, [string, bigint][]][];
    pools: { address: string; baseMint: string; quoteMint: string; baseReserve: bigint; quoteReserve: bigint; virtualQuoteReserve: bigint }[];
    rewards: [string, [string, { accrued: bigint; claimed: bigint }][]][];
    ledger: { status: string; events: ChainEvent[] }[];
  };
  const balances = new Map(s.balances.map(([mint, owners]) => [mint, new Map(owners)]));
  const total = (mint: string) => [...(balances.get(mint)?.values() ?? [])].reduce((a, b) => a + b, 0n);
  const held = (owner: string, mint: string) => balances.get(mint)?.get(owner) ?? 0n;
  for (const owners of balances.values()) for (const v of owners.values()) expect(v >= 0n).toBe(true);

  // 1. lamport conservation
  const airdropped = s.ledger.flatMap((t) => t.events).reduce((sum, e) => (e.type === 'Airdrop' ? sum + e.lamports : sum), 0n);
  expect(total(NATIVE_MINT)).toBe(airdropped);
  expect(held(FEE_SINK_ADDRESS, NATIVE_MINT) >= BigInt(s.ledger.length) * NETWORK_FEE_LAMPORTS).toBe(true);
  // 2. token conservation + 3. pool solvency
  expect(s.pools.length).toBe(m.humans.length + m.coins.length);
  for (const p of s.pools) {
    expect(total(p.baseMint)).toBe(TOKEN_TOTAL_SUPPLY);
    expect(held(p.address, p.quoteMint)).toBe(p.quoteReserve - p.virtualQuoteReserve);
    expect(held(p.address, p.baseMint)).toBe(p.baseReserve);
  }
  // 4. reward vault
  const owed = new Map<string, bigint>();
  for (const [, entries] of s.rewards) {
    for (const [mint, e] of entries) {
      expect(e.claimed <= e.accrued).toBe(true);
      owed.set(mint, (owed.get(mint) ?? 0n) + e.accrued - e.claimed);
    }
  }
  for (const mint of balances.keys()) expect(held(REWARD_VAULT_ADDRESS, mint)).toBe(owed.get(mint) ?? 0n);
  // reward ledger === event stream
  const accrued = new Map<string, bigint>();
  const claimed = new Map<string, bigint>();
  for (const e of s.ledger.flatMap((t) => t.events)) {
    if (e.type === 'FeeAccrued') accrued.set(e.mint, (accrued.get(e.mint) ?? 0n) + e.amount);
    if (e.type === 'RewardClaimed') claimed.set(e.mint, (claimed.get(e.mint) ?? 0n) + e.amount);
  }
  for (const mint of balances.keys()) expect((accrued.get(mint) ?? 0n) - (claimed.get(mint) ?? 0n)).toBe(owed.get(mint) ?? 0n);
}

describe('properties', () => {
  it('splitFee always sums to the fee for every configured split', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 30n }), fc.constantFrom(...Object.values(FEE_SPLITS)), (fee, split) => {
        const parts = splitFee(fee, split);
        expect(parts.reduce((s, p) => s + p.amount, 0n)).toBe(fee);
        expect(parts.every((p) => p.amount >= 0n)).toBe(true);
      }),
      { seed: SEED },
    );
  });

  it('random operation sequences preserve every invariant', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 15, maxLength: 45 }), async (ops) => {
        const m = await setup();
        for (const op of ops) await step(m, op);
        independentAudit(m);

        // 7. snapshot -> restore -> snapshot is byte-identical, and the restored chain behaves the same
        const snap = m.w.chain.snapshot();
        const restored = restoreSimChain(snap, { operator: m.w.operator, now: m.w.now });
        expect(restored.snapshot()).toBe(snap);
        m.w.tick();
        for (const kp of m.actors) {
          const signed = signTx(await m.w.build(kp, [{ ix: 'rewards.claim', args: { mint: NATIVE_MINT } }, swap([{ pool: m.humans[1]!.pool, side: 'buy' }], 1_000_000n)]), kp);
          const a = await m.w.chain.send(signed).catch((e: ChainSendError) => e.code);
          const b = await restored.send(signed).catch((e: ChainSendError) => e.code);
          expect(b).toEqual(a);
        }
        expect(restored.snapshot()).toBe(m.w.chain.snapshot());
        expect(m.w.chain.audit()).toEqual([]);
      }),
      { seed: SEED, numRuns: 40, endOnFailure: true },
    );

    if (process.env.CHAIN_SIM_STATS) console.log(JSON.stringify({ ...stats, codes: [...stats.codes].sort() }));
    // the generator really exercised the interesting paths (deterministic: fixed seed)
    expect(stats.confirmed).toBeGreaterThan(200);
    expect(stats.failed).toBeGreaterThan(100);
    expect(stats.rejected).toBeGreaterThan(5);
    expect(stats.swaps).toBeGreaterThan(120);
    expect(stats.twoLeg).toBeGreaterThan(50);
    expect(stats.slippage).toBeGreaterThan(10);
    expect(stats.claims).toBeGreaterThan(20);
    expect(stats.graduated).toBeGreaterThan(0);
    expect(stats.coins).toBeGreaterThan(0);
    expect(stats.revoked).toBeGreaterThan(0);
    for (const code of ['SLIPPAGE_EXCEEDED', 'INSUFFICIENT_FUNDS', 'PAUSED', 'UNAUTHORIZED', 'NOTHING_TO_CLAIM', 'INVALID_ROUTE', 'INVALID_MINT']) expect([...stats.codes]).toContain(code);
  }, 240_000);
});
