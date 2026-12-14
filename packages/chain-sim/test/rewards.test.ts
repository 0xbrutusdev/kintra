import { describe, expect, it } from 'vitest';
import { NATIVE_MINT, NETWORK_FEE_LAMPORTS, TOKEN_UNIT, type ChainEvent, type Instruction } from '@kintra/shared';
import { REWARD_VAULT_ADDRESS } from '../src';
import { SOL, funded, setupCoin, setupHuman, swap, world } from './harness';

const claim = (mint: string): Instruction => ({ ix: 'rewards.claim', args: { mint } });
const claimHuman = (humanKey: string, mint: string): Instruction => ({ ix: 'rewards.claim_human', args: { humanKey, mint } });

async function traded() {
  const w = world();
  const mira = await setupHuman(w, 'mira-okafor', 'humanmira01');
  const creator = await funded(w, 'creator');
  const trader = await funded(w, 'trader');
  const coin = await setupCoin(w, mira, creator, 'coinsalt001');
  const events: ChainEvent[] = [];
  w.chain.onTransaction((t) => events.push(...t.events));
  await w.ok(trader, swap([{ pool: mira.pool, side: 'buy' }, { pool: coin.pool, side: 'buy' }], SOL / 2n + 333n));
  await w.ok(trader, swap([{ pool: coin.pool, side: 'sell' }], 1_234_567n * TOKEN_UNIT + 7n));
  await w.ok(trader, swap([{ pool: mira.pool, side: 'buy' }], 777_777_777n));
  return { w, mira, creator, trader, coin, events };
}

describe('reward router', () => {
  it('splits every fee exactly, with dust going to PROTOCOL', async () => {
    const { w, events } = await traded();
    const swaps = events.filter((e) => e.type === 'Swap');
    const accruals = events.filter((e) => e.type === 'FeeAccrued');
    expect(swaps).toHaveLength(4);
    let sawDust = false;
    let cursor = 0;
    for (const s of swaps) {
      // FeeAccrued events directly follow their Swap
      const at = events.indexOf(s, cursor);
      cursor = at + 1;
      const mine: Extract<ChainEvent, { type: 'FeeAccrued' }>[] = [];
      for (let i = at + 1; events[i]?.type === 'FeeAccrued'; i++) mine.push(events[i] as never);
      expect(mine.reduce((sum, f) => sum + f.amount, 0n)).toBe(s.fee);
      expect(mine.every((f) => f.pool === s.pool && f.mint === s.feeMint && f.legIndex === s.legIndex)).toBe(true);
      const bps = s.kind === 'HUMAN' ? { HUMAN: 5000n, PROTOCOL: 5000n } : { CREATOR: 4000n, HUMAN: 3000n, PROTOCOL: 3000n };
      for (const f of mine) {
        const floor = (s.fee * (bps as Record<string, bigint>)[f.role]!) / 10_000n;
        if (f.role === 'PROTOCOL') {
          expect(f.amount >= floor).toBe(true);
          if (f.amount > floor) sawDust = true;
        } else expect(f.amount).toBe(floor);
      }
    }
    expect(sawDust).toBe(true);
    for (const mint of new Set(accruals.map((f) => f.mint))) {
      const total = accruals.filter((f) => f.mint === mint).reduce((sum, f) => sum + f.amount, 0n);
      expect(await w.chain.getTokenBalance(REWARD_VAULT_ADDRESS, mint)).toBe(total);
    }
    expect(w.chain.audit()).toEqual([]);
  });

  it('pays a claim once: duplicate claims and claims above accrued are rejected', async () => {
    const { w, mira, creator, trader } = await traded();
    const [entry] = await w.chain.getClaimable(creator.publicKey);
    expect(entry!.mint).toBe(mira.mint);
    expect(entry!.claimable > 0n).toBe(true);
    const vaultBefore = await w.chain.getTokenBalance(REWARD_VAULT_ADDRESS, mira.mint);

    // two claims in ONE transaction: the second finds nothing, so the whole tx fails and pays nothing
    const twice = await w.send(creator, claim(mira.mint), claim(mira.mint));
    expect(twice).toMatchObject({ status: 'failed', error: { code: 'NOTHING_TO_CLAIM', instructionIndex: 1 } });
    expect(await w.chain.getTokenBalance(creator.publicKey, mira.mint)).toBe(0n);

    const t = await w.ok(creator, claim(mira.mint));
    expect(t.events).toEqual([{ type: 'RewardClaimed', claimant: creator.publicKey, humanKey: null, mint: mira.mint, amount: entry!.claimable }]);
    expect(await w.chain.getTokenBalance(creator.publicKey, mira.mint)).toBe(entry!.claimable);
    expect(await w.chain.getTokenBalance(REWARD_VAULT_ADDRESS, mira.mint)).toBe(vaultBefore - entry!.claimable);
    expect(await w.chain.getClaimable(creator.publicKey)).toEqual([{ mint: mira.mint, accrued: entry!.accrued, claimed: entry!.accrued, claimable: 0n }]);

    expect(await w.code(creator, claim(mira.mint))).toBe('NOTHING_TO_CLAIM'); // duplicate claim
    expect(await w.code(creator, claim(NATIVE_MINT))).toBe('NOTHING_TO_CLAIM'); // never accrued in this mint
    expect(await w.code(trader, claim(mira.mint))).toBe('NOTHING_TO_CLAIM'); // someone else's rewards
    expect(await w.chain.getTokenBalance(REWARD_VAULT_ADDRESS, mira.mint)).toBe(vaultBefore - entry!.claimable);
    expect(await w.chain.getClaimable(trader.publicKey)).toEqual([]);
    expect(w.chain.audit()).toEqual([]);
  });

  it('only the verified human authority claims the human vault', async () => {
    const { w, mira, creator, trader } = await traded();
    const vault = await w.chain.getHumanVault(mira.humanKey);
    expect(vault.map((v) => v.mint).sort()).toEqual([NATIVE_MINT, mira.mint].sort());
    const sol = vault.find((v) => v.mint === NATIVE_MINT)!;

    for (const signer of [trader, creator, w.operator]) expect(await w.code(signer, claimHuman(mira.humanKey, NATIVE_MINT))).toBe('UNAUTHORIZED');
    expect(await w.code(mira.authority, claimHuman('ghost-human', NATIVE_MINT))).toBe('HUMAN_NOT_FOUND');
    // the vault address is not a wallet: nobody can drain it through the plain claim path
    expect(await w.code(mira.authority, { ix: 'rewards.claim', args: { mint: NATIVE_MINT } })).toBe('NOTHING_TO_CLAIM');

    await w.ok(w.operator, { ix: 'registry.set_claim_state', args: { humanKey: mira.humanKey, identityStatus: 'DISPUTED', authority: mira.authority.publicKey } });
    expect(await w.code(mira.authority, claimHuman(mira.humanKey, NATIVE_MINT))).toBe('UNAUTHORIZED');
    await w.ok(w.operator, { ix: 'registry.set_claim_state', args: { humanKey: mira.humanKey, identityStatus: 'IDENTITY_VERIFIED', authority: mira.authority.publicKey } });

    const before = await w.chain.getBalance(mira.authority.publicKey);
    const t = await w.ok(mira.authority, claimHuman(mira.humanKey, NATIVE_MINT), claimHuman(mira.humanKey, mira.mint));
    expect(t.events[0]).toEqual({ type: 'RewardClaimed', claimant: mira.authority.publicKey, humanKey: mira.humanKey, mint: NATIVE_MINT, amount: sol.claimable });
    expect(await w.chain.getBalance(mira.authority.publicKey)).toBe(before + sol.claimable - NETWORK_FEE_LAMPORTS);
    expect(await w.code(mira.authority, claimHuman(mira.humanKey, NATIVE_MINT))).toBe('NOTHING_TO_CLAIM');
    expect((await w.chain.getHumanVault(mira.humanKey)).every((v) => v.claimable === 0n && v.claimed === v.accrued)).toBe(true);

    // protocol share goes to the operator wallet; after everyone claims the vault is empty
    await w.ok(w.operator, claim(NATIVE_MINT), claim(mira.mint));
    await w.ok(creator, claim(mira.mint));
    expect(await w.chain.getBalance(REWARD_VAULT_ADDRESS)).toBe(0n);
    expect(await w.chain.getTokenBalance(REWARD_VAULT_ADDRESS, mira.mint)).toBe(0n);
    expect(w.chain.audit()).toEqual([]);
  });
});
