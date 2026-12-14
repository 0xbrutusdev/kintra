import { describe, expect, it } from 'vitest';
import {
  quoteBuy, quoteSell, quoteRoute, splitFee, minimumOutput, parseUnits, formatUnits, FEE_SPLITS, HUMAN_CURVE,
  TOKEN_TOTAL_SUPPLY, LAMPORTS_PER_SOL, keypairFromSeed, signTx, verifyTx, txSignBytes, routes, buildPath,
  mintAddress, isValidPubkey, type SimTransaction,
} from '../src';

const pool = { baseReserve: TOKEN_TOTAL_SUPPLY, quoteReserve: HUMAN_CURVE.virtualQuoteReserve, feeBps: 100 };

describe('curve math', () => {
  it('buy then sell never returns more than was paid (no free value)', () => {
    for (const sol of [1n, 1000n, LAMPORTS_PER_SOL / 7n, 3n * LAMPORTS_PER_SOL, 500n * LAMPORTS_PER_SOL]) {
      let b; try { b = quoteBuy(pool, sol); } catch { continue; }
      const after = { ...b.reservesAfter, feeBps: 100 };
      let s; try { s = quoteSell(after, b.amountOut); } catch { continue; }
      expect(s.amountOut).toBeLessThanOrEqual(sol);
      // constant product never decreases
      expect(b.reservesAfter.baseReserve * b.reservesAfter.quoteReserve).toBeGreaterThanOrEqual(pool.baseReserve * pool.quoteReserve);
    }
  });
  it('two-leg route feeds leg-1 output into leg 2 and combines impact', () => {
    const coin = { baseReserve: TOKEN_TOTAL_SUPPLY, quoteReserve: 10_000_000n * 1_000_000n, feeBps: 100 };
    const r = quoteRoute([{ pool, side: 'buy' }, { pool: coin, side: 'buy' }], LAMPORTS_PER_SOL);
    expect(r.legs[1].amountIn).toBe(r.legs[0].amountOut);
    expect(r.amountOut).toBe(r.legs[1].amountOut);
    expect(r.combinedPriceImpactBps).toBeGreaterThanOrEqual(Math.max(r.legs[0].priceImpactBps, r.legs[1].priceImpactBps));
  });
  it('fee split sums exactly and sends dust to PROTOCOL', () => {
    for (const fee of [0n, 1n, 2n, 3n, 7n, 9999n, 10n ** 15n + 1n]) {
      for (const split of Object.values(FEE_SPLITS)) {
        const parts = splitFee(fee, split);
        expect(parts.reduce((s, p) => s + p.amount, 0n)).toBe(fee);
      }
    }
    expect(splitFee(1n, FEE_SPLITS.COMMUNITY_BONDING).find((p) => p.role === 'PROTOCOL')!.amount).toBe(1n);
    expect(() => splitFee(10n, [{ role: 'PROTOCOL', bps: 9999 }])).toThrow();
  });
  it('minimum output and unit parsing are exact', () => {
    expect(minimumOutput(1000n, 100)).toBe(990n);
    expect(parseUnits('1.5', 9)).toBe(1_500_000_000n);
    expect(formatUnits(1_500_000_000n, 9)).toBe('1.5');
    expect(() => parseUnits('0.0000001', 6)).toThrow();
  });
});

describe('transactions', () => {
  const kp = keypairFromSeed('test');
  const tx: SimTransaction = { version: 1, cluster: 'kintra-localnet', feePayer: kp.publicKey, recentBlockhash: 'blockhash1', instructions: [{ ix: 'faucet.airdrop', args: { lamports: '1000' } }] };
  it('signs and verifies; any mutation invalidates the signature', () => {
    const s = signTx(tx, kp);
    expect(verifyTx(s.tx, s.signature)).toBe(true);
    const tampered = { ...tx, instructions: [{ ix: 'faucet.airdrop' as const, args: { lamports: '1001' } }] };
    expect(verifyTx(tampered, s.signature)).toBe(false);
  });
  it('serialization is key-order independent', () => {
    const reordered = { instructions: tx.instructions, recentBlockhash: tx.recentBlockhash, feePayer: tx.feePayer, cluster: tx.cluster, version: 1 } as SimTransaction;
    expect(new TextDecoder().decode(txSignBytes(reordered))).toBe(new TextDecoder().decode(txSignBytes(tx)));
  });
  it('derived addresses are valid pubkeys', () => {
    expect(isValidPubkey(mintAddress(kp.publicKey, 'salt12345'))).toBe(true);
    expect(isValidPubkey(kp.publicKey)).toBe(true);
  });
});

describe('routes', () => {
  it('paths are unique per method and buildPath fills params', () => {
    const seen = new Set<string>();
    for (const r of Object.values(routes)) { const k = `${r.method} ${r.path}`; expect(seen.has(k)).toBe(false); seen.add(k); }
    expect(buildPath('/humans/:slug', { slug: 'a b' })).toBe('/humans/a%20b');
  });
});
