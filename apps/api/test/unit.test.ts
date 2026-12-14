import { describe, expect, it } from 'vitest';
import {
  HUMAN_CURVE, LAMPORTS_PER_SOL, NATIVE_MINT, TOKEN_TOTAL_SUPPLY, TOKEN_UNIT, X18, keypairFromSeed, minimumOutput, mintAddress, poolAddress, quoteRoute, spotPriceX18,
  type PoolAccount,
} from '@kintra/shared';
import { ConfigError, loadConfig } from '../src/config';
import { ApiError } from '../src/errors';
import { accumulateCandles, bucketStart, type CandleAgg } from '../src/indexer/candles';
import { MAX_SOURCE_WEIGHT, NEUTRAL_SCORE, baselineFor, combineSources, compositeScore, momentumScore, normalise } from '../src/attention/model';
import { scoreHumans } from '../src/attention/service';
import { defaultProviders, simulatedValue } from '../src/attention/providers';
import { computeQuote, resolveRoute, type ResolvedLeg } from '../src/services/quotes';
import { canonicalJson } from '../src/util';

const op = keypairFromSeed('operator').publicKey;
const pool = (over: Partial<PoolAccount> & { baseMint: string }): PoolAccount => ({
  address: poolAddress(over.baseMint), kind: 'HUMAN', quoteMint: NATIVE_MINT, humanKey: 'h-one', creator: op, status: 'BONDING', baseReserve: TOKEN_TOTAL_SUPPLY,
  quoteReserve: HUMAN_CURVE.virtualQuoteReserve + 10n * LAMPORTS_PER_SOL, virtualQuoteReserve: HUMAN_CURVE.virtualQuoteReserve, graduationThreshold: HUMAN_CURVE.graduationThreshold,
  feeBps: 100, bondingFeeBps: 100, feeConfigVersion: 1, graduatedSlot: null, createdSlot: 1, updatedSlot: 1, ...over,
});
const H1 = mintAddress(op, 'humanone1'), H2 = mintAddress(op, 'humantwo2'), C1 = mintAddress(op, 'coinone11'), C2 = mintAddress(op, 'cointwo22'), C3 = mintAddress(op, 'cointhree');
const coin = (mint: string, quote: string, over: Partial<PoolAccount> = {}) => pool({
  baseMint: mint, kind: 'COMMUNITY', quoteMint: quote, quoteReserve: 12_000_000n * TOKEN_UNIT, virtualQuoteReserve: 10_000_000n * TOKEN_UNIT, graduationThreshold: 30_000_000n * TOKEN_UNIT, ...over,
});
const pools = new Map<string, PoolAccount>([[H1, pool({ baseMint: H1 })], [H2, pool({ baseMint: H2, humanKey: 'h-two' })], [C1, coin(C1, H1)], [C2, coin(C2, H1)], [C3, coin(C3, H2)]]);
const lookup = (m: string) => pools.get(m) ?? null;
const tokens = { symbol: (m: string) => (m === NATIVE_MINT ? 'SOL' : m.slice(0, 4)), decimals: () => 6 };
const price = (m: string) => (m === NATIVE_MINT ? X18 : spotPriceX18(pools.get(m)!));
const shape = (legs: ResolvedLeg[]) => legs.map((l) => `${l.side}:${l.pool.baseMint}`);

describe('route resolution (max 2 legs)', () => {
  it('SOL <-> human token is one leg', async () => {
    expect(shape(await resolveRoute(NATIVE_MINT, H1, lookup))).toEqual([`buy:${H1}`]);
    expect(shape(await resolveRoute(H1, NATIVE_MINT, lookup))).toEqual([`sell:${H1}`]);
  });
  it('SOL <-> coin is two legs through the human token', async () => {
    expect(shape(await resolveRoute(NATIVE_MINT, C1, lookup))).toEqual([`buy:${H1}`, `buy:${C1}`]);
    expect(shape(await resolveRoute(C1, NATIVE_MINT, lookup))).toEqual([`sell:${C1}`, `sell:${H1}`]);
  });
  it('human token <-> its coin is one leg', async () => {
    expect(shape(await resolveRoute(H1, C1, lookup))).toEqual([`buy:${C1}`]);
    expect(shape(await resolveRoute(C1, H1, lookup))).toEqual([`sell:${C1}`]);
  });
  it('two coins of the same human share an intermediate', async () => {
    expect(shape(await resolveRoute(C1, C2, lookup))).toEqual([`sell:${C1}`, `buy:${C2}`]);
  });
  it('rejects routes needing more than two legs, unknown mints and identical assets', async () => {
    await expect(resolveRoute(C1, C3, lookup)).rejects.toMatchObject({ code: 'ROUTE_UNAVAILABLE' });
    await expect(resolveRoute(NATIVE_MINT, mintAddress(op, 'nopenope1'), lookup)).rejects.toMatchObject({ code: 'ROUTE_UNAVAILABLE' });
    await expect(resolveRoute(H1, H1, lookup)).rejects.toMatchObject({ code: 'ROUTE_UNAVAILABLE' });
  });
});

describe('quote engine', () => {
  const legs: ResolvedLeg[] = [{ pool: pools.get(H1)!, side: 'buy' }, { pool: pools.get(C1)!, side: 'buy' }];
  const amountIn = LAMPORTS_PER_SOL / 100n;

  it('matches the shared integer math exactly, per leg and in total', () => {
    const q = computeQuote(legs, amountIn, 100, tokens, price);
    const ref = quoteRoute(legs.map((l) => ({ pool: l.pool, side: l.side })), amountIn);
    expect(q.expectedOutput).toBe(ref.amountOut);
    expect(q.minimumOutput).toBe(minimumOutput(ref.amountOut, 100));
    expect(q.intermediateAmount).toBe(ref.legs[0]!.amountOut);
    expect(q.legs[1]!.amountIn).toBe(ref.legs[0]!.amountOut.toString());
    expect(q.priceImpactBps).toBe(ref.combinedPriceImpactBps);
    expect(q.effectivePriceLamportsX18).toBe((amountIn * X18) / ref.amountOut);
    expect(q.side).toBe('buy');
    expect(q.intermediateMint).toBe(H1);
  });
  it('reports platform fees per asset with a lamports equivalent', () => {
    const q = computeQuote(legs, amountIn, 100, tokens, price);
    expect(q.platformFees.map((f) => f.mint)).toEqual([NATIVE_MINT, H1]);
    const sum = q.platformFees.reduce((s, f) => s + BigInt(f.lamportsEquivalent), 0n);
    expect(q.platformFeeLamportsEquivalent).toBe(sum);
    expect(BigInt(q.platformFees[0]!.amount)).toBe(amountIn / 100n);
  });
  it('warns on high impact (warn >= 300 bps, danger >= 1000 bps) and two-leg routes', () => {
    const small = computeQuote(legs, amountIn, 100, tokens, price).warnings;
    expect(small.some((w) => w.code === 'TWO_LEG_ROUTE')).toBe(true);
    const warn = computeQuote([legs[0]!], 2n * LAMPORTS_PER_SOL, 100, tokens, price).warnings.find((w) => w.code === 'HIGH_PRICE_IMPACT');
    expect(warn?.severity).toBe('warn');
    const danger = computeQuote([legs[0]!], 10n * LAMPORTS_PER_SOL, 100, tokens, price).warnings.find((w) => w.code === 'HIGH_PRICE_IMPACT');
    expect(danger?.severity).toBe('danger');
  });
  it('flags shallow liquidity, graduation and graduated fee schedules', () => {
    const shallow = computeQuote([{ pool: pools.get(C1)!, side: 'buy' }], TOKEN_UNIT * 1000n, 100, tokens, price).warnings;
    expect(shallow.some((w) => w.code === 'SHALLOW_LIQUIDITY')).toBe(true);
    const trigger = computeQuote([{ pool: pools.get(C1)!, side: 'buy' }], 40_000_000n * TOKEN_UNIT, 100, tokens, price).warnings;
    expect(trigger.some((w) => w.code === 'GRADUATION_TRIGGER')).toBe(true);
    const grad = computeQuote([{ pool: coin(C1, H1, { status: 'GRADUATED', feeBps: 25, graduatedSlot: 5 }), side: 'buy' }], TOKEN_UNIT * 1000n, 100, tokens, price).warnings;
    expect(grad.some((w) => w.code === 'GRADUATED_FEE')).toBe(true);
  });
  it('maps failures to stable API errors', () => {
    const err = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as ApiError).code; } return null; };
    expect(err(() => computeQuote([{ pool: pool({ baseMint: H1, status: 'PAUSED' }), side: 'buy' }], amountIn, 100, tokens, price))).toBe('MARKET_PAUSED');
    expect(err(() => computeQuote(legs, 0n, 100, tokens, price))).toBe('AMOUNT_TOO_SMALL');
    expect(err(() => computeQuote([{ pool: pools.get(C1)!, side: 'sell' }], 1n, 100, tokens, price))).toBe('AMOUNT_TOO_SMALL');
    expect(err(() => computeQuote(legs, amountIn, 5001, tokens, price))).toBe('SLIPPAGE_OUT_OF_RANGE');
    // selling more than the pool's REAL quote liquidity can pay out
    expect(err(() => computeQuote([{ pool: coin(C1, H1), side: 'sell' }], TOKEN_TOTAL_SUPPLY, 100, tokens, price))).toBe('INSUFFICIENT_LIQUIDITY');
  });
});

describe('candle bucketing', () => {
  it('aligns bucket starts to the interval', () => {
    expect(bucketStart(1_700_000_123, '1m')).toBe(1_700_000_100);
    expect(bucketStart(1_700_000_123, '1h')).toBe(1_699_999_200);
    expect(bucketStart(1_700_000_123, '1d')).toBe(1_699_920_000);
    expect(bucketStart(120, '1m')).toBe(120);
  });
  it('folds trades into OHLCV per interval', () => {
    const acc = new Map<string, CandleAgg>();
    const t = 1_700_000_100_000;
    accumulateCandles(acc, { mint: 'M', denom: 'SOL', blockTimeMs: t, open: 100n, close: 120n, volumeLamports: 5n });
    accumulateCandles(acc, { mint: 'M', denom: 'SOL', blockTimeMs: t + 20_000, open: 120n, close: 90n, volumeLamports: 7n });
    accumulateCandles(acc, { mint: 'M', denom: 'SOL', blockTimeMs: t + 61_000, open: 90n, close: 95n, volumeLamports: 1n });
    const m1 = [...acc.values()].filter((c) => c.interval === '1m').sort((a, b) => a.t - b.t);
    expect(m1).toHaveLength(2);
    expect(m1[0]).toMatchObject({ o: 100n, h: 120n, l: 90n, c: 90n, v: 12n, n: 2 });
    expect(m1[1]).toMatchObject({ o: 90n, h: 95n, l: 90n, c: 95n, v: 1n, n: 1 });
    const h1 = [...acc.values()].filter((c) => c.interval === '1h');
    expect(h1).toHaveLength(1);
    expect(h1[0]).toMatchObject({ o: 100n, h: 120n, l: 90n, c: 95n, v: 13n, n: 3 });
    expect(acc.size).toBe(7); // 6 intervals, the 1m interval split in two
  });
});

describe('attention model', () => {
  it('normalises against a baseline with saturation', () => {
    expect(normalise(100, 100)).toBe(50);
    expect(normalise(0, 100)).toBe(0);
    expect(normalise(1e12, 100)).toBeLessThanOrEqual(100);
    expect(normalise(300, 100)).toBe(75);
  });
  it('uses the category baseline only when the category is large enough', () => {
    const byCat = new Map([['big', [10, 20, 30]], ['small', [1000]]]);
    const all = [10, 20, 30, 1000];
    expect(baselineFor('big', byCat, all)).toBe(20);
    expect(baselineFor('small', byCat, all)).toBe(25); // falls back to the global median
  });
  it('caps a single source so it cannot dominate', () => {
    const one = combineSources([{ score: 100, weight: 0.35 }], 4);
    expect(one.effectiveWeights[0]).toBe(MAX_SOURCE_WEIGHT);
    expect(one.value).toBe(MAX_SOURCE_WEIGHT * 100 + (1 - MAX_SOURCE_WEIGHT) * NEUTRAL_SCORE);
    expect(one.coverage).toBe(0.25);
    const lopsided = combineSources([{ score: 100, weight: 0.9 }, { score: 0, weight: 0.1 }], 2);
    expect(Math.max(...lopsided.effectiveWeights)).toBeLessThanOrEqual(MAX_SOURCE_WEIGHT);
    expect(lopsided.value).toBeLessThanOrEqual(75);
    const none = combineSources([], 4);
    expect(none).toMatchObject({ value: NEUTRAL_SCORE, coverage: 0 });
    const full = combineSources([{ score: 80, weight: 0.35 }, { score: 60, weight: 0.25 }, { score: 40, weight: 0.25 }, { score: 20, weight: 0.15 }], 4);
    expect(full.value).toBeCloseTo(0.35 * 80 + 0.25 * 60 + 0.25 * 40 + 0.15 * 20, 6);
    expect(full.coverage).toBe(1);
  });
  it('momentum is 50 when flat and bounded', () => {
    expect(momentumScore(40, 40)).toBe(50);
    expect(momentumScore(80, 40)).toBeGreaterThan(90);
    expect(momentumScore(10, 40)).toBeLessThan(10);
    expect(momentumScore(40, null)).toBe(50);
  });
  it('withholds the composite when coverage is low', () => {
    const c = { attention: 80, momentum: 50, community: 40, market: 20 };
    expect(compositeScore(c, 0.25)).toBeNull();
    expect(compositeScore(c, 1)).toBeCloseTo(0.4 * 80 + 0.2 * 50 + 0.2 * 40 + 0.2 * 20, 6);
  });
  it('keeps the four components separate and exposes coverage/confidence per human', async () => {
    const providers = defaultProviders({ enableWikimedia: false, allowSimulated: true });
    expect(providers.every((p) => p.simulated && p.id.startsWith('sim:'))).toBe(true);
    const at = new Date('2026-06-01T00:00:00Z');
    const humans = ['a', 'b', 'c', 'd'].map((slug, i) => ({ slug: `hum-${slug}`, category: i < 3 ? 'gamer' : 'chef', wikipediaArticle: null }));
    const inputs = await Promise.all(humans.map(async (human, i) => ({
      human, external: await Promise.all(providers.map(async (provider) => ({ provider, reading: i === 3 && provider.id !== 'sim:search-interest' ? null : { value: simulatedValue(provider.id, human.slug, at.getTime()), sourceTimestamp: at } }))),
      internal: { 'kintra:ecosystem-coins': i, 'kintra:traders-24h': i * 3, 'kintra:holders': i * 10, 'kintra:volume-24h': i * 2.5, 'kintra:liquidity': i },
    })));
    const scored = scoreHumans(inputs, at);
    for (const s of scored) for (const v of [s.attention, s.community, s.market]) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(100); }
    const sparse = scored[3]!;
    expect(sparse.externalCoverage).toBe(0.25);
    expect(sparse.confidence).toBeLessThan(scored[0]!.confidence);
    expect(sparse.attention).toBeGreaterThanOrEqual(25);
    expect(sparse.attention).toBeLessThanOrEqual(75); // one source can move the component at most half-way
    expect(scored[0]!.sources.filter((x) => x.component === 'attention').every((x) => x.simulated)).toBe(true);
    expect(scored[0]!.sources.filter((x) => x.component !== 'attention').every((x) => !x.simulated)).toBe(true);
    expect(simulatedValue('sim:video-views', 'hum-a', at.getTime())).toBe(simulatedValue('sim:video-views', 'hum-a', at.getTime()));
  });
});

describe('config safety', () => {
  const secret = 'x'.repeat(40);
  const real = { KINTRA_CLUSTER: 'devnet', SESSION_SECRET: secret, OPERATOR_SECRET_KEY: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi', ADMIN_WALLETS: op };
  it('defaults to localnet with the demo operator', () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ cluster: 'kintra-localnet', tradingEnabled: true, faucetEnabled: true, enableDevTools: true, secureCookies: false });
    expect(c.adminWallets).toEqual([op]);
    expect(JSON.stringify(c)).not.toContain('secretKey');
  });
  it('fails fast when localnet-only tools are enabled elsewhere', () => {
    expect(() => loadConfig({ ...real, ENABLE_ACTIVITY_SIM: 'true' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...real, ENABLE_DEV_TOOLS: 'true' })).toThrow(ConfigError);
    expect(() => loadConfig({ KINTRA_CLUSTER: 'devnet' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...real, OPERATOR_SECRET_KEY: undefined })).toThrow(/OPERATOR_SECRET_KEY/);
  });
  it('disables trading, faucet, dev tools and the simulator off localnet', () => {
    const c = loadConfig(real);
    expect(c).toMatchObject({ tradingEnabled: false, faucetEnabled: false, enableDevTools: false, enableActivitySim: false, secureCookies: true });
  });
  it('canonical JSON is key-order independent (idempotency body hash)', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: 'x' } })).toBe(canonicalJson({ a: { c: 'x', d: [1, 2] }, b: 1 }));
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: 2 }));
  });
});
