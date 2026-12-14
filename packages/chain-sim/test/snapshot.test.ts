import { describe, expect, it } from 'vitest';
import { NATIVE_MINT, keypairFromSeed, signTx, type Instruction, type Keypair, type SignedTransaction } from '@kintra/shared';
import { createSimChain, restoreSimChain } from '../src';
import { SOL, airdrop, coinPoolIx, funded, setupCoin, setupHuman, swap, world } from './harness';

async function busyWorld() {
  const w = world();
  const mira = await setupHuman(w, 'mira-okafor', 'humanmira01');
  const creator = await funded(w, 'creator');
  const trader = await funded(w, 'trader');
  const coin = await setupCoin(w, mira, creator, 'coinsalt001');
  await w.ok(mira.authority, { ix: 'registry.authorize', args: { humanKey: mira.humanKey, authorizationId: 'auth-assoc1', grantee: creator.publicKey, scope: 'TOKEN_ASSOCIATION', mint: null, expiresAt: Math.floor(w.clock.t / 1000) + 3600 } });
  await w.ok(creator, coinPoolIx(mira.humanKey, 'coinsalt002', { relationship: 'AUTHORIZED', authorizationId: 'auth-assoc1' }));
  await w.ok(trader, swap([{ pool: mira.pool, side: 'buy' }, { pool: coin.pool, side: 'buy' }], 2n * SOL));
  await w.send(trader, swap([{ pool: mira.pool, side: 'buy' }], SOL, 10n ** 30n)); // fails: slippage
  await w.ok(w.operator, { ix: 'rewards.claim', args: { mint: NATIVE_MINT } }, { ix: 'admin.set_paused', args: { target: coin.pool, paused: true } });
  return { w, mira, creator, trader, coin };
}

describe('snapshot / restore', () => {
  it('round-trips byte-identically, bigints included', async () => {
    const { w, mira } = await busyWorld();
    const snap = w.chain.snapshot();
    expect(w.chain.snapshot()).toBe(snap);
    expect(snap).toContain('{"$n":"');
    expect(() => JSON.parse(snap)).not.toThrow();

    const restored = restoreSimChain(snap, { operator: w.operator, now: w.now });
    expect(restored.snapshot()).toBe(snap);
    expect(restored.headSeq).toBe(w.chain.headSeq);
    expect(restored.cluster).toBe(w.chain.cluster);
    expect(restored.operator).toBe(w.chain.operator);
    expect(restored.audit()).toEqual([]);
    expect(await restored.getPool(mira.pool)).toEqual(await w.chain.getPool(mira.pool));
    expect(await restored.getTransactionsAfter(0, 1000)).toEqual(await w.chain.getTransactionsAfter(0, 1000));
    expect(typeof (await restored.getPool(mira.pool))!.baseReserve).toBe('bigint');
    expect(await restored.getSlot()).toBe(await w.chain.getSlot());
  });

  it('a restored chain behaves exactly like the original', async () => {
    const { w, mira, trader, creator, coin } = await busyWorld();
    const restored = restoreSimChain(w.chain.snapshot(), { operator: w.operator, now: w.now });

    // replayed signatures are still known after a restore
    const old = (await w.chain.getTransactionsAfter(0, 1))[0]!;
    await expect(restored.send({ tx: old.tx, signature: old.signature })).rejects.toMatchObject({ code: 'DUPLICATE_TRANSACTION' });

    const script: [Keypair, Instruction[]][] = [
      [trader, [swap([{ pool: mira.pool, side: 'buy' }], SOL)]],
      [trader, [swap([{ pool: mira.pool, side: 'buy' }, { pool: coin.pool, side: 'buy' }], SOL)]], // PAUSED on both
      [w.operator, [{ ix: 'admin.set_paused', args: { target: coin.pool, paused: false } }]],
      [trader, [swap([{ pool: coin.pool, side: 'sell' }, { pool: mira.pool, side: 'sell' }], 1_000_000_000n)]],
      [creator, [{ ix: 'rewards.claim', args: { mint: mira.mint } }]],
      [mira.authority, [{ ix: 'registry.revoke_authorization', args: { humanKey: mira.humanKey, authorizationId: 'auth-assoc1' } }]],
      [mira.authority, [{ ix: 'rewards.claim_human', args: { humanKey: mira.humanKey, mint: NATIVE_MINT } }]],
    ];
    for (const [kp, ixs] of script) {
      w.tick();
      const signed: SignedTransaction = signTx(await w.build(kp, ixs), kp);
      const a = await w.chain.send(signed);
      const b = await restored.send(signed);
      expect(b).toEqual(a);
      expect(await restored.getTransaction(b.signature)).toEqual(await w.chain.getTransaction(a.signature));
    }
    expect(restored.snapshot()).toBe(w.chain.snapshot());
    expect(restored.audit()).toEqual([]);
  });

  it('is deterministic: the same history produces the same snapshot', async () => {
    const a = await busyWorld();
    const b = await busyWorld();
    expect(a.w.chain.snapshot()).toBe(b.w.chain.snapshot());
  });

  it('keeps slots monotonic across a restore with an earlier clock', async () => {
    const { w } = await busyWorld();
    const slot = await w.chain.getSlot();
    const restored = restoreSimChain(w.chain.snapshot(), { operator: w.operator, now: () => 0 });
    expect(await restored.getSlot()).toBe(slot);
    const kp = keypairFromSeed('late');
    const { blockhash } = await restored.getLatestBlockhash();
    const { signature } = await restored.send(signTx({ version: 1, cluster: restored.cluster, feePayer: kp.publicKey, recentBlockhash: blockhash, instructions: [airdrop(1)] }, kp));
    const t = (await restored.getTransaction(signature))!;
    expect(t.slot).toBe(slot);
    expect(t.blockTime).toBe(w.clock.t); // block time never goes backwards either
  });

  it('seeds history from the past by swapping the clock forward', async () => {
    const start = Date.UTC(2026, 0, 1);
    const clock = { t: start };
    const operator = keypairFromSeed('operator');
    const chain = createSimChain({ operator, now: () => clock.t, genesisTime: start });
    for (let day = 0; day < 5; day++) {
      clock.t = start + day * 86_400_000;
      const { blockhash } = await chain.getLatestBlockhash();
      await chain.send(signTx({ version: 1, cluster: chain.cluster, feePayer: operator.publicKey, recentBlockhash: blockhash, instructions: [airdrop(1)] }, operator));
    }
    const live = start + 30 * 86_400_000;
    chain.setNow(() => live);
    const txs = await chain.getTransactionsAfter(0, 10);
    expect(txs.map((t) => t.blockTime)).toEqual([0, 1, 2, 3, 4].map((d) => start + d * 86_400_000));
    expect(txs.map((t) => t.slot)).toEqual([0, 1, 2, 3, 4].map((d) => (d * 86_400_000) / 400));
    expect(await chain.getSlot()).toBe((30 * 86_400_000) / 400);
    expect(chain.audit()).toEqual([]);
  });

  it('refuses snapshots that do not match the options, and garbage', async () => {
    const { w } = await busyWorld();
    const snap = w.chain.snapshot();
    expect(() => restoreSimChain(snap, { operator: keypairFromSeed('someone-else') })).toThrow(/operator/);
    expect(() => restoreSimChain(snap, { operator: w.operator, cluster: 'devnet' })).toThrow(/cluster/);
    expect(() => restoreSimChain('{}', { operator: w.operator })).toThrow(/snapshot/);
    expect(() => restoreSimChain('not json', { operator: w.operator })).toThrow();
  });
});
