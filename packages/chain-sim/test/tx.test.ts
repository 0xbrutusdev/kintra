import { describe, expect, it } from 'vitest';
import { BLOCKHASH_TTL_SLOTS, ChainSendError, NATIVE_MINT, NETWORK_FEE_LAMPORTS, SLOT_MS, keypairFromSeed, signTx, type ConfirmedTransaction } from '@kintra/shared';
import { FEE_SINK_ADDRESS } from '../src';
import { SOL, T0, accountsOf, airdrop, balanceDiff, balanceMap, deltaStrings, funded, world } from './harness';

const rejects = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(
    () => null,
    (err) => err,
  );
  expect(e).toBeInstanceOf(ChainSendError);
  expect((e as ChainSendError).code).toBe(code);
};

describe('clock, slots and blockhashes', () => {
  it('derives the slot from the clock and never lets it go backwards', async () => {
    const w = world();
    expect(await w.chain.getSlot()).toBe(0);
    w.tick(10);
    expect(await w.chain.getSlot()).toBe(10);
    w.clock.t += SLOT_MS - 1;
    expect(await w.chain.getSlot()).toBe(10);
    w.chain.setNow(() => T0 - 1_000_000);
    expect(await w.chain.getSlot()).toBe(10);
    w.chain.setNow(() => T0 + 25 * SLOT_MS);
    expect(await w.chain.getSlot()).toBe(25);
  });

  it('issues slot-derived blockhashes valid for BLOCKHASH_TTL_SLOTS', async () => {
    const w = world();
    w.tick(7);
    const { blockhash, lastValidSlot } = await w.chain.getLatestBlockhash();
    expect(blockhash.startsWith('bh7-')).toBe(true);
    expect(lastValidSlot).toBe(7 + BLOCKHASH_TTL_SLOTS);
    const kp = keypairFromSeed('a');

    const atEdge = signTx(await w.build(kp, [airdrop(1)]), kp);
    w.tick(BLOCKHASH_TTL_SLOTS);
    await expect(w.chain.send(atEdge)).resolves.toMatchObject({ slot: lastValidSlot });

    const stale = await w.build(kp, [airdrop(2)]);
    w.tick(BLOCKHASH_TTL_SLOTS + 1);
    await rejects(w.chain.send(signTx(stale, kp)), 'BLOCKHASH_EXPIRED');
    expect(await w.chain.simulate(stale)).toMatchObject({ ok: false, error: { code: 'BLOCKHASH_EXPIRED', instructionIndex: null }, events: [], balanceDeltas: [] });
    expect(w.chain.headSeq).toBe(1);
  });

  it('rejects forged and future blockhashes', async () => {
    const w = world();
    const kp = keypairFromSeed('a');
    const tx = await w.build(kp, [airdrop(1)]);
    for (const recentBlockhash of ['bh0-111111111111', 'not-a-blockhash', tx.recentBlockhash.replace('bh0-', 'bh5-')]) {
      await rejects(w.chain.send(signTx({ ...tx, recentBlockhash }, kp)), 'BLOCKHASH_EXPIRED');
    }
    expect(w.chain.headSeq).toBe(0);
  });
});

describe('send: transactions that never land', () => {
  it('rejects the wrong cluster', async () => {
    const w = world();
    const kp = keypairFromSeed('a');
    const tx = { ...(await w.build(kp, [airdrop(1)])), cluster: 'devnet' as const };
    await rejects(w.chain.send(signTx(tx, kp)), 'WRONG_CLUSTER');
    expect((await w.chain.simulate(tx)).error?.code).toBe('WRONG_CLUSTER');
    expect(w.chain.headSeq).toBe(0);
  });

  it('rejects tampered transactions and foreign signatures', async () => {
    const w = world();
    const kp = keypairFromSeed('a');
    const mallory = keypairFromSeed('mallory');
    const signed = signTx(await w.build(kp, [airdrop(1)]), kp);

    await rejects(w.chain.send({ ...signed, tx: { ...signed.tx, instructions: [airdrop(99)] } }), 'INVALID_SIGNATURE');
    await rejects(w.chain.send({ ...signed, tx: { ...signed.tx, feePayer: mallory.publicKey } }), 'INVALID_SIGNATURE');
    const foreign = signTx({ ...signed.tx, feePayer: mallory.publicKey }, mallory).signature;
    await rejects(w.chain.send({ tx: signed.tx, signature: foreign }), 'INVALID_SIGNATURE');
    const flipped = signed.signature.slice(0, -1) + (signed.signature.endsWith('2') ? '3' : '2');
    await rejects(w.chain.send({ tx: signed.tx, signature: flipped }), 'INVALID_SIGNATURE');
    expect(w.chain.headSeq).toBe(0);
    expect(await w.chain.getBalance(kp.publicKey)).toBe(0n);
  });

  it('rejects a duplicate signature (replay)', async () => {
    const w = world();
    const kp = keypairFromSeed('a');
    const signed = signTx(await w.build(kp, [airdrop(1)]), kp);
    await w.chain.send(signed);
    await rejects(w.chain.send(signed), 'DUPLICATE_TRANSACTION');
    expect(w.chain.headSeq).toBe(1);
    expect(await w.chain.getBalance(kp.publicKey)).toBe(SOL - NETWORK_FEE_LAMPORTS);
  });

  it('rejects malformed input without recording it', async () => {
    const w = world();
    await rejects(w.chain.send({ tx: { nope: true }, signature: 'x' } as never), 'PROGRAM_ERROR');
    expect((await w.chain.simulate({ nope: true } as never)).ok).toBe(false);
    expect(w.chain.headSeq).toBe(0);
  });

  it('rejects a fee payer that cannot pay the network fee', async () => {
    const w = world();
    const broke = keypairFromSeed('broke');
    const other = keypairFromSeed('other');
    const before = w.chain.snapshot();
    const tx = await w.build(broke, [{ ix: 'system.transfer', args: { to: other.publicKey, lamports: '1' } }]);
    await rejects(w.chain.send(signTx(tx, broke)), 'INSUFFICIENT_FUNDS');
    expect(await w.chain.simulate(tx)).toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_FUNDS', instructionIndex: null } });
    expect(w.chain.snapshot()).toBe(before);
  });
});

describe('network fee and the faucet', () => {
  it('lets an empty wallet bootstrap with an airdrop that pays its own fee', async () => {
    const w = world();
    const kp = keypairFromSeed('new');
    const t = await w.ok(kp, airdrop(3));
    expect(t.feeLamports).toBe(NETWORK_FEE_LAMPORTS);
    expect(await w.chain.getBalance(kp.publicKey)).toBe(3n * SOL - NETWORK_FEE_LAMPORTS);
    expect(await w.chain.getBalance(FEE_SINK_ADDRESS)).toBe(NETWORK_FEE_LAMPORTS);
    expect(deltaStrings(t)).toEqual([`${FEE_SINK_ADDRESS}|${NATIVE_MINT}=${NETWORK_FEE_LAMPORTS}`, `${kp.publicKey}|${NATIVE_MINT}=${3n * SOL - NETWORK_FEE_LAMPORTS}`].sort());
    expect(w.chain.audit()).toEqual([]);
  });

  it('does not land an airdrop-first transaction from an empty wallet when a later instruction fails', async () => {
    const w = world();
    const kp = keypairFromSeed('new');
    const before = w.chain.snapshot();
    const tx = await w.build(kp, [airdrop(3), { ix: 'rewards.claim', args: { mint: NATIVE_MINT } }]);
    await rejects(w.chain.send(signTx(tx, kp)), 'INSUFFICIENT_FUNDS');
    expect((await w.chain.simulate(tx)).error?.code).toBe('INSUFFICIENT_FUNDS');
    expect(w.chain.snapshot()).toBe(before);
    // ... and neither does an over-limit airdrop
    await rejects(w.chain.send(signTx(await w.build(kp, [airdrop(101)]), kp)), 'INSUFFICIENT_FUNDS');
    expect(w.chain.snapshot()).toBe(before);
  });

  it('enforces the faucet limit and the localnet-only rule', async () => {
    const w = world();
    const kp = await funded(w, 'a', 1);
    const t = await w.send(kp, airdrop(101));
    expect(t).toMatchObject({ status: 'failed', error: { code: 'FAUCET_LIMIT', instructionIndex: 0 } });
    expect(await w.code(kp, { ix: 'faucet.airdrop', args: { lamports: '0' } })).toBe('ZERO_AMOUNT');
    expect(await w.chain.getBalance(kp.publicKey)).toBe(SOL - 3n * NETWORK_FEE_LAMPORTS);

    const dev = world('devnet');
    expect(await dev.code(keypairFromSeed('a'), airdrop(1))).toBe('INSUFFICIENT_FUNDS');
    expect(dev.chain.headSeq).toBe(0);
  });
});

describe('landed transactions', () => {
  it('records failed transactions, keeps only the fee, and reports them by signature', async () => {
    const w = world();
    const a = await funded(w, 'a', 5);
    const b = keypairFromSeed('b');
    const accounts = accountsOf(w.chain);
    const balances = balanceMap(w.chain);

    // multi-instruction transaction whose LAST instruction fails
    const t = await w.send(
      a,
      { ix: 'system.transfer', args: { to: b.publicKey, lamports: SOL.toString() } },
      { ix: 'system.transfer', args: { to: b.publicKey, lamports: SOL.toString() } },
      { ix: 'token.transfer', args: { mint: b.publicKey, to: b.publicKey, amount: '1' } },
    );
    expect(t).toMatchObject({ seq: 2, status: 'failed', error: { code: 'INVALID_MINT', instructionIndex: 2 }, events: [], feeLamports: NETWORK_FEE_LAMPORTS });
    const feeOnly = [`${FEE_SINK_ADDRESS}|${NATIVE_MINT}=${NETWORK_FEE_LAMPORTS}`, `${a.publicKey}|${NATIVE_MINT}=-${NETWORK_FEE_LAMPORTS}`].sort();
    expect(deltaStrings(t)).toEqual(feeOnly);
    expect(balanceDiff(balances, balanceMap(w.chain))).toEqual(feeOnly);
    expect(await w.chain.getBalance(b.publicKey)).toBe(0n);
    const after = accountsOf(w.chain);
    delete accounts.balances;
    delete after.balances;
    expect(after).toEqual(accounts);

    expect(await w.chain.getSignatureStatus(t.signature)).toEqual({ state: 'failed', slot: t.slot, error: t.error });
    expect(await w.chain.getSignatureStatus('nope')).toEqual({ state: 'not_found' });
    expect(await w.chain.getTransaction('nope')).toBeNull();
    expect(t.logs.join('\n')).toContain('INVALID_MINT');
    expect(w.chain.audit()).toEqual([]);
  });

  it('transfers lamports with checked balances', async () => {
    const w = world();
    const a = await funded(w, 'a', 2);
    const b = keypairFromSeed('b');
    const t = await w.ok(a, { ix: 'system.transfer', args: { to: b.publicKey, lamports: SOL.toString() } });
    expect(t.events).toEqual([{ type: 'Transfer', from: a.publicKey, to: b.publicKey, mint: NATIVE_MINT, amount: SOL }]);
    expect(t.blockTime).toBe(w.clock.t);
    expect(await w.chain.getBalance(b.publicKey)).toBe(SOL);
    expect(await w.code(a, { ix: 'system.transfer', args: { to: b.publicKey, lamports: SOL.toString() } })).toBe('INSUFFICIENT_FUNDS');
    expect(await w.code(a, { ix: 'system.transfer', args: { to: b.publicKey, lamports: '0' } })).toBe('ZERO_AMOUNT');
    expect(await w.chain.getSignatureStatus(t.signature)).toEqual({ state: 'confirmed', slot: t.slot });
    expect(w.chain.audit()).toEqual([]);
  });

  it('simulate reports exactly what send then does, and never mutates', async () => {
    const w = world();
    const a = await funded(w, 'a', 2);
    const b = keypairFromSeed('b');
    w.tick();
    const good = await w.build(a, [{ ix: 'system.transfer', args: { to: b.publicKey, lamports: '12345' } }]);
    const bad = await w.build(a, [{ ix: 'system.transfer', args: { to: b.publicKey, lamports: (5n * SOL).toString() } }]);

    const before = w.chain.snapshot();
    const simGood = await w.chain.simulate(good);
    const simBad = await w.chain.simulate(bad);
    expect(w.chain.snapshot()).toBe(before);
    expect(w.chain.headSeq).toBe(1);

    expect(simBad).toMatchObject({ ok: false, error: { code: 'INSUFFICIENT_FUNDS', instructionIndex: 0 }, events: [] });
    expect(simBad.balanceDeltas).toHaveLength(2);
    expect(simGood.ok).toBe(true);
    const sent = (await w.chain.getTransaction((await w.chain.send(signTx(good, a))).signature))!;
    expect(sent.events).toEqual(simGood.events);
    expect(sent.balanceDeltas).toEqual(simGood.balanceDeltas);
    expect(sent.slot).toBe(simGood.slot);
  });

  it('numbers the ledger, replays it by cursor and notifies subscribers', async () => {
    const w = world();
    const seen: ConfirmedTransaction[] = [];
    const off = w.chain.onTransaction((t) => seen.push(t));
    w.chain.onTransaction(() => {
      throw new Error('a broken subscriber must not break the chain');
    });
    const a = await funded(w, 'a', 2);
    await w.send(a, airdrop(101)); // fails on-chain, still lands
    await w.ok(a, airdrop(1));
    expect(seen.map((t) => [t.seq, t.status])).toEqual([[1, 'confirmed'], [2, 'failed'], [3, 'confirmed']]);
    off();
    await w.ok(a, airdrop(1));
    expect(seen).toHaveLength(3);
    expect(w.chain.headSeq).toBe(4);

    expect((await w.chain.getTransactionsAfter(0, 100)).map((t) => t.seq)).toEqual([1, 2, 3, 4]);
    expect((await w.chain.getTransactionsAfter(1, 2)).map((t) => t.seq)).toEqual([2, 3]);
    expect(await w.chain.getTransactionsAfter(4, 10)).toEqual([]);

    // returned records are copies: mutating them cannot corrupt the ledger
    const copy = (await w.chain.getTransaction(seen[0]!.signature))!;
    copy.events.length = 0;
    copy.status = 'failed';
    expect((await w.chain.getTransaction(seen[0]!.signature))!.events).toHaveLength(1);
    const slots = (await w.chain.getTransactionsAfter(0, 100)).map((t) => t.slot);
    expect([...slots].sort((x, y) => x - y)).toEqual(slots);
  });
});
