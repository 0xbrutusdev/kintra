/** End-to-end flows through the HTTP API against the real simulated cluster. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  COIN_CURVE_PRESETS, NATIVE_MINT, QUOTE_TTL_MS, SLOT_MS, QUOTE_MAX_SLOT_AGE, keypairFromSeed, signBytes, signTx, txSignBytes, base64, mintAddress,
  type CoinSummary, type HumanSummary, type Quote, type UnsignedTx,
} from '@kintra/shared';
import { loadConfig } from '../src/config';
import { createLocalChain } from '../src/chain/local';
import { buildApp } from '../src/http/app';
import { READ_MODEL_TABLES } from '../src/db/schema';
import { rows } from '../src/db/client';
import { sweepExpired } from '../src/services/expiry';
import { Client, funded, idem, type TestApp } from './helpers';

let app: TestApp;
let anon: Client;
let operator: Client;
let mira: Client;
let coins: CoinSummary[];
let humans: HumanSummary[];
let offset = 0; // test clock offset (ms) applied to both the API clock and the chain clock

const coin = (symbol: string) => coins.find((c) => c.symbol === symbol)!;
const human = (slug: string) => humans.find((h) => h.slug === slug)!;
const refresh = async () => {
  coins = (await anon.ok('listCoins', { query: { limit: 100 } })).items;
  humans = (await anon.ok('listHumans', { query: { limit: 100 } })).items;
};

beforeAll(async () => {
  const config = loadConfig({ LOG_LEVEL: 'silent', RATE_LIMIT_DISABLED: 'true' });
  const chain = createLocalChain(config);
  const built = await buildApp({ chain, config, clock: () => Date.now() + offset });
  const { seed } = await import('../src/seed/seed');
  await seed(built.ctx, chain, { trades: 160, attentionDays: 2 });
  chain.setNow(() => Date.now() + offset);
  app = { ...built, chain };
  anon = new Client(app);
  operator = new Client(app, keypairFromSeed('operator'));
  await operator.signIn();
  mira = new Client(app, keypairFromSeed('human:mira-okafor'));
  await mira.signIn();
  await refresh();
});
afterAll(async () => { await app.close(); });

describe('wallet sign-in', () => {
  it('issues a bound nonce, verifies the signature, sets an httpOnly cookie and rejects nonce replay', async () => {
    const kp = keypairFromSeed('flow:signin');
    const c = new Client(app, kp);
    const n = await c.ok('authNonce', { body: { wallet: kp.publicKey } });
    expect(n.message).toContain('localhost:3000 wants you to sign in');
    expect(n.message).toContain(`Nonce: ${n.nonce}`);
    expect(n.message).toContain('Cluster: kintra-localnet');
    const signature = signBytes(new TextEncoder().encode(n.message), kp.secretKey);
    const res = await c.call('authVerify', { body: { wallet: kp.publicKey, nonce: n.nonce, signature } });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ wallet: kp.publicKey, roles: ['USER'] });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/kintra_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect((await c.ok('authSession')).session.wallet).toBe(kp.publicKey);
    // replay of the same nonce + signature
    const replay = await new Client(app, kp).call('authVerify', { body: { wallet: kp.publicKey, nonce: n.nonce, signature } });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('NONCE_INVALID');
    await c.ok('authLogout');
    expect((await c.ok('authSession')).session).toBeNull();
  });

  it('rejects a wrong signer, a nonce bound to another wallet, a tampered cookie; operator is ADMIN', async () => {
    const a = keypairFromSeed('flow:a'), b = keypairFromSeed('flow:b');
    const c = new Client(app, a);
    const n1 = await c.ok('authNonce', { body: { wallet: a.publicKey } });
    const wrong = await c.call('authVerify', { body: { wallet: a.publicKey, nonce: n1.nonce, signature: signBytes(new TextEncoder().encode(n1.message), b.secretKey) } });
    expect(wrong.body.error.code).toBe('SIGNATURE_INVALID');
    const n2 = await c.ok('authNonce', { body: { wallet: a.publicKey } });
    const other = await c.call('authVerify', { body: { wallet: b.publicKey, nonce: n2.nonce, signature: signBytes(new TextEncoder().encode(n2.message), b.secretKey) } });
    expect(other.body.error.code).toBe('NONCE_INVALID');
    const forged = new Client(app); forged.cookie = 'kintra_session=forged.signature';
    expect((await forged.ok('authSession')).session).toBeNull();
    expect((await operator.ok('authSession')).session.roles).toEqual(['USER', 'ADMIN']);
  });

  it('dev operator session upgrades the session in place (localnet dev tool)', async () => {
    const c = new Client(app, keypairFromSeed('flow:dev'));
    await c.signIn();
    expect((await c.call('adminListActions')).status).toBe(403);
    expect((await c.ok('devOperatorSession')).roles).toContain('ADMIN');
    expect((await c.ok('authSession')).session.roles).toContain('ADMIN');
    expect((await c.call('adminListActions')).status).toBe(200);
  });
});

describe('trading: quote -> transaction -> sign -> send -> verify', () => {
  let trader: Client;
  let target: CoinSummary;
  const quote = (c: Client, inputMint: string, outputMint: string, amount: string, slippageBps = 100) =>
    c.ok<Quote>('tradeQuote', { body: { inputMint, outputMint, amount, side: inputMint === NATIVE_MINT ? 'buy' : 'sell', slippageBps } });
  const tx = (c: Client, q: Quote) => c.ok<UnsignedTx>('tradeTransaction', { body: { quoteId: q.quoteId, wallet: c.kp!.publicKey } });

  beforeAll(async () => { trader = await funded(app, 'flow:trader'); target = coin('SCRAP'); });

  it('buys a coin with SOL over two legs; confirmed output >= minimum and the indexed trade equals chain deltas', async () => {
    const q = await quote(trader, NATIVE_MINT, target.mint, '20000000');
    expect(q.routeLegs).toHaveLength(2);
    expect(q.routeLegs.map((l) => l.kind)).toEqual(['HUMAN', 'COMMUNITY']);
    expect(q.intermediateMint).toBe(target.human.mint);
    expect(q.routeLegs[1]!.amountIn).toBe(q.intermediateAmount);
    expect(BigInt(q.minimumOutput)).toBeLessThan(BigInt(q.expectedOutput));
    expect(q.warnings.some((w) => w.code === 'TWO_LEG_ROUTE')).toBe(true);
    expect(q.platformFees).toHaveLength(2);

    const u = await tx(trader, q);
    expect(u.simulation.ok).toBe(true);
    expect(u.tx.instructions).toHaveLength(1);
    expect(u.tx.instructions[0]).toMatchObject({ ix: 'dbc.swap_route', args: { amountIn: '20000000', minAmountOut: q.minimumOutput } });
    expect(u.signBytesBase64).toBe(base64.encode(txSignBytes(u.tx))); // client can rebuild the exact bytes it signs
    expect(u.summary[0]!.title).toBe('Swap via 2-leg route');

    const signature = await trader.signAndSend(u);
    const v = await trader.ok('tradeVerify', { body: { signature } });
    expect(v.state).toBe('CONFIRMED');
    const chainTx = (await app.chain.getTransaction(signature))!;
    const delta = (mint: string) => chainTx.balanceDeltas.find((d) => d.owner === trader.kp!.publicKey && d.mint === mint)?.delta ?? 0n;
    const received = delta(target.mint);
    expect(received >= BigInt(q.minimumOutput)).toBe(true);
    expect(received).toBe(BigInt(q.expectedOutput)); // nothing traded in between
    // ONE trade row with both legs, equal to the chain's balance deltas
    expect(v.trade).toMatchObject({ signature, side: 'buy', mint: target.mint, inputMint: NATIVE_MINT, outputMint: target.mint, status: 'CONFIRMED', outputAmount: received.toString(), lamportsAmount: '20000000' });
    expect(v.trade.legs).toHaveLength(2);
    expect(-delta(NATIVE_MINT)).toBe(20000000n + chainTx.feeLamports);
    expect(delta(target.human.mint!)).toBe(0n); // the intermediate is fully consumed
    expect(v.balanceDeltas.find((d: any) => d.owner === trader.kp!.publicKey && d.mint === target.mint)).toMatchObject({ delta: received.toString(), symbol: 'SCRAP', decimals: 6 });
    expect(await app.chain.getTokenBalance(trader.kp!.publicKey, target.mint)).toBe(received);
    // idempotent verification + GET lifecycle return the same thing
    expect(await trader.ok('tradeVerify', { body: { signature } })).toEqual(v);
    expect(await anon.ok('getTrade', { params: { signature } })).toEqual(v);
    const listed = (await anon.ok('listTrades', { query: { wallet: trader.kp!.publicKey } })).items;
    expect(listed.filter((t: any) => t.signature === signature)).toHaveLength(1);
  });

  it('sells the coin back to SOL over two legs', async () => {
    const held = await app.chain.getTokenBalance(trader.kp!.publicKey, target.mint);
    const q = await quote(trader, target.mint, NATIVE_MINT, (held / 2n).toString());
    expect(q.routeLegs.map((l) => `${l.side}:${l.kind}`)).toEqual(['sell:COMMUNITY', 'sell:HUMAN']);
    expect(q.side).toBe('sell');
    const signature = await trader.signAndSend(await tx(trader, q));
    const v = await trader.ok('tradeVerify', { body: { signature } });
    expect(v.state).toBe('CONFIRMED');
    const chainTx = (await app.chain.getTransaction(signature))!;
    const sol = chainTx.balanceDeltas.find((d) => d.owner === trader.kp!.publicKey && d.mint === NATIVE_MINT)!.delta + chainTx.feeLamports;
    expect(sol >= BigInt(q.minimumOutput)).toBe(true);
    expect(v.trade).toMatchObject({ side: 'sell', mint: target.mint, outputMint: NATIVE_MINT, inputAmount: (held / 2n).toString(), outputAmount: sol.toString(), lamportsAmount: sol.toString() });
    expect(v.trade.legs).toHaveLength(2);
    expect(BigInt(v.trade.effectivePriceLamportsX18)).toBe((sol * 10n ** 18n) / (held / 2n));
  });

  it('rejects an expired quote, a slot-stale quote and an unknown quote', async () => {
    const q1 = await quote(trader, NATIVE_MINT, target.mint, '10000000');
    offset += QUOTE_TTL_MS + 1_000;
    const expired = await trader.call('tradeTransaction', { body: { quoteId: q1.quoteId, wallet: trader.kp!.publicKey } });
    expect(expired.status).toBe(410);
    expect(expired.body.error.code).toBe('QUOTE_EXPIRED');
    // slot staleness is checked independently of wall-clock expiry
    const q2 = await quote(trader, NATIVE_MINT, target.mint, '10000000');
    app.chain.setNow(() => Date.now() + offset + (QUOTE_MAX_SLOT_AGE + 5) * SLOT_MS);
    const stale = await trader.call('tradeTransaction', { body: { quoteId: q2.quoteId, wallet: trader.kp!.publicKey } });
    expect(stale.body.error.code).toBe('QUOTE_EXPIRED');
    expect(stale.body.error.details.quoteSlot).toBe(q2.quoteSlot);
    offset += (QUOTE_MAX_SLOT_AGE + 5) * SLOT_MS;
    app.chain.setNow(() => Date.now() + offset);
    const missing = await trader.call('tradeTransaction', { body: { quoteId: 'q_doesnotexist', wallet: trader.kp!.publicKey } });
    expect(missing.body.error.code).toBe('QUOTE_NOT_FOUND');
    expect((await anon.ok('opsStatus')).quotes.expired).toBeGreaterThanOrEqual(2);
  });

  it('refuses to build a transaction when the price moved past the quoted minimum', async () => {
    const victim = await funded(app, 'flow:victim');
    const q = await quote(victim, NATIVE_MINT, target.mint, '10000000', 10);
    const whale = await funded(app, 'flow:whale');
    const wq = await quote(whale, NATIVE_MINT, target.mint, '60000000', 2000);
    await whale.ok('tradeVerify', { body: { signature: await whale.signAndSend(await tx(whale, wq)) } });
    const r = await victim.call('tradeTransaction', { body: { quoteId: q.quoteId, wallet: victim.kp!.publicKey } });
    expect(r.status).toBe(410);
    expect(r.body.error.code).toBe('QUOTE_EXPIRED');
    expect(BigInt(r.body.error.details.expectedOutput)).toBeLessThan(BigInt(q.minimumOutput));
  });

  it('a slippage failure on-chain surfaces as FAILED with a failure class, and nothing is swapped', async () => {
    const victim = await funded(app, 'flow:victim2');
    const q = await quote(victim, NATIVE_MINT, target.mint, '10000000', 10);
    const u = await tx(victim, q); // built and simulated while the price was still good
    expect(u.simulation.ok).toBe(true);
    const whale = await funded(app, 'flow:whale2');
    const wq = await quote(whale, NATIVE_MINT, target.mint, '60000000', 2000);
    await whale.signAndSend(await tx(whale, wq));
    const signature = await victim.signAndSend(u); // lands, then fails the slippage check
    const v = await victim.ok('tradeVerify', { body: { signature } });
    expect(v.state).toBe('FAILED');
    expect(v.error).toMatchObject({ code: 'SLIPPAGE_EXCEEDED', failureClass: 'SLIPPAGE_EXCEEDED', instructionIndex: 0 });
    expect(v.trade).toMatchObject({ status: 'FAILED', errorCode: 'SLIPPAGE_EXCEEDED', outputAmount: '0', mint: target.mint });
    expect(await app.chain.getTokenBalance(victim.kp!.publicKey, target.mint)).toBe(0n);
    expect(v.balanceDeltas).toHaveLength(2); // only the network fee moved (payer -> fee sink)
    const status = await anon.ok('opsStatus');
    expect(status.transactions.byErrorCode.SLIPPAGE_EXCEEDED).toBeGreaterThanOrEqual(1);
    expect((await anon.ok('listTrades', { query: { wallet: victim.kp!.publicKey } })).items).toHaveLength(0); // the tape lists confirmed trades only
  });

  it('simulation failure is returned before signature; unknown signatures resolve to NOT_FOUND', async () => {
    const broke = new Client(app, keypairFromSeed('flow:broke'));
    const q = await quote(broke, NATIVE_MINT, target.mint, '10000000');
    const u = await tx(broke, q);
    expect(u.simulation.ok).toBe(false);
    expect(u.simulation.error).toMatchObject({ code: 'INSUFFICIENT_FUNDS', failureClass: 'INSUFFICIENT_FUNDS' });
    const sent = await broke.call('rpcSend', { body: signTx(u.tx, broke.kp!) });
    expect(sent.status).toBe(422);
    expect(sent.body.error.details.chainCode).toBe('INSUFFICIENT_FUNDS');
    const fake = signBytes(new Uint8Array([1, 2, 3]), broke.kp!.secretKey);
    expect((await anon.ok('tradeVerify', { body: { signature: fake } })).state).toBe('NOT_FOUND');
    expect((await anon.ok('rpcSignature', { params: { signature: fake } })).state).toBe('NOT_FOUND');
  });

  it('RPC facade maps chain send errors to API errors with details.chainCode', async () => {
    const t = await funded(app, 'flow:rpc');
    const st = await anon.ok('rpcStatus');
    const txn = { version: 1 as const, cluster: 'kintra-localnet' as const, feePayer: t.kp!.publicKey, recentBlockhash: st.blockhash, instructions: [{ ix: 'system.transfer' as const, args: { to: keypairFromSeed('x').publicKey, lamports: '1000' } }] };
    const signed = signTx(txn, t.kp!);
    expect((await t.call('rpcSend', { body: signed })).status).toBe(200);
    const dup = await t.call('rpcSend', { body: signed });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'CONFLICT', details: { chainCode: 'DUPLICATE_TRANSACTION' } });
    const badSig = await t.call('rpcSend', { body: { tx: { ...txn, instructions: [{ ix: 'system.transfer', args: { to: keypairFromSeed('y').publicKey, lamports: '5' } }] }, signature: signed.signature } });
    expect(badSig.body.error).toMatchObject({ code: 'SIGNATURE_INVALID', details: { chainCode: 'INVALID_SIGNATURE' } });
    const old = signTx({ ...txn, recentBlockhash: 'bh1-111111111111' }, t.kp!);
    const expired = await t.call('rpcSend', { body: old });
    expect(expired.status).toBe(410);
    expect(expired.body.error).toMatchObject({ code: 'QUOTE_EXPIRED', details: { chainCode: 'BLOCKHASH_EXPIRED' } });
    const sig = await anon.ok('rpcSignature', { params: { signature: signed.signature } });
    expect(sig).toMatchObject({ state: 'CONFIRMED' });
    expect(sig.summary[0].title).toBe('Transfer SOL');
    const acc = await anon.ok('rpcAccounts', { params: { wallet: t.kp!.publicKey } });
    expect(BigInt(acc.lamports)).toBe(await app.chain.getBalance(t.kp!.publicKey));
    expect((await anon.call('rpcSimulate', { body: { tx: { ...txn, cluster: 'devnet' } } })).status).toBe(400);
  });

  it('a paused market cannot be quoted; resuming restores it; both are audited operator transactions', async () => {
    const c = coin('BOLT');
    const paused = await operator.ok('adminModerateCoin', { params: { mint: c.mint }, body: { action: 'PAUSE_MARKET', reason: 'Test pause for the flow suite.' }, headers: idem() });
    expect(paused.market.status).toBe('PAUSED');
    expect(await app.chain.isPaused(c.market.poolAddress)).toBe(true);
    const r = await trader.call('tradeQuote', { body: { inputMint: NATIVE_MINT, outputMint: c.mint, amount: '10000000', side: 'buy', slippageBps: 100 } });
    expect(r.status).toBe(423);
    expect(r.body.error.code).toBe('MARKET_PAUSED');
    const resumed = await operator.ok('adminModerateCoin', { params: { mint: c.mint }, body: { action: 'RESUME_MARKET', reason: 'Test resume for the flow suite.' }, headers: idem() });
    expect(resumed.market.status).toBe('BONDING');
    await quote(trader, NATIVE_MINT, c.mint, '10000000');
    const actions = (await operator.ok('adminListActions')).items.filter((a: any) => a.entityId === c.mint);
    expect(actions.map((a: any) => a.action)).toEqual(['COIN_RESUME_MARKET', 'COIN_PAUSE_MARKET']);
    expect(actions.every((a: any) => a.signature && a.reason)).toBe(true);
  });
});

describe('launch', () => {
  const curve = { virtualQuoteReserve: COIN_CURVE_PRESETS.standard.virtualQuoteReserve.toString(), graduationThreshold: COIN_CURVE_PRESETS.standard.graduationThreshold.toString(), feeBps: 100 };
  const input = (over: Record<string, unknown> = {}) => ({
    humanSlug: 'kenji-arlo', relationship: 'COMMUNITY_ASSOCIATED', authorizationId: null, name: 'Flow Coin', symbol: 'FLOW', description: 'Launched by the flow test.',
    curve, initialBuyLamports: '0', slippageBps: 300, disclosureAccepted: true, ...over,
  });
  let launcher: Client;
  beforeAll(async () => { launcher = await funded(app, 'flow:launcher'); await launcher.signIn(); });

  it('validates configuration: symbol uniqueness, curve bounds, disclosure, authorization', async () => {
    const w = launcher.kp!.publicKey;
    const codes = async (over: Record<string, unknown>) => (await anon.ok('launchQuote', { body: { wallet: w, input: input(over) } })).issues.map((i: any) => i.code);
    expect(await codes({ symbol: 'LOOP' })).toContain('SYMBOL_TAKEN');
    expect(await codes({ curve: { ...curve, feeBps: 123 } })).toContain('LAUNCH_CONFIG_INVALID');
    expect(await codes({ curve: { ...curve, graduationThreshold: curve.virtualQuoteReserve } })).toContain('LAUNCH_CONFIG_INVALID');
    expect(await codes({ disclosureAccepted: false })).toContain('DISCLOSURE_REQUIRED');
    expect(await codes({ relationship: 'AUTHORIZED' })).toContain('AUTHORIZATION_REQUIRED');
    expect(await codes({ humanSlug: 'no-such-human' })).toContain('NOT_FOUND');
    // somebody else's live authorization cannot be borrowed
    const miraDetail = await anon.ok('getHuman', { params: { slug: 'mira-okafor' } });
    const creatorGrant = miraDetail.authorizations.find((a: any) => a.grantee === keypairFromSeed('demo:creator').publicKey).id;
    expect(await codes({ humanSlug: 'mira-okafor', relationship: 'AUTHORIZED', authorizationId: creatorGrant })).toContain('AUTHORIZATION_INVALID');
    // a disputed identity blocks AUTHORIZED launches
    expect(await codes({ humanSlug: 'odette-marlow', relationship: 'AUTHORIZED', authorizationId: creatorGrant })).toContain('HUMAN_NOT_ELIGIBLE');
  });

  it('an AUTHORIZED launch without a valid authorization is blocked at the transaction step too', async () => {
    const draft = await launcher.ok('createLaunchDraft', { body: { input: input({ relationship: 'AUTHORIZED' }) } });
    const r = await launcher.call('launchTransaction', { body: { wallet: launcher.kp!.publicKey, draftId: draft.id, input: input({ relationship: 'AUTHORIZED', authorizationId: 'auth_made_up_1234' }), salt: 'flowsalt0001' } });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('AUTHORIZATION_INVALID');
    // and the chain itself refuses a hand-built one
    const st = await anon.ok('rpcStatus');
    const forged = signTx({ version: 1, cluster: 'kintra-localnet', feePayer: launcher.kp!.publicKey, recentBlockhash: st.blockhash, instructions: [{ ix: 'dbc.create_coin_pool', args: { salt: 'flowsalt0002', name: 'Forged', symbol: 'FORGE', uri: '', humanKey: 'mira-okafor', relationship: 'AUTHORIZED', authorizationId: 'auth_made_up_1234', curve } }] }, launcher.kp!);
    const sent = await launcher.ok('rpcSend', { body: forged });
    const v = await anon.ok('launchVerify', { body: { signature: sent.signature } });
    expect(v).toMatchObject({ state: 'FAILED', coin: null, error: { code: 'AUTHORIZATION_INVALID', failureClass: 'UNAUTHORIZED' } });
  });

  it('launches an unofficial coin atomically with an initial buy, verifies from chain and labels it non-official', async () => {
    const w = launcher.kp!.publicKey;
    const inp = input({ initialBuyLamports: '5000000' });
    const q = await anon.ok('launchQuote', { body: { wallet: w, input: inp } });
    expect(q.valid).toBe(true);
    expect(q.mint).toBe(mintAddress(w, q.salt));
    expect(q.relationship).toMatchObject({ status: 'COMMUNITY_ASSOCIATED', official: false });
    expect(q.initialBuy.routeLegs.map((l: any) => l.outputSymbol)).toEqual(['KENJI', 'FLOW']);
    expect(q.feeSplit.map((f: any) => f.bps).reduce((a: number, b: number) => a + b, 0)).toBe(10000);
    expect(q.feeSplit.find((f: any) => f.role === 'CREATOR').recipient).toBe(w);
    expect(q.graduatedFeeSplit.some((f: any) => f.role === 'CREATOR')).toBe(false);
    expect(q.costs.totalLamports).toBe('5005000');
    expect(q.irreversible.length).toBeGreaterThan(5);
    expect(BigInt(q.curve.initialMarketCapLamports)).toBeGreaterThan(0n);

    const draft = await launcher.ok('createLaunchDraft', { body: { input: inp } });
    expect((await new Client(app, keypairFromSeed('demo:trader')).call('getLaunchDraft', { params: { id: draft.id } })).status).toBe(401);
    const stranger = await funded(app, 'flow:stranger'); await stranger.signIn();
    expect((await stranger.call('getLaunchDraft', { params: { id: draft.id } })).status).toBe(404); // owner only
    expect((await stranger.call('launchTransaction', { body: { wallet: w, draftId: draft.id, input: inp, salt: q.salt } })).status).toBe(403);

    const built = await launcher.ok('launchTransaction', { body: { wallet: w, draftId: draft.id, input: inp, salt: q.salt } });
    expect(built.mint).toBe(q.mint);
    expect(built.unsigned.tx.instructions.map((i: any) => i.ix)).toEqual(['dbc.create_coin_pool', 'dbc.swap_route']);
    expect(built.unsigned.simulation.ok).toBe(true);
    expect(built.unsigned.summary[0].irreversible).toBe(true);
    // not published before the transaction is confirmed
    expect((await anon.call('getCoin', { params: { mint: q.mint } })).status).toBe(404);

    const signature = await launcher.signAndSend(built.unsigned);
    const v = await anon.ok('launchVerify', { body: { signature } });
    expect(v.state).toBe('CONFIRMED');
    expect(v.coin).toMatchObject({ mint: q.mint, symbol: 'FLOW', description: 'Launched by the flow test.', creatorWallet: w, createdSignature: signature });
    expect(v.coin.relationship).toMatchObject({ status: 'COMMUNITY_ASSOCIATED', official: false });
    expect(await anon.ok('launchVerify', { body: { signature } })).toEqual(v); // idempotent
    // the creator received at least the quoted minimum from the atomic initial buy
    const got = await app.chain.getTokenBalance(w, q.mint);
    expect(got >= BigInt(q.initialBuy.minimumOutput)).toBe(true);
    expect(got).toBe(BigInt(q.initialBuy.expectedOutput));
    expect((await launcher.ok('getLaunchDraft', { params: { id: draft.id } }))).toMatchObject({ status: 'LAUNCHED', mint: q.mint });
    const detail = await anon.ok('getCoin', { params: { mint: q.mint } });
    expect(detail.relationshipHistory).toHaveLength(1);
    expect(detail.holders[0]).toMatchObject({ owner: w, label: 'Creator', shareBps: 10000 });
    // the symbol is now taken, and the draft cannot be launched twice
    expect((await anon.ok('launchQuote', { body: { wallet: w, input: inp } })).issues.map((i: any) => i.code)).toContain('SYMBOL_TAKEN');
    expect((await launcher.call('launchTransaction', { body: { wallet: w, draftId: draft.id, input: inp, salt: 'another0salt' } })).status).toBe(409);
    // a non-launch signature is a mismatch, not a launch
    const someTrade = (await anon.ok('listTrades', { query: { limit: 5 } })).items.find((t: any) => t.wallet !== w);
    expect((await anon.call('launchVerify', { body: { signature: someTrade.signature } })).body.error.code).toBe('TRANSACTION_MISMATCH');
    await refresh();
  });

  it('the demo creator can launch AUTHORIZED under the live grant from Mira Okafor', async () => {
    const creator = new Client(app, keypairFromSeed('demo:creator'));
    await creator.signIn();
    const miraDetail = await anon.ok('getHuman', { params: { slug: 'mira-okafor' } });
    const grant = miraDetail.authorizations.find((a: any) => a.grantee === creator.kp!.publicKey && a.status === 'ACTIVE').id;
    const inp = input({ humanSlug: 'mira-okafor', relationship: 'AUTHORIZED', authorizationId: grant, symbol: 'AUTHD', name: 'Authorized Coin', disclosureAccepted: false });
    const draft = await creator.ok('createLaunchDraft', { body: { input: inp } });
    const built = await creator.ok('launchTransaction', { body: { wallet: creator.kp!.publicKey, draftId: draft.id, input: inp, salt: 'authdsalt001' } });
    const v = await anon.ok('launchVerify', { body: { signature: await creator.signAndSend(built.unsigned) } });
    expect(v.coin.relationship).toMatchObject({ status: 'AUTHORIZED', official: true, authorizationId: grant });
  });
});

describe('identity: claim -> admin approve -> authority set on chain', () => {
  it('runs the whole claim workflow with history, evidence privacy and audit', async () => {
    const claimant = await funded(app, 'flow:claimant'); await claimant.signIn();
    const slug = 'sable-finch';
    const body = { evidenceCategory: 'DOMAIN_PROOF', evidenceRef: 'https://example.com/proof/secret-ticket-77', statement: 'I control this profile.', representative: false };
    expect((await claimant.call('createClaim', { params: { slug }, body })).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const claim = await claimant.ok('createClaim', { params: { slug }, body, headers: idem() });
    expect(claim).toMatchObject({ status: 'SUBMITTED', evidenceRef: body.evidenceRef });
    expect((await app.chain.getHuman(slug))!.identityStatus).toBe('CLAIM_REQUESTED');
    // one active claim per human + wallet
    expect((await claimant.call('createClaim', { params: { slug }, body, headers: idem() })).status).toBe(409);
    // non-admins cannot decide; evidence is not exposed publicly
    expect((await claimant.call('adminDecideClaim', { params: { id: claim.id }, body: { decision: 'APPROVE', reason: 'self approve' }, headers: idem() })).status).toBe(403);
    expect(JSON.stringify(await anon.ok('getHuman', { params: { slug } }))).not.toContain('secret-ticket-77');

    const review = await operator.ok('adminDecideClaim', { params: { id: claim.id }, body: { decision: 'START_REVIEW', reason: 'Evidence received.' }, headers: idem() });
    expect(review.status).toBe('IN_REVIEW');
    expect((await anon.ok('getHuman', { params: { slug } })).identityStatus).toBe('REVIEW_PENDING');
    // reject -> appeal -> approve
    const rejected = await operator.ok('adminDecideClaim', { params: { id: claim.id }, body: { decision: 'REJECT', reason: 'Domain proof did not resolve.' }, headers: idem() });
    expect(rejected).toMatchObject({ status: 'REJECTED', decisionReason: 'Domain proof did not resolve.' });
    expect((await app.chain.getHuman(slug))!.identityStatus).toBe('REJECTED');
    const appealed = await claimant.ok('appealClaim', { params: { id: claim.id }, body: { statement: 'The DNS record is live now, please re-check.' } });
    expect(appealed.status).toBe('APPEALED');
    const approveKey = idem();
    const approved = await operator.ok('adminDecideClaim', { params: { id: claim.id }, body: { decision: 'APPROVE', reason: 'DNS proof verified.' }, headers: approveKey });
    expect(approved.status).toBe('APPROVED');
    expect(approved.history.map((h: any) => h.action)).toEqual(['SUBMITTED', 'START_REVIEW', 'REJECT', 'APPEALED', 'APPROVE']);
    // authority and identity state are set ON CHAIN by an operator-signed transaction
    const onChain = (await app.chain.getHuman(slug))!;
    expect(onChain).toMatchObject({ identityStatus: 'IDENTITY_VERIFIED', authority: claimant.kp!.publicKey });
    const detail = await anon.ok('getHuman', { params: { slug } });
    expect(detail).toMatchObject({ identityStatus: 'IDENTITY_VERIFIED', authority: claimant.kp!.publicKey, evidenceCategory: 'DOMAIN_PROOF', registryVersion: onChain.version });
    // verified identity does not make linked coins official
    expect(detail.linkedCoins.every((c: any) => !c.relationship.official)).toBe(true);
    // replaying the decision with the same key does not send a second transaction
    const head = app.chain.headSeq;
    expect(await operator.ok('adminDecideClaim', { params: { id: claim.id }, body: { decision: 'APPROVE', reason: 'DNS proof verified.' }, headers: approveKey })).toEqual(approved);
    expect(app.chain.headSeq).toBe(head);
    const audit = (await operator.ok('adminListActions')).items.filter((a: any) => a.entityId === claim.id);
    expect(audit.map((a: any) => a.action)).toEqual(['CLAIM_APPROVE', 'CLAIM_REJECT', 'CLAIM_START_REVIEW']);
    const sigTx = await app.chain.getTransaction(audit[0].signature);
    expect(sigTx?.tx.instructions[0]).toMatchObject({ ix: 'registry.set_claim_state', args: { humanKey: slug, identityStatus: 'IDENTITY_VERIFIED', authority: claimant.kp!.publicKey } });
    // the claimant sees their claim (with evidence) and the human in the studio
    const studio = await claimant.ok('getStudio');
    expect(studio.humans.map((h: any) => h.slug)).toEqual([slug]);
    expect(studio.claims[0].evidenceRef).toBe(body.evidenceRef);
    // the audit log and reward ledger are append-only at the database level
    await expect(app.ctx.db.execute(sql`UPDATE admin_actions SET reason = 'tampered'`)).rejects.toThrow();
    await expect(app.ctx.db.execute(sql`DELETE FROM reward_ledger`)).rejects.toThrow();
  });
});

describe('consent: authorize -> association approve -> official -> revoke', () => {
  it('only the on-chain authority can build authorization transactions', async () => {
    const stranger = await funded(app, 'flow:stranger2'); await stranger.signIn();
    const grantee = keypairFromSeed('flow:grantee').publicKey;
    const body = { grantee, scope: 'TOKEN_ASSOCIATION', mint: null, expiresAt: null };
    expect((await stranger.call('createAuthorization', { params: { slug: 'mira-okafor' }, body })).status).toBe(403);
    expect((await mira.call('createAuthorization', { params: { slug: 'noor-haddad' }, body })).body.error.code).toBe('HUMAN_NOT_ELIGIBLE');
    expect((await mira.call('createAuthorization', { params: { slug: 'mira-okafor' }, body: { ...body, expiresAt: '2020-01-01T00:00:00Z' } })).status).toBe(400);
    const prepared = await mira.ok('createAuthorization', { params: { slug: 'mira-okafor' }, body });
    expect(prepared.unsigned.simulation.ok).toBe(true);
    await mira.signAndSend(prepared.unsigned);
    await app.ctx.indexer.catchUp();
    const list = await anon.ok('listAuthorizations', { params: { slug: 'mira-okafor' } });
    expect(list.find((a: any) => a.id === prepared.authorizationId)).toMatchObject({ grantee, status: 'ACTIVE', grantor: mira.kp!.publicKey });
  });

  it('request -> pending overlay -> atomic approval -> official -> revoke -> REVOKED with history retained', async () => {
    const creator = new Client(app, keypairFromSeed('seed:creator:2')); await creator.signIn();
    const c = coin('ENCORE');
    expect(c.relationship).toMatchObject({ status: 'COMMUNITY_ASSOCIATED', official: false });
    // only the on-chain creator may request
    const stranger = await funded(app, 'flow:stranger3'); await stranger.signIn();
    const reqBody = { mint: c.mint, requestedStatus: 'AUTHORIZED', note: 'Please recognise the encore club.' };
    expect((await stranger.call('createAssociationRequest', { params: { slug: 'mira-okafor' }, body: reqBody, headers: idem() })).status).toBe(403);
    const request = await creator.ok('createAssociationRequest', { params: { slug: 'mira-okafor' }, body: reqBody, headers: idem() });
    expect(request.status).toBe('PENDING');
    expect((await creator.call('createAssociationRequest', { params: { slug: 'mira-okafor' }, body: reqBody, headers: idem() })).status).toBe(409);
    // PENDING is a read-model overlay; the chain is unchanged and the coin is NOT official
    expect((await anon.ok('getCoin', { params: { mint: c.mint } })).relationship).toMatchObject({ status: 'AUTHORIZATION_PENDING', official: false });
    expect((await app.chain.getRelationship(c.mint))!.status).toBe('COMMUNITY_ASSOCIATED');
    expect((await mira.ok('getStudio')).incomingRequests.some((r: any) => r.id === request.id)).toBe(true);
    // nobody but the authority can approve
    expect((await creator.call('decideAssociationRequest', { params: { id: request.id }, body: { decision: 'APPROVE' } })).status).toBe(403);
    const decision = await mira.ok('decideAssociationRequest', { params: { id: request.id }, body: { decision: 'APPROVE' } });
    expect(decision.unsigned.tx.instructions.map((i: any) => i.ix)).toEqual(['registry.authorize', 'ecosystem.set_relationship']);
    expect(decision.request.status).toBe('PENDING'); // approval is not recorded until it is on-chain
    // the creator cannot sign the authority's transaction
    const st = await anon.ok('rpcStatus');
    const hijack = await creator.ok('rpcSend', { body: signTx({ ...decision.unsigned.tx, feePayer: creator.kp!.publicKey, recentBlockhash: st.blockhash }, creator.kp!) });
    expect((await anon.ok('rpcSignature', { params: { signature: hijack.signature } })).error.code).toBe('UNAUTHORIZED');
    expect((await anon.ok('getCoin', { params: { mint: c.mint } })).relationship.official).toBe(false);

    await mira.signAndSend(decision.unsigned);
    await app.ctx.indexer.catchUp();
    const official = await anon.ok('getCoin', { params: { mint: c.mint } });
    expect(official.relationship).toMatchObject({ status: 'AUTHORIZED', official: true, authorizationId: decision.authorizationId });
    expect((await creator.ok('getStudio')).outgoingRequests.find((r: any) => r.id === request.id).status).toBe('APPROVED');
    expect((await anon.ok('getEcosystemGraph', { params: { humanId: 'mira-okafor' } })).edges.find((e: any) => e.target === `coin:${c.mint}`).lineStyle).toBe('official');

    // revoke the authorization: label becomes REVOKED, never official again, history retained
    const revoke = await mira.ok('revokeAuthorization', { params: { slug: 'mira-okafor', id: decision.authorizationId } });
    await mira.signAndSend(revoke.unsigned);
    await app.ctx.indexer.catchUp();
    const after = await anon.ok('getCoin', { params: { mint: c.mint } });
    expect(after.relationship).toMatchObject({ status: 'REVOKED', official: false });
    expect(after.relationshipHistory.map((e: any) => `${e.previous}>${e.status}`)).toEqual(['null>COMMUNITY_ASSOCIATED', 'COMMUNITY_ASSOCIATED>AUTHORIZED', 'AUTHORIZED>REVOKED']);
    const auths = await anon.ok('listAuthorizations', { params: { slug: 'mira-okafor' } });
    expect(auths.find((a: any) => a.id === decision.authorizationId)).toMatchObject({ status: 'REVOKED' });
    const edge = (await anon.ok('getEcosystemGraph', { params: { humanId: 'mira-okafor' } })).edges.find((e: any) => e.target === `coin:${c.mint}`);
    expect(edge).toMatchObject({ status: 'REVOKED', lineStyle: 'revoked' });
    expect(edge.revokedAt).not.toBeNull();
    // a revoked authorization cannot be reused
    const reuse = await mira.call('setRelationship', { params: { slug: 'mira-okafor' }, body: { mint: c.mint, status: 'AUTHORIZED', authorizationId: decision.authorizationId } });
    expect(reuse.body.error.code).toBe('AUTHORIZATION_INVALID');
    expect((await mira.call('revokeAuthorization', { params: { slug: 'mira-okafor', id: decision.authorizationId } })).status).toBe(409);
    const activity = await anon.ok('getEcosystemActivity', { params: { humanId: 'mira-okafor' }, query: { limit: 100 } });
    expect(activity.items.filter((a: any) => a.mint === c.mint && a.type === 'RELATIONSHIP')).toHaveLength(2);
  });

  it('an expiring authorization lapses to EXPIRED: not official immediately, read model swept', async () => {
    const creator = new Client(app, keypairFromSeed('seed:creator:1')); await creator.signIn();
    const c = coin('STREET'); // has the seeded PENDING request
    const expiresAt = new Date(app.ctx.clock() + 60_000).toISOString();
    const grant = await mira.ok('createAuthorization', { params: { slug: 'mira-okafor' }, body: { grantee: creator.kp!.publicKey, scope: 'TOKEN_ASSOCIATION', mint: c.mint, expiresAt } });
    await mira.signAndSend(grant.unsigned);
    const rel = await mira.ok('setRelationship', { params: { slug: 'mira-okafor' }, body: { mint: c.mint, status: 'OFFICIAL_PARTNERSHIP', authorizationId: grant.authorizationId } });
    await mira.signAndSend(rel.unsigned);
    await app.ctx.indexer.catchUp();
    expect((await anon.ok('getCoin', { params: { mint: c.mint } })).relationship).toMatchObject({ status: 'OFFICIAL_PARTNERSHIP', official: true });
    offset += 120_000; // the grant lapses
    app.ctx.world.invalidate();
    // before any sweep runs the label is already EXPIRED and not official (derived from chain state)
    expect((await anon.ok('getCoin', { params: { mint: c.mint } })).relationship).toMatchObject({ status: 'EXPIRED', official: false });
    expect(await sweepExpired(app.ctx)).toBe(1);
    expect(await sweepExpired(app.ctx)).toBe(0);
    const d = await anon.ok('getCoin', { params: { mint: c.mint } });
    expect(d.relationshipHistory.at(-1)).toMatchObject({ previous: 'OFFICIAL_PARTNERSHIP', status: 'EXPIRED' });
    expect((await anon.ok('listCoins', { query: { relationship: 'EXPIRED', limit: 100 } })).items.some((x: any) => x.mint === c.mint)).toBe(true);
  });

  it('collaborations need the right authorities; moderation flags are read-model only', async () => {
    const tomas = new Client(app, keypairFromSeed('human:tomas-quill')); await tomas.signIn();
    const proposed = (await anon.ok('listCollaborations', { query: { humanId: 'mira-okafor' } })).find((x: any) => x.status === 'PROPOSED');
    expect(proposed.note).toContain('audio chapter');
    expect((await tomas.call('approveCollaboration', { params: { id: proposed.id } })).status).toBe(403); // proposer cannot approve for the other side
    const approve = await mira.ok('approveCollaboration', { params: { id: proposed.id } });
    await mira.signAndSend(approve.unsigned);
    await app.ctx.indexer.catchUp();
    expect((await anon.ok('listCollaborations', { query: { humanId: 'mira-okafor' } })).find((x: any) => x.id === proposed.id).status).toBe('ACTIVE');
    expect((await anon.ok('getEcosystem', { params: { humanId: 'mira-okafor' } })).collaborationCount).toBe(1);
    const again = await mira.ok('createCollaboration', { body: { humanSlugA: 'mira-okafor', humanSlugB: 'juno-brask', note: 'A scrapyard instrument build.' } });
    expect(again.unsigned.tx.instructions[0].ix).toBe('ecosystem.propose_collaboration');
    expect((await tomas.call('createCollaboration', { body: { humanSlugA: 'mira-okafor', humanSlugB: 'juno-brask', note: 'x' } })).status).toBe(403);
    const revoke = await tomas.ok('revokeCollaboration', { params: { id: proposed.id } });
    await tomas.signAndSend(revoke.unsigned);
    await app.ctx.indexer.catchUp();
    const g = await anon.ok('getEcosystemGraph', { params: { humanId: 'mira-okafor' } });
    expect(g.edges.find((e: any) => e.id === `collab:${proposed.id}`)).toMatchObject({ status: 'REVOKED', lineStyle: 'revoked' });

    const c = coin('PLOT');
    const head = app.chain.headSeq;
    expect((await operator.ok('adminModerateCoin', { params: { mint: c.mint }, body: { action: 'HIDE', reason: 'Misleading description.' }, headers: idem() })).moderation).toBe('HIDDEN');
    expect(app.chain.headSeq).toBe(head); // no chain transaction for a read-model flag
    expect((await anon.ok('listCoins', { query: { limit: 100 } })).items.some((x: any) => x.mint === c.mint)).toBe(false);
    expect((await anon.ok('getCoin', { params: { mint: c.mint } })).moderation).toBe('HIDDEN');
    await operator.ok('adminModerateCoin', { params: { mint: c.mint }, body: { action: 'RESTORE', reason: 'Description corrected.' }, headers: idem() });
    const official = coin('GLITCH');
    const revoked = await operator.ok('adminModerateCoin', { params: { mint: official.mint }, body: { action: 'REVOKE_RELATIONSHIP', reason: 'Rights complaint upheld.' }, headers: idem() });
    expect(revoked.relationship).toMatchObject({ status: 'REVOKED', official: false });
    expect((await app.chain.getRelationship(official.mint))!.status).toBe('REVOKED');
    const report = (await operator.ok('adminListReports', { query: { status: 'OPEN' } }))[0];
    expect((await operator.ok('adminResolveReport', { params: { id: report.id }, body: { status: 'RESOLVED', resolution: 'Handled in the flow test.' } })).status).toBe('RESOLVED');
    expect((await operator.call('adminResolveReport', { params: { id: report.id }, body: { status: 'DISMISSED', resolution: 'Second decision.' } })).status).toBe(409);
  });
});

describe('rewards: accrual -> claim -> duplicate rejected -> ledger reconciles', () => {
  it('creator claims accrued fees from on-chain entitlement exactly once', async () => {
    const creator = new Client(app, keypairFromSeed('demo:creator'));
    const w = creator.kp!.publicKey;
    const loop = coin('LOOP');
    // accrue: a trade on the creator's coin pays the CREATOR share in the human token
    const before = await anon.ok('getRewards', { params: { wallet: w } });
    const t = await funded(app, 'flow:rewards-trader');
    const q = await t.ok('tradeQuote', { body: { inputMint: NATIVE_MINT, outputMint: loop.mint, amount: '30000000', side: 'buy', slippageBps: 500 } });
    const sig = await t.signAndSend(await t.ok('tradeTransaction', { body: { quoteId: q.quoteId, wallet: t.kp!.publicKey } }));
    const v = await t.ok('tradeVerify', { body: { signature: sig } });
    const coinLegFee = BigInt(v.trade.legs[1].fee);
    const creatorShare = (coinLegFee * 4000n) / 10000n;
    const mint = loop.human.mint!;
    const view = await anon.ok('getRewards', { params: { wallet: w } });
    const bal = (r: any) => r.balances.find((b: any) => b.mint === mint);
    expect(BigInt(bal(view).accrued) - BigInt(bal(before).accrued)).toBe(creatorShare);
    expect(view.reconciliation.status).toBe('MATCHED');
    // entitlement shown is the chain's
    const chainBal = (await app.chain.getClaimable(w)).find((b) => b.mint === mint)!;
    expect(bal(view)).toMatchObject({ accrued: chainBal.accrued.toString(), claimed: chainBal.claimed.toString(), claimable: chainBal.claimable.toString() });
    expect(BigInt(view.totalClaimableLamportsEquivalent)).toBeGreaterThan(0n);

    const held = await app.chain.getTokenBalance(w, mint);
    const claim = await anon.ok('rewardClaimTransaction', { body: { wallet: w, mint } });
    expect(claim.tx.instructions[0]).toMatchObject({ ix: 'rewards.claim', args: { mint } });
    expect(claim.simulation.ok).toBe(true);
    const claimSig = await creator.signAndSend(claim);
    await app.ctx.indexer.catchUp();
    expect(await app.chain.getTokenBalance(w, mint)).toBe(held + chainBal.claimable); // cannot exceed accrued
    // duplicate claim: the API refuses to build, and a replay of the signed claim cannot land
    const dup = await anon.call('rewardClaimTransaction', { body: { wallet: w, mint } });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.chainCode).toBe('NOTHING_TO_CLAIM');
    const replay = await creator.call('rpcSend', { body: signTx(claim.tx, creator.kp!) });
    expect(replay.body.error.details.chainCode).toBe('DUPLICATE_TRANSACTION');
    const st = await anon.ok('rpcStatus');
    const second = await creator.ok('rpcSend', { body: signTx({ ...claim.tx, recentBlockhash: st.blockhash, instructions: [...claim.tx.instructions, { ix: 'system.transfer', args: { to: t.kp!.publicKey, lamports: '1' } }] }, creator.kp!) });
    expect((await anon.ok('rpcSignature', { params: { signature: second.signature } })).error.code).toBe('NOTHING_TO_CLAIM');
    await app.ctx.indexer.catchUp();

    const after = await anon.ok('getRewards', { params: { wallet: w } });
    expect(bal(after)).toMatchObject({ claimable: '0', claimed: chainBal.accrued.toString() });
    expect(after.reconciliation).toMatchObject({ status: 'MATCHED', variance: [] });
    const history = await anon.ok('getRewardHistory', { params: { wallet: w }, query: { limit: 100 } });
    const claims = history.items.filter((e: any) => e.type === 'CLAIM');
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ signature: claimSig, amount: chainBal.claimable.toString(), mint });
    const accrued = history.items.filter((e: any) => e.type === 'ACCRUAL' && e.mint === mint).reduce((s: bigint, e: any) => s + BigInt(e.amount), 0n);
    if (history.nextCursor === null) expect(accrued).toBe(chainBal.accrued);
    expect(history.items.find((e: any) => e.signature === sig)).toMatchObject({ role: 'CREATOR', amount: creatorShare.toString(), pool: loop.market.poolAddress, feeConfigVersion: 1 });
  });

  it('the human vault is claimable only by the verified authority; the global reconciliation matches the chain', async () => {
    const mint = human('mira-okafor').mint!;
    const stranger = keypairFromSeed('flow:stranger4').publicKey;
    expect((await anon.call('rewardClaimTransaction', { body: { wallet: stranger, mint: NATIVE_MINT, humanSlug: 'mira-okafor' } })).status).toBe(403);
    const view = await anon.ok('getRewards', { params: { wallet: mira.kp!.publicKey } });
    expect(view.humanVaults).toHaveLength(1);
    expect(view.humanVaults[0]).toMatchObject({ canClaim: true, human: { slug: 'mira-okafor' } });
    expect(view.humanVaults[0].balances.map((b: any) => b.mint).sort()).toEqual([NATIVE_MINT, mint].sort());
    const claim = await anon.ok('rewardClaimTransaction', { body: { wallet: mira.kp!.publicKey, mint: NATIVE_MINT, humanSlug: 'mira-okafor' } });
    expect(claim.tx.instructions[0].ix).toBe('rewards.claim_human');
    await mira.signAndSend(claim);
    await app.ctx.indexer.catchUp();
    expect((await app.chain.getHumanVault('mira-okafor')).find((b) => b.mint === NATIVE_MINT)!.claimable).toBe(0n);
    // an unclaimed profile's vault accrues but nobody can claim it
    expect((await app.chain.getHumanVault('kenji-arlo')).some((b) => b.accrued > 0n)).toBe(true);
    const global = await app.ctx.rewards.reconcileAll();
    expect(global).toMatchObject({ status: 'MATCHED', variance: [] });
    expect((await anon.ok('opsStatus')).rewards.status).toBe('MATCHED');
    const dist = await anon.ok('getDistribution', { params: { marketId: coin('LOOP').market.poolAddress } });
    expect(dist.recipients.map((r: any) => r.bps).reduce((a: number, b: number) => a + b, 0)).toBe(10000);
    expect(dist.postGraduation.recipients.map((r: any) => r.bps).reduce((a: number, b: number) => a + b, 0)).toBe(10000);
    expect(dist.recipients.map((r: any) => r.role)).toEqual(['CREATOR', 'HUMAN', 'PROTOCOL']);
    expect(dist.postGraduation).toMatchObject({ feeBps: 25 });
    expect((await anon.ok('getDistribution', { params: { marketId: coin('LOOP').mint } })).pool).toBe(dist.pool); // base mint fallback
    expect(app.chain.audit()).toEqual([]);
  });
});

describe('indexer', () => {
  const dump = async () => {
    const out: Record<string, unknown> = {};
    const order: Record<string, string> = {
      human_authorizations: 'id', tokens: 'mint', markets: 'pool_address', coins: 'mint', coin_metadata: 'mint', launch_configs: 'mint', trades: 'id', trade_legs: 'trade_id, leg_index',
      candles: 'mint, interval, denom, t', relationship_events: 'mint, at, status', ecosystem_edges: 'id', collaborations: 'id', activity: 'id', reward_configs: 'id', reward_ledger: 'id',
      quarantined_events: 'signature, event_index',
    };
    for (const [t, by] of Object.entries(order)) {
      const cols = t === 'relationship_events' ? 'mint, human_key, at, slot, signature, previous, status, authorization_id, set_by, source' : '*';
      out[t] = await rows(app.ctx.db, sql.raw(`SELECT ${cols} FROM ${t} ORDER BY ${by}`));
    }
    out.humans = await rows(app.ctx.db, sql.raw('SELECT id, identity_status, authority, registry_version, metadata_hash, mint, verified_at, updated_slot FROM humans ORDER BY id'));
    out.identities = await rows(app.ctx.db, sql.raw('SELECT signature, instruction_index, event_type, seq, slot, payload_hash, parser_version FROM indexed_events ORDER BY seq, instruction_index'));
    return JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  };

  it('replaying from cursor 0 over existing identities changes nothing (idempotent)', async () => {
    await app.ctx.indexer.catchUp();
    const before = await dump();
    const cursor = app.ctx.indexer.cursor;
    await app.ctx.indexer.rewind();
    expect(app.ctx.indexer.lag()).toBe(app.chain.headSeq);
    await app.ctx.indexer.catchUp();
    expect(app.ctx.indexer.cursor).toBe(cursor);
    expect(await dump()).toBe(before);
  });

  it('wiping the read models and replaying the ledger rebuilds an identical state', async () => {
    const before = await dump();
    const overviewBefore = await anon.ok('overview');
    await app.ctx.indexer.rebuild();
    const [{ n }] = await rows<{ n: string }>(app.ctx.db, sql`SELECT count(*)::text AS n FROM trades`) as [{ n: string }];
    expect(Number(n)).toBeGreaterThan(100);
    await sweepExpired(app.ctx); // derived EXPIRED transitions are re-derived deterministically
    expect(await dump()).toBe(before);
    expect(READ_MODEL_TABLES.length).toBeGreaterThan(5);
    app.ctx.world.invalidate();
    const overviewAfter = await anon.ok('overview');
    const key = (o: any) => o.trendingCoins.map((c: any) => [c.mint, c.market.priceLamportsX18, c.relationship.status]);
    expect(key(overviewAfter)).toEqual(key(overviewBefore));
    expect((await app.ctx.rewards.reconcileAll()).status).toBe('MATCHED');
    const status = await anon.ok('opsStatus');
    expect(status.indexer).toMatchObject({ lag: 0, quarantined: 0, cursor: app.chain.headSeq, headSeq: app.chain.headSeq });
    expect(status.indexer.parserVersion).toMatch(/^kintra-indexer-/);
  });

  it('quarantines unknown and malformed events instead of dropping them, and keeps indexing', async () => {
    const real = app.ctx.chain.getTransactionsAfter.bind(app.ctx.chain);
    const t = await funded(app, 'flow:quarantine');
    const st = await anon.ok('rpcStatus');
    const sent = await t.ok('rpcSend', { body: signTx({ version: 1, cluster: 'kintra-localnet', feePayer: t.kp!.publicKey, recentBlockhash: st.blockhash, instructions: [{ ix: 'dbc.swap_route', args: { legs: [{ pool: human('dax-renner').market!.poolAddress, side: 'buy' }], amountIn: '1000000', minAmountOut: '0' } }] }, t.kp!) });
    await app.ctx.indexer.catchUp();
    // replay the last transaction with a foreign event and a corrupted swap appended (new identities)
    (app.ctx.chain as any).getTransactionsAfter = async (cursor: number, limit: number) => {
      const txs = await real(cursor, limit);
      for (const x of txs) if (x.signature === sent.signature) (x.events as any[]).push({ type: 'FutureEvent', foo: 1n }, { type: 'Swap', pool: 'missing-pool', amountIn: 'NaN' });
      return txs;
    };
    try {
      const tradesBefore = await rows(app.ctx.db, sql`SELECT count(*)::text AS n FROM trades`);
      await app.ctx.indexer.rewind();
      await app.ctx.indexer.catchUp();
      const q = await rows<{ reason: string; payload: any }>(app.ctx.db, sql`SELECT reason, payload FROM quarantined_events ORDER BY event_index`);
      expect(q).toHaveLength(2);
      expect(q[0]!.reason).toMatch(/unknown event type/);
      expect(q[0]!.payload).toMatchObject({ type: 'FutureEvent', foo: '1' });
      expect((await anon.ok('opsStatus')).indexer.quarantined).toBe(2);
      expect(await rows(app.ctx.db, sql`SELECT count(*)::text AS n FROM trades`)).toEqual(tradesBefore);
      expect(app.ctx.indexer.cursor).toBe(app.chain.headSeq);
    } finally { (app.ctx.chain as any).getTransactionsAfter = real; }
  });
});

describe('cluster gating', () => {
  it('trading endpoints refuse on clusters outside TRADING_ENABLED_CLUSTERS; dev tools 404; the simulator cannot boot', async () => {
    const { createSimChain } = await import('@kintra/chain-sim');
    const op = keypairFromSeed('gate:operator');
    const { base58 } = await import('@kintra/shared');
    const config = loadConfig({ KINTRA_CLUSTER: 'devnet', SESSION_SECRET: 's'.repeat(40), OPERATOR_SECRET_KEY: base58.encode(op.secretKey), ADMIN_WALLETS: op.publicKey, LOG_LEVEL: 'silent', RATE_LIMIT_DISABLED: 'true' });
    expect(() => createLocalChain(config)).toThrow();
    expect(() => loadConfig({ KINTRA_CLUSTER: 'devnet', SESSION_SECRET: 's'.repeat(40), OPERATOR_SECRET_KEY: base58.encode(op.secretKey), ADMIN_WALLETS: op.publicKey, ENABLE_DEV_TOOLS: 'true' })).toThrow();
    expect(() => loadConfig({ KINTRA_CLUSTER: 'devnet', SESSION_SECRET: 's'.repeat(40), OPERATOR_SECRET_KEY: base58.encode(op.secretKey), ADMIN_WALLETS: op.publicKey, ENABLE_ACTIVITY_SIM: 'true' })).toThrow();
    // a stand-in adapter for a non-local cluster (tests only) to exercise the API-side gates
    const devnet = await buildApp({ chain: createSimChain({ cluster: 'devnet', operator: op }), config });
    try {
      const c = new Client(devnet as any, keypairFromSeed('gate:user'));
      const mintA = keypairFromSeed('gate:mint').publicKey;
      const q = await c.call('tradeQuote', { body: { inputMint: NATIVE_MINT, outputMint: mintA, amount: '1000', side: 'buy', slippageBps: 100 } });
      expect(q.status).toBe(403);
      expect(q.body.error.code).toBe('TRADING_DISABLED');
      expect((await c.call('tradeTransaction', { body: { quoteId: 'q_x', wallet: c.kp!.publicKey } })).body.error.code).toBe('TRADING_DISABLED');
      const st = await c.ok('rpcStatus');
      expect(st).toMatchObject({ cluster: 'devnet', tradingEnabled: false, faucetEnabled: false });
      const swap = signTx({ version: 1, cluster: 'devnet', feePayer: c.kp!.publicKey, recentBlockhash: st.blockhash, instructions: [{ ix: 'dbc.swap_route', args: { legs: [{ pool: mintA, side: 'buy' }], amountIn: '1', minAmountOut: '0' } }] }, c.kp!);
      expect((await c.call('rpcSend', { body: swap })).body.error.code).toBe('TRADING_DISABLED');
      const drip = signTx({ version: 1, cluster: 'devnet', feePayer: c.kp!.publicKey, recentBlockhash: st.blockhash, instructions: [{ ix: 'faucet.airdrop', args: { lamports: '1' } }] }, c.kp!);
      expect((await c.call('rpcSend', { body: drip })).body.error.code).toBe('FEATURE_DISABLED');
      await c.signIn();
      expect(c.cookie).not.toBeNull();
      expect((await c.call('devOperatorSession')).status).toBe(404);
      expect((await c.ok('opsStatus')).simulatedActivity).toBe(false);
    } finally { await devnet.close(); }
  });
});
