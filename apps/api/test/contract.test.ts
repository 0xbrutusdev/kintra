/**
 * Contract tests against SEEDED data: every GET route in the shared route table must return a
 * payload that parses with its response schema; plus seed-content, OpenAPI, idempotency and
 * realtime-gateway checks.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  API_PREFIX, DEMO_PERSONAS, NATIVE_MINT, WS_PATH, keypairFromSeed, routes, zApiError, zMeta, zWsEvent,
  type CoinSummary, type HumanSummary, type RouteName,
} from '@kintra/shared';
import { Client, funded, idem, makeApp, type TestApp } from './helpers';

let app: TestApp;
let anon: Client;
let operator: Client;
let coins: CoinSummary[];
let humans: HumanSummary[];

beforeAll(async () => {
  app = await makeApp();
  anon = new Client(app);
  operator = new Client(app, keypairFromSeed('operator'));
  await operator.signIn();
  coins = (await anon.ok('listCoins', { query: { limit: 100 } })).items;
  humans = (await anon.ok('listHumans', { query: { limit: 100 } })).items;
});
afterAll(async () => { await app.close(); });

describe('route table contract', () => {
  it('every GET route returns a payload matching its response schema', async () => {
    const trade = (await anon.ok('listTrades', { query: { limit: 1 } })).items[0];
    const draft = await operator.ok('createLaunchDraft', { body: { input: { name: 'Draft' } } });
    const coin = coins.find((c) => c.symbol === 'LOOP')!;
    const params: Record<string, string> = {
      slug: 'mira-okafor', humanId: 'mira-okafor', mint: coin.mint, signature: trade.signature, wallet: keypairFromSeed('demo:trader').publicKey,
      id: draft.id, marketId: coin.market.poolAddress,
    };
    const queries: Partial<Record<RouteName, Record<string, unknown>>> = { search: { q: 'mi' } };
    const tested: string[] = [];
    for (const [name, def] of Object.entries(routes) as [RouteName, (typeof routes)[RouteName]][]) {
      if (def.method !== 'GET') continue;
      const client = def.auth === 'none' ? anon : operator;
      const r = await client.call(name, { params, query: queries[name] });
      expect(r.status, `${name}: ${JSON.stringify(r.body).slice(0, 600)}`).toBe(200);
      const parsed = def.response.safeParse(r.body.data);
      expect(parsed.success, `${name}: ${JSON.stringify(parsed.error?.issues.slice(0, 5))}`).toBe(true);
      expect(zMeta.safeParse(r.body.meta).success).toBe(true);
      expect(r.headers['x-request-id']).toBe(r.body.meta.requestId);
      tested.push(name);
    }
    expect(tested.length).toBeGreaterThanOrEqual(30);
  });

  it('serves candles in both denominations and every market by mint', async () => {
    const human = humans.find((h) => h.slug === 'mira-okafor')!;
    for (const mint of [human.mint!, coins[0]!.mint]) {
      for (const denom of ['SOL', 'QUOTE']) {
        const s = await anon.ok('getCandles', { params: { mint }, query: { interval: '1h', denom } });
        expect(s.candles.length).toBeGreaterThan(0);
        for (const c of s.candles) { expect(BigInt(c.h) >= BigInt(c.l)).toBe(true); expect(BigInt(c.h) >= BigInt(c.o) && BigInt(c.h) >= BigInt(c.c)).toBe(true); }
      }
      expect((await anon.ok('getMarket', { params: { mint } })).baseMint).toBe(mint);
    }
  });

  it('errors use the shared envelope, stable codes and a request id', async () => {
    const nf = await anon.call('getHuman', { params: { slug: 'nobody-here' } });
    expect(nf.status).toBe(404);
    expect(zApiError.parse(nf.body).error.code).toBe('NOT_FOUND');
    expect(nf.headers['x-request-id']).toBe(nf.body.error.requestId);
    const bad = await anon.call('listHumans', { query: { limit: 5000 } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    expect((await anon.call('getStudio')).body.error.code).toBe('UNAUTHENTICATED');
    const trader = new Client(app, keypairFromSeed('demo:trader'));
    await trader.signIn();
    expect((await trader.call('adminListClaims')).body.error.code).toBe('FORBIDDEN');
    const unknown = await app.server.inject({ method: 'GET', url: `${API_PREFIX}/nope` });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe('NOT_FOUND');
  });

  it('publishes OpenAPI generated from the route table, and /health', async () => {
    const doc = (await app.server.inject({ method: 'GET', url: `${API_PREFIX}/openapi.json` })).json();
    expect(doc.openapi).toBe('3.1.0');
    const ops = Object.values(doc.paths).flatMap((p: any) => Object.values(p)).map((o: any) => o.operationId);
    expect(ops.sort()).toEqual(Object.keys(routes).sort());
    expect(doc.paths[`${API_PREFIX}/humans/{slug}/claims`].post.parameters.some((p: any) => p.name === 'Idempotency-Key')).toBe(true);
    const health = (await app.server.inject({ method: 'GET', url: '/health' })).json();
    expect(health.status).toBe('ok');
  });
});

describe('seed content', () => {
  it('has ~12 fictional humans with the demo verified human and varied identity states', () => {
    expect(humans.length).toBe(12);
    expect(humans.every((h) => h.isFictional && h.market !== null)).toBe(true);
    const by = (s: string) => humans.filter((h) => h.identityStatus === s).length;
    expect(by('IDENTITY_VERIFIED')).toBeGreaterThanOrEqual(4);
    expect(by('UNCLAIMED')).toBeGreaterThanOrEqual(3);
    expect(by('REVIEW_PENDING')).toBe(1);
    expect(by('DISPUTED')).toBe(1);
    expect(new Set(humans.map((h) => h.category)).size).toBeGreaterThanOrEqual(8);
  });

  it('mira-okafor is verified with the demo authority; the creator persona holds a live grant', async () => {
    const mira = await anon.ok('getHuman', { params: { slug: 'mira-okafor' } });
    expect(mira.identityStatus).toBe('IDENTITY_VERIFIED');
    expect(mira.authority).toBe(keypairFromSeed('human:mira-okafor').publicKey);
    const creator = keypairFromSeed('demo:creator').publicKey;
    const grant = mira.authorizations.find((a: any) => a.grantee === creator && a.scope === 'TOKEN_ASSOCIATION');
    expect(grant?.status).toBe('ACTIVE');
    const onChain = await app.chain.getAuthorization(grant.id);
    expect(onChain?.revokedAt).toBeNull();
  });

  it('represents every relationship state; only live-authorized coins are official', async () => {
    const states = new Map<string, CoinSummary[]>();
    for (const c of coins) states.set(c.relationship.status, [...(states.get(c.relationship.status) ?? []), c]);
    for (const s of ['COMMUNITY_ASSOCIATED', 'AUTHORIZATION_PENDING', 'AUTHORIZED', 'OFFICIAL_PARTNERSHIP', 'REVOKED', 'EXPIRED']) expect(states.get(s)?.length ?? 0, s).toBeGreaterThanOrEqual(1);
    expect(coins.length).toBeGreaterThanOrEqual(20);
    expect(states.get('COMMUNITY_ASSOCIATED')!.length).toBeGreaterThan(coins.length / 2);
    for (const c of coins) {
      const shouldBeOfficial = c.relationship.status === 'AUTHORIZED' || c.relationship.status === 'OFFICIAL_PARTNERSHIP';
      expect(c.relationship.official, c.symbol).toBe(shouldBeOfficial);
      expect(c.relationship.disclosure.length).toBeGreaterThan(10);
      // cross-check with the chain's own effective status
      const rel = await app.chain.getRelationship(c.mint);
      if (c.relationship.status !== 'AUTHORIZATION_PENDING') expect(rel?.status, c.symbol).toBe(c.relationship.status);
      else expect(rel?.status).toBe('COMMUNITY_ASSOCIATED');
    }
    const revoked = await anon.ok('getCoin', { params: { mint: states.get('REVOKED')![0]!.mint } });
    expect(revoked.relationshipHistory.map((e: any) => e.status)).toEqual(['AUTHORIZED', 'REVOKED']);
    const expired = await anon.ok('getCoin', { params: { mint: states.get('EXPIRED')![0]!.mint } });
    expect(expired.relationshipHistory.map((e: any) => e.status)).toEqual(['AUTHORIZED', 'EXPIRED']);
  });

  it('has a graduated pool, collaborations in two states, open reports and funded personas', async () => {
    expect(coins.some((c) => c.market.status === 'GRADUATED' && c.market.feeBps === 25)).toBe(true);
    const collabs = await anon.ok('listCollaborations');
    expect(collabs.map((c: any) => c.status).sort()).toEqual(['ACTIVE', 'PROPOSED']);
    expect((await operator.ok('adminListReports', { query: { status: 'OPEN' } })).length).toBe(2);
    expect((await operator.ok('adminListClaims', { query: { status: 'SUBMITTED,IN_REVIEW,APPEALED' } })).length).toBe(2);
    for (const p of DEMO_PERSONAS) expect(await app.chain.getBalance(keypairFromSeed(p.seed).publicKey), p.id).toBeGreaterThan(0n);
    const trader = await anon.ok('getPortfolio', { params: { wallet: keypairFromSeed('demo:trader').publicKey } });
    expect(trader.holdings.length).toBeGreaterThanOrEqual(3);
    const sum = trader.holdings.reduce((s: bigint, h: any) => s + BigInt(h.valueLamports), BigInt(trader.lamports));
    expect(trader.totalValueLamports).toBe(sum.toString());
    const rewards = await anon.ok('getRewards', { params: { wallet: keypairFromSeed('demo:creator').publicKey } });
    expect(rewards.balances.some((b: any) => BigInt(b.claimable) > 0n)).toBe(true);
    expect(rewards.reconciliation.status).toBe('MATCHED');
    expect(app.chain.audit()).toEqual([]);
  });

  it('ecosystem graph: typed edges with line styles, revoked edges retained, metrics reconcile to trades', async () => {
    for (const slug of ['mira-okafor', 'ilse-varga', 'dax-renner']) {
      const g = await anon.ok('getEcosystemGraph', { params: { humanId: slug } });
      expect(g.nodes.filter((n: any) => n.root)).toHaveLength(1);
      for (const e of g.edges) {
        expect(['COIN_ASSOCIATION', 'COLLABORATION']).toContain(e.relationshipType);
        expect(['official', 'unofficial', 'pending', 'revoked']).toContain(e.lineStyle);
        expect(g.nodes.some((n: any) => n.id === e.source) && g.nodes.some((n: any) => n.id === e.target)).toBe(true);
      }
      if (slug === 'ilse-varga') {
        const revoked = g.edges.find((e: any) => e.status === 'REVOKED');
        expect(revoked).toMatchObject({ lineStyle: 'revoked' });
        expect(revoked.revokedAt).not.toBeNull();
      }
      if (slug === 'mira-okafor') expect(g.edges.map((e: any) => e.lineStyle).sort()).toEqual(['official', 'pending', 'pending', 'unofficial']);
      // volume reconciles to indexed trade legs of the human market + linked coin pools
      const pools = [humans.find((h) => h.slug === slug)!.market!.poolAddress, ...coins.filter((c) => c.human.slug === slug).map((c) => c.market.poolAddress)];
      const { rows } = await (app.ctx.dbHandle.db as any).execute(`SELECT coalesce(sum(volume_lamports), 0)::text AS v FROM trade_legs WHERE block_time > now() - interval '24 hours' AND pool IN (${pools.map((p) => `'${p}'`).join(',')})`);
      const diff = BigInt(g.metrics.volume24hLamports) - BigInt(rows[0].v);
      // the two windows are evaluated a few ms apart; allow nothing but trades at the 24h boundary to differ
      expect(diff >= 0n && diff * 100n <= BigInt(g.metrics.volume24hLamports)).toBe(true);
    }
  });

  it('attention: separate components, source attribution, simulated label, published model, history', async () => {
    const snap = await anon.ok('attentionHuman', { params: { humanId: 'mira-okafor' } });
    expect(snap.components.map((c: any) => c.key)).toEqual(['attention', 'momentum', 'community', 'market']);
    expect(snap.simulated).toBe(true);
    expect(snap.disclaimer).toMatch(/not predictions/);
    const att = snap.components[0];
    expect(att.sources.length).toBeGreaterThan(0);
    expect(att.sources.every((s: any) => s.provider.startsWith('sim:') && s.simulated && s.sourceTimestamp)).toBe(true);
    expect(snap.components[3].sources.every((s: any) => s.provider.startsWith('kintra:') && !s.simulated)).toBe(true);
    const model = await anon.ok('attentionModel');
    expect(model.version).toBe(snap.modelVersion);
    expect(model.formula).toContain('0.40·attention');
    expect(model.safeguards.length).toBeGreaterThan(2);
    const hist = await anon.ok('attentionHistory', { params: { humanId: 'mira-okafor' }, query: { window: '7d' } });
    expect(hist.points.length).toBeGreaterThan(100);
    const board = await anon.ok('attentionLeaderboard', { query: { sort: 'momentum' } });
    expect(board.rows).toHaveLength(12);
    expect(board.rows.every((r: any, i: number) => i === 0 || board.rows[i - 1].momentum >= r.momentum)).toBe(true);
    expect(board.rows.some((r: any) => r.coverage < 1)).toBe(true); // simulated sources occasionally miss
  });
});

describe('idempotency', () => {
  const body = { type: 'IMPERSONATION', humanSlug: 'kenji-arlo', details: 'This profile is being impersonated elsewhere.', contact: 'private@example.com' };
  it('requires a key, replays the stored response, and rejects key reuse with a different body', async () => {
    expect((await anon.call('createReport', { body })).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const key = idem();
    const first = await anon.call('createReport', { body, headers: key });
    expect(first.status).toBe(200);
    expect(JSON.stringify(first.body.data)).not.toContain('private@example.com'); // contact is never returned
    const replay = await anon.call('createReport', { body, headers: key });
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(first.body.data);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    const reused = await anon.call('createReport', { body: { ...body, details: 'A different report body altogether.' }, headers: key });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const all = await operator.ok('adminListReports');
    expect(all.filter((r: any) => r.humanSlug === 'kenji-arlo')).toHaveLength(1);
  });
});

describe('realtime gateway', () => {
  it('validates messages, fans out per channel with increasing cursors, and replays on reconnect', async () => {
    const address = await app.server.listen({ port: 0, host: '127.0.0.1' });
    const url = address.replace('http', 'ws') + WS_PATH;
    const open = (u: string) => new Promise<{ ws: WebSocket; msgs: any[] }>((resolve, reject) => {
      const ws = new WebSocket(u); const msgs: any[] = [];
      ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
      ws.on('open', () => resolve({ ws, msgs })); ws.on('error', reject);
    });
    const until = async (fn: () => boolean) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 25)); expect(fn()).toBe(true); };

    const a = await open(url);
    a.ws.send('not json');
    a.ws.send(JSON.stringify({ op: 'subscribe', channels: ['trades', 'bogus channel!'] }));
    a.ws.send(JSON.stringify({ op: 'ping' }));
    await until(() => a.msgs.some((m) => m.op === 'pong'));
    expect(a.msgs.filter((m) => m.op === 'error').length).toBeGreaterThanOrEqual(2);
    const sub = a.msgs.find((m) => m.op === 'subscribed');
    expect(sub.channels).toEqual(['trades']);

    // a real trade through the API produces trade + market events
    const t = await funded(app, 'ws-trader');
    const mira = humans.find((h) => h.slug === 'mira-okafor')!;
    const b = await open(url);
    b.ws.send(JSON.stringify({ op: 'subscribe', channels: [`coins:${mira.mint}`] }));
    await until(() => b.msgs.some((m) => m.op === 'subscribed'));
    const buy = async () => {
      const q = await t.ok('tradeQuote', { body: { inputMint: NATIVE_MINT, outputMint: mira.mint, amount: '50000000', side: 'buy', slippageBps: 200 } });
      const sig = await t.signAndSend(await t.ok('tradeTransaction', { body: { quoteId: q.quoteId, wallet: t.kp!.publicKey } }));
      await t.ok('tradeVerify', { body: { signature: sig } });
      return sig;
    };
    const sig1 = await buy();
    await until(() => a.msgs.some((m) => m.type === 'trade' && m.signature === sig1));
    await until(() => b.msgs.some((m) => m.type === 'market') && b.msgs.some((m) => m.type === 'trade'));
    const events = [...a.msgs, ...b.msgs].filter((m) => m.type);
    for (const e of events) expect(zWsEvent.safeParse(e).success, JSON.stringify(e).slice(0, 300)).toBe(true);
    const cursorsA = a.msgs.filter((m) => m.type).map((m) => m.cursor);
    expect([...cursorsA].sort((x, y) => x - y)).toEqual(cursorsA);
    expect(a.msgs.every((m) => !m.type || m.channel === 'trades')).toBe(true);

    // disconnect, miss an event, reconnect with the last cursor -> bounded replay
    const last = Math.max(...cursorsA);
    a.ws.close();
    const sig2 = await buy();
    const c = await open(url);
    c.ws.send(JSON.stringify({ op: 'subscribe', channels: ['trades'], cursor: last }));
    await until(() => c.msgs.some((m) => m.type === 'trade' && m.signature === sig2));
    expect(c.msgs.some((m) => m.signature === sig1)).toBe(false);
    expect(c.msgs.filter((m) => m.type).every((m) => m.cursor > last)).toBe(true);
    b.ws.close(); c.ws.close();
  });
});
