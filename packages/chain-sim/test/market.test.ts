import { describe, expect, it } from 'vitest';
import {
  FEE_CONFIG_VERSION,
  GRADUATED_FEE_BPS,
  HUMAN_CURVE,
  NATIVE_MINT,
  NETWORK_FEE_LAMPORTS,
  TOKEN_TOTAL_SUPPLY,
  TOKEN_UNIT,
  humanVaultAddress,
  keypairFromSeed,
  mintAddress,
  poolAddress,
  quoteRoute,
  type ChainEvent,
  type Instruction,
  type PoolAccount,
  COIN_CURVE_BOUNDS,
} from '@kintra/shared';
import { FEE_SINK_ADDRESS, REWARD_VAULT_ADDRESS } from '../src';
import { SOL, STANDARD_CURVE, accountsOf, airdrop, balanceDiff, balanceMap, coinPoolIx, deltaStrings, funded, setupCoin, setupHuman, swap, world } from './harness';

type Ev<T extends ChainEvent['type']> = Extract<ChainEvent, { type: T }>;
const of = <T extends ChainEvent['type']>(events: ChainEvent[], type: T) => events.filter((e): e is Ev<T> => e.type === type);
const reserves = (p: PoolAccount) => ({ baseReserve: p.baseReserve, quoteReserve: p.quoteReserve, feeBps: p.feeBps });

async function base() {
  const w = world();
  const mira = await setupHuman(w, 'mira-okafor', 'humanmira01');
  const creator = await funded(w, 'creator');
  const trader = await funded(w, 'trader');
  const coin = await setupCoin(w, mira, creator, 'coinsalt001');
  return { w, mira, creator, trader, coin };
}

describe('pool creation', () => {
  it('creates the human market with the HUMAN_CURVE and the full supply in the pool', async () => {
    const { w, mira } = await base();
    const pool = (await w.chain.getPoolByMint(mira.mint))!;
    expect(pool).toMatchObject({
      address: mira.pool,
      kind: 'HUMAN',
      baseMint: mira.mint,
      quoteMint: NATIVE_MINT,
      humanKey: mira.humanKey,
      creator: w.operator.publicKey,
      status: 'BONDING',
      baseReserve: TOKEN_TOTAL_SUPPLY,
      quoteReserve: HUMAN_CURVE.virtualQuoteReserve,
      virtualQuoteReserve: HUMAN_CURVE.virtualQuoteReserve,
      graduationThreshold: HUMAN_CURVE.graduationThreshold,
      feeBps: HUMAN_CURVE.feeBps,
      bondingFeeBps: HUMAN_CURVE.feeBps,
      feeConfigVersion: FEE_CONFIG_VERSION,
      graduatedSlot: null,
    });
    expect(await w.chain.getPool(mira.pool)).toEqual(pool);
    expect(await w.chain.getMint(mira.mint)).toMatchObject({ kind: 'HUMAN', supply: TOKEN_TOTAL_SUPPLY, creator: w.operator.publicKey, humanKey: mira.humanKey });
    expect(await w.chain.getTokenBalance(mira.pool, mira.mint)).toBe(TOKEN_TOTAL_SUPPLY);
    expect(await w.chain.getBalance(mira.pool)).toBe(0n);
    expect((await w.chain.getHuman(mira.humanKey))?.mint).toBe(mira.mint);
    expect(await w.chain.getTokenHolders(mira.mint, 10)).toEqual({ holders: [{ owner: mira.pool, amount: TOKEN_TOTAL_SUPPLY }], holderCount: 1 });
  });

  it('guards human pool creation', async () => {
    const { w, mira, trader } = await base();
    const ix = (humanKey: string, salt: string): Instruction => ({ ix: 'dbc.create_human_pool', args: { humanKey, salt, name: 'X', symbol: 'XX', uri: '' } });
    expect(await w.code(trader, ix(mira.humanKey, 'othersalt01'))).toBe('UNAUTHORIZED');
    expect(await w.code(w.operator, ix('ghost-human', 'othersalt01'))).toBe('HUMAN_NOT_FOUND');
    expect(await w.code(w.operator, ix(mira.humanKey, 'othersalt01'))).toBe('ALREADY_EXISTS');
    await w.ok(w.operator, { ix: 'registry.initialize_human', args: { humanKey: 'second-human', metadataHash: '' } });
    expect(await w.code(w.operator, ix('second-human', 'humanmira01'))).toBe('ALREADY_EXISTS'); // salt -> same mint
    expect(await w.chain.listPools()).toHaveLength(2);
  });

  it('guards community coin creation and validates the curve', async () => {
    const { w, mira, creator, coin } = await base();
    expect(await w.chain.getPool(coin.pool)).toMatchObject({ kind: 'COMMUNITY', quoteMint: mira.mint, creator: creator.publicKey, baseReserve: TOKEN_TOTAL_SUPPLY, quoteReserve: BigInt(STANDARD_CURVE.virtualQuoteReserve), feeBps: 100 });
    expect(await w.chain.getTokenBalance(coin.pool, mira.mint)).toBe(0n);

    await w.ok(w.operator, { ix: 'registry.initialize_human', args: { humanKey: 'no-market', metadataHash: '' } });
    expect(await w.code(creator, coinPoolIx('ghost-human', 'coinsalt002'))).toBe('HUMAN_NOT_FOUND');
    expect(await w.code(creator, coinPoolIx('no-market', 'coinsalt002'))).toBe('INVALID_CONFIG');
    expect(await w.code(creator, coinPoolIx(mira.humanKey, 'coinsalt001'))).toBe('ALREADY_EXISTS');

    const v = BigInt(STANDARD_CURVE.virtualQuoteReserve);
    const bad = [
      { ...STANDARD_CURVE, feeBps: 99 },
      { ...STANDARD_CURVE, feeBps: -100 },
      { ...STANDARD_CURVE, virtualQuoteReserve: (COIN_CURVE_BOUNDS.minVirtualQuoteReserve - 1n).toString() },
      { ...STANDARD_CURVE, virtualQuoteReserve: (COIN_CURVE_BOUNDS.maxVirtualQuoteReserve + 1n).toString(), graduationThreshold: ((COIN_CURVE_BOUNDS.maxVirtualQuoteReserve + 1n) * 3n).toString() },
      { ...STANDARD_CURVE, graduationThreshold: (v * 2n - 1n).toString() },
      { ...STANDARD_CURVE, graduationThreshold: (v * 5n + 1n).toString() },
    ];
    for (const curve of bad) expect(await w.code(creator, coinPoolIx(mira.humanKey, 'coinsalt002', { curve }))).toBe('INVALID_CONFIG');
    await w.ok(creator, coinPoolIx(mira.humanKey, 'coinsalt002', { curve: { ...STANDARD_CURVE, graduationThreshold: (v * 5n).toString(), feeBps: 200 } }));
    expect(await w.chain.listPools()).toHaveLength(3);
    expect(w.chain.audit()).toEqual([]);
  });

  it('sweeps lamports pre-sent to a future pool address and refuses transfers into live pools', async () => {
    const w = world();
    const a = await funded(w, 'a', 5);
    const futureMint = mintAddress(w.operator.publicKey, 'humanmira01');
    await w.ok(a, { ix: 'system.transfer', args: { to: poolAddress(futureMint), lamports: '777' } });
    const mira = await setupHuman(w, 'mira-okafor', 'humanmira01');
    expect(await w.chain.getBalance(mira.pool)).toBe(0n);
    expect(await w.chain.getClaimable(w.operator.publicKey)).toEqual([{ mint: NATIVE_MINT, accrued: 777n, claimed: 0n, claimable: 777n }]);
    expect(w.chain.audit()).toEqual([]);

    expect(await w.code(a, { ix: 'system.transfer', args: { to: mira.pool, lamports: '1' } })).toBe('PROGRAM_ERROR');
    expect(await w.code(a, { ix: 'system.transfer', args: { to: REWARD_VAULT_ADDRESS, lamports: '1' } })).toBe('PROGRAM_ERROR');
    await w.ok(a, swap([{ pool: mira.pool, side: 'buy' }], SOL));
    expect(await w.code(a, { ix: 'token.transfer', args: { mint: mira.mint, to: mira.pool, amount: '1' } })).toBe('PROGRAM_ERROR');
    expect(w.chain.audit()).toEqual([]);
  });
});

describe('swaps', () => {
  it('executes a single-leg buy and sell exactly as quoted', async () => {
    const { w, mira, trader } = await base();
    const pre = (await w.chain.getPool(mira.pool))!;
    const q = quoteRoute([{ pool: reserves(pre), side: 'buy' }], SOL);
    const before = await w.chain.getBalance(trader.publicKey);

    const t = await w.ok(trader, swap([{ pool: mira.pool, side: 'buy' }], SOL, q.amountOut));
    expect(await w.chain.getTokenBalance(trader.publicKey, mira.mint)).toBe(q.amountOut);
    expect(await w.chain.getBalance(trader.publicKey)).toBe(before - SOL - NETWORK_FEE_LAMPORTS);
    const [s] = of(t.events, 'Swap');
    expect(s).toMatchObject({ legIndex: 0, pool: mira.pool, kind: 'HUMAN', trader: trader.publicKey, side: 'buy', inputMint: NATIVE_MINT, outputMint: mira.mint, amountIn: SOL, amountOut: q.amountOut, fee: q.legs[0]!.fee, feeMint: NATIVE_MINT, priceImpactBps: q.legs[0]!.priceImpactBps });
    const post = (await w.chain.getPool(mira.pool))!;
    expect(post).toMatchObject(q.legs[0]!.reservesAfter);
    expect(s).toMatchObject({ baseReserveAfter: post.baseReserve, quoteReserveAfter: post.quoteReserve });
    expect(await w.chain.getBalance(mira.pool)).toBe(SOL - q.legs[0]!.fee);
    expect(await w.chain.getBalance(REWARD_VAULT_ADDRESS)).toBe(q.legs[0]!.fee);
    expect(deltaStrings(t)).toEqual(
      [
        `${trader.publicKey}|${NATIVE_MINT}=${-SOL - NETWORK_FEE_LAMPORTS}`,
        `${trader.publicKey}|${mira.mint}=${q.amountOut}`,
        `${mira.pool}|${NATIVE_MINT}=${SOL - q.legs[0]!.fee}`,
        `${mira.pool}|${mira.mint}=${-q.amountOut}`,
        `${REWARD_VAULT_ADDRESS}|${NATIVE_MINT}=${q.legs[0]!.fee}`,
        `${FEE_SINK_ADDRESS}|${NATIVE_MINT}=${NETWORK_FEE_LAMPORTS}`,
      ].sort(),
    );

    const half = q.amountOut / 2n;
    const qs = quoteRoute([{ pool: reserves(post), side: 'sell' }], half);
    const solBefore = await w.chain.getBalance(trader.publicKey);
    const ts = await w.ok(trader, swap([{ pool: mira.pool, side: 'sell' }], half, qs.amountOut));
    expect(await w.chain.getBalance(trader.publicKey)).toBe(solBefore + qs.amountOut - NETWORK_FEE_LAMPORTS);
    expect(of(ts.events, 'Swap')[0]).toMatchObject({ side: 'sell', amountIn: half, amountOut: qs.amountOut, fee: qs.legs[0]!.fee, feeMint: NATIVE_MINT });
    expect(await w.chain.getTokenAccounts(trader.publicKey)).toEqual([{ mint: mira.mint, amount: q.amountOut - half }]);
    expect((await w.chain.getTokenHolders(mira.mint, 1)).holderCount).toBe(2);
    expect(w.chain.audit()).toEqual([]);
  });

  it('executes the two-leg route SOL -> human token -> coin (and back) atomically, exactly as quoted', async () => {
    const { w, mira, trader, coin } = await base();
    const legsBuy = [{ pool: mira.pool, side: 'buy' as const }, { pool: coin.pool, side: 'buy' as const }];
    const q = quoteRoute([{ pool: reserves((await w.chain.getPool(mira.pool))!), side: 'buy' }, { pool: reserves((await w.chain.getPool(coin.pool))!), side: 'buy' }], 2n * SOL);

    const t = await w.ok(trader, swap(legsBuy, 2n * SOL, q.amountOut));
    expect(await w.chain.getTokenBalance(trader.publicKey, coin.mint)).toBe(q.amountOut);
    expect(await w.chain.getTokenBalance(trader.publicKey, mira.mint)).toBe(0n); // the full intermediate amount fed leg 2
    const swaps = of(t.events, 'Swap');
    expect(swaps.map((s) => [s.legIndex, s.amountIn, s.amountOut, s.fee, s.feeMint])).toEqual([
      [0, 2n * SOL, q.legs[0]!.amountOut, q.legs[0]!.fee, NATIVE_MINT],
      [1, q.legs[0]!.amountOut, q.amountOut, q.legs[1]!.fee, mira.mint],
    ]);
    expect(t.balanceDeltas.find((d) => d.owner === trader.publicKey && d.mint === mira.mint)).toBeUndefined();

    const legsSell = [{ pool: coin.pool, side: 'sell' as const }, { pool: mira.pool, side: 'sell' as const }];
    const qs = quoteRoute([{ pool: reserves((await w.chain.getPool(coin.pool))!), side: 'sell' }, { pool: reserves((await w.chain.getPool(mira.pool))!), side: 'sell' }], q.amountOut);
    const solBefore = await w.chain.getBalance(trader.publicKey);
    await w.ok(trader, swap(legsSell, q.amountOut, qs.amountOut));
    expect(await w.chain.getBalance(trader.publicKey)).toBe(solBefore + qs.amountOut - NETWORK_FEE_LAMPORTS);
    expect(await w.chain.getTokenAccounts(trader.publicKey)).toEqual([]);
    expect(w.chain.audit()).toEqual([]);
  });

  it('a route failing slippage on the final leg changes nothing but the network fee', async () => {
    const { w, mira, trader, coin } = await base();
    const q = quoteRoute([{ pool: reserves((await w.chain.getPool(mira.pool))!), side: 'buy' }, { pool: reserves((await w.chain.getPool(coin.pool))!), side: 'buy' }], 2n * SOL);
    const accounts = accountsOf(w.chain);
    const balances = balanceMap(w.chain);

    const t = await w.send(trader, swap([{ pool: mira.pool, side: 'buy' }, { pool: coin.pool, side: 'buy' }], 2n * SOL, q.amountOut + 1n));
    expect(t).toMatchObject({ status: 'failed', error: { code: 'SLIPPAGE_EXCEEDED', instructionIndex: 0 }, events: [] });
    const feeOnly = [`${FEE_SINK_ADDRESS}|${NATIVE_MINT}=${NETWORK_FEE_LAMPORTS}`, `${trader.publicKey}|${NATIVE_MINT}=-${NETWORK_FEE_LAMPORTS}`].sort();
    expect(deltaStrings(t)).toEqual(feeOnly);
    expect(balanceDiff(balances, balanceMap(w.chain))).toEqual(feeOnly);
    const after = accountsOf(w.chain);
    delete accounts.balances;
    delete after.balances;
    expect(after).toEqual(accounts);
    expect(await w.chain.getClaimable(w.operator.publicKey)).toEqual([]);
    expect(w.chain.audit()).toEqual([]);
  });

  it('rejects invalid pools, mints and routes', async () => {
    const { w, mira, trader, coin, creator } = await base();
    const kofi = await setupHuman(w, 'kofi-mensah', 'humankofi01');
    const kofiCoin = await setupCoin(w, kofi, creator, 'coinsalt0k1');
    await w.ok(trader, swap([{ pool: mira.pool, side: 'buy' }], SOL));
    const held = await w.chain.getTokenBalance(trader.publicKey, mira.mint);

    expect(await w.code(trader, swap([{ pool: mira.mint, side: 'buy' }], SOL))).toBe('POOL_NOT_FOUND'); // a mint is not a pool
    expect(await w.code(trader, swap([{ pool: mira.pool, side: 'buy' }, { pool: keypairFromSeed('x').publicKey, side: 'buy' }], SOL))).toBe('POOL_NOT_FOUND');
    expect(await w.code(trader, swap([{ pool: mira.pool, side: 'buy' }, { pool: mira.pool, side: 'sell' }], SOL))).toBe('INVALID_ROUTE');
    expect(await w.code(trader, swap([{ pool: mira.pool, side: 'buy' }, { pool: kofiCoin.pool, side: 'buy' }], SOL))).toBe('INVALID_ROUTE'); // coin of another human
    expect(await w.code(trader, swap([{ pool: coin.pool, side: 'buy' }, { pool: mira.pool, side: 'buy' }], SOL))).toBe('INVALID_ROUTE'); // legs out of order
    expect(await w.code(trader, swap([{ pool: mira.pool, side: 'buy' }, { pool: coin.pool, side: 'sell' }], SOL))).toBe('INVALID_ROUTE');
    expect(await w.code(trader, swap([{ pool: mira.pool, side: 'buy' }], 0n))).toBe('ZERO_AMOUNT');
    expect(await w.code(trader, swap([{ pool: mira.pool, side: 'sell' }], 1n))).toBe('ZERO_AMOUNT'); // output rounds to zero
    expect(await w.code(trader, swap([{ pool: mira.pool, side: 'buy' }], 1_000n * SOL))).toBe('INSUFFICIENT_FUNDS');
    expect(await w.code(trader, swap([{ pool: mira.pool, side: 'sell' }], held + 1n))).toBe('INSUFFICIENT_FUNDS');
    expect(await w.code(trader, swap([{ pool: coin.pool, side: 'sell' }], 1n))).toBe('INSUFFICIENT_FUNDS'); // holds no coin
    expect(await w.code(trader, { ix: 'token.transfer', args: { mint: NATIVE_MINT, to: creator.publicKey, amount: '1' } })).toBe('INVALID_MINT');
    expect(await w.code(trader, { ix: 'token.transfer', args: { mint: mira.mint, to: creator.publicKey, amount: (held + 1n).toString() } })).toBe('INSUFFICIENT_FUNDS');
    await w.ok(trader, { ix: 'token.transfer', args: { mint: mira.mint, to: creator.publicKey, amount: '5' } });
    expect(await w.chain.getTokenBalance(creator.publicKey, mira.mint)).toBe(5n);
    expect(w.chain.audit()).toEqual([]);
  });
});

describe('pause', () => {
  it('only the operator pauses; global and per-pool pauses block swaps but not claims', async () => {
    const { w, mira, trader, coin } = await base();
    const pause = (target: string, paused: boolean): Instruction => ({ ix: 'admin.set_paused', args: { target, paused } });
    const buyHuman = swap([{ pool: mira.pool, side: 'buy' }], SOL);
    const route = swap([{ pool: mira.pool, side: 'buy' }, { pool: coin.pool, side: 'buy' }], SOL);
    await w.ok(trader, buyHuman);

    expect(await w.code(trader, pause('global', true))).toBe('UNAUTHORIZED');
    expect(await w.code(w.operator, pause(mira.mint, true))).toBe('POOL_NOT_FOUND');
    expect(await w.chain.isPaused('global')).toBe(false);

    const t = await w.ok(w.operator, pause('global', true));
    expect(t.events).toEqual([{ type: 'PauseChanged', target: 'global', paused: true }]);
    expect(await w.chain.isPaused('global')).toBe(true);
    expect(await w.code(trader, buyHuman)).toBe('PAUSED');
    expect(await w.code(trader, route)).toBe('PAUSED');
    expect((await w.chain.simulate(await w.build(trader, [buyHuman]))).error?.code).toBe('PAUSED');
    // claims, transfers and registry actions keep working while paused
    await w.ok(w.operator, { ix: 'rewards.claim', args: { mint: NATIVE_MINT } });
    await w.ok(mira.authority, { ix: 'rewards.claim_human', args: { humanKey: mira.humanKey, mint: NATIVE_MINT } });
    await w.ok(trader, { ix: 'token.transfer', args: { mint: mira.mint, to: w.operator.publicKey, amount: '1' } });

    await w.ok(w.operator, pause('global', false), pause(coin.pool, true));
    expect(await w.chain.isPaused(coin.pool)).toBe(true);
    expect((await w.chain.getPool(coin.pool))?.status).toBe('PAUSED');
    expect((await w.chain.getPool(mira.pool))?.status).toBe('BONDING');
    await w.ok(trader, buyHuman);
    expect(await w.code(trader, route)).toBe('PAUSED');
    await w.ok(w.operator, pause(coin.pool, false));
    expect((await w.chain.getPool(coin.pool))?.status).toBe('BONDING');
    await w.ok(trader, route);
    expect(w.chain.audit()).toEqual([]);
  });
});

describe('graduation', () => {
  it('switches the human market to the graduated fee schedule', async () => {
    const { w, mira, trader } = await base();
    await w.ok(trader, airdrop(100));
    const below = await w.ok(trader, swap([{ pool: mira.pool, side: 'buy' }], 50n * SOL));
    expect(of(below.events, 'Graduated')).toEqual([]);

    const t = await w.ok(trader, swap([{ pool: mira.pool, side: 'buy' }], 40n * SOL));
    const [s] = of(t.events, 'Swap');
    expect(s!.fee).toBe((40n * SOL * 100n) / 10_000n); // the graduating trade still pays the bonding fee
    const pool = (await w.chain.getPool(mira.pool))!;
    expect(of(t.events, 'Graduated')).toEqual([{ type: 'Graduated', pool: mira.pool, realQuoteReserve: pool.quoteReserve - pool.virtualQuoteReserve, newFeeBps: GRADUATED_FEE_BPS }]);
    expect(pool).toMatchObject({ status: 'GRADUATED', feeBps: GRADUATED_FEE_BPS, bondingFeeBps: 100, graduatedSlot: t.slot });
    expect(pool.quoteReserve - pool.virtualQuoteReserve >= HUMAN_CURVE.graduationThreshold).toBe(true);

    // it keeps trading on the same curve, at the new fee, and does not "un-graduate" or re-graduate
    const q = quoteRoute([{ pool: reserves(pool), side: 'sell' }], 100_000_000n * TOKEN_UNIT);
    const after = await w.ok(trader, swap([{ pool: mira.pool, side: 'sell' }], 100_000_000n * TOKEN_UNIT, q.amountOut));
    expect(of(after.events, 'Swap')[0]!.fee).toBe(q.legs[0]!.fee);
    expect(of(after.events, 'Graduated')).toEqual([]);
    expect(await w.chain.getPool(mira.pool)).toMatchObject({ status: 'GRADUATED', feeBps: GRADUATED_FEE_BPS, graduatedSlot: t.slot });
    const again = await w.ok(trader, swap([{ pool: mira.pool, side: 'buy' }], SOL));
    expect(of(again.events, 'Swap')[0]!.fee).toBe((SOL * BigInt(GRADUATED_FEE_BPS)) / 10_000n);
    expect(of(again.events, 'Graduated')).toEqual([]);
    expect(w.chain.audit()).toEqual([]);
  });

  it('switches a community coin from the 40/30/30 split to the graduated 50/50 split', async () => {
    const { w, mira, trader, coin, creator } = await base();
    await w.ok(trader, airdrop(20));
    await w.ok(trader, swap([{ pool: mira.pool, side: 'buy' }], 15n * SOL));
    // threshold × 1.025: the net input after the 1% fee still crosses graduation, and the fee splits without dust
    const amount = (BigInt(STANDARD_CURVE.graduationThreshold) * 41n) / 40n;
    const fee = amount / 100n;
    const vault = humanVaultAddress(mira.humanKey);

    const t = await w.ok(trader, swap([{ pool: coin.pool, side: 'buy' }], amount));
    expect(of(t.events, 'FeeAccrued').map((f) => [f.role, f.recipient, f.humanKey, f.mint, f.amount, f.legIndex])).toEqual([
      ['CREATOR', creator.publicKey, null, mira.mint, (fee * 4n) / 10n, 0],
      ['HUMAN', vault, mira.humanKey, mira.mint, (fee * 3n) / 10n, 0],
      ['PROTOCOL', w.operator.publicKey, null, mira.mint, (fee * 3n) / 10n, 0],
    ]);
    expect(of(t.events, 'Graduated')).toHaveLength(1);
    expect(await w.chain.getPool(coin.pool)).toMatchObject({ status: 'GRADUATED', feeBps: GRADUATED_FEE_BPS, bondingFeeBps: 100 });

    const t2 = await w.ok(trader, swap([{ pool: coin.pool, side: 'buy' }], 1_000_000n * TOKEN_UNIT));
    const fee2 = (1_000_000n * TOKEN_UNIT * BigInt(GRADUATED_FEE_BPS)) / 10_000n;
    expect(of(t2.events, 'Swap')[0]!.fee).toBe(fee2);
    expect(of(t2.events, 'FeeAccrued').map((f) => [f.role, f.recipient, f.amount])).toEqual([
      ['HUMAN', vault, fee2 / 2n],
      ['PROTOCOL', w.operator.publicKey, fee2 / 2n],
    ]);
    // the creator accrued nothing after graduation
    expect(await w.chain.getClaimable(creator.publicKey)).toEqual([{ mint: mira.mint, accrued: (fee * 4n) / 10n, claimed: 0n, claimable: (fee * 4n) / 10n }]);
    expect(w.chain.audit()).toEqual([]);
  });
});
