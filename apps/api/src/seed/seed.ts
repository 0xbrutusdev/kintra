/**
 * LOCALNET seed. Everything on-chain goes through real, signed transactions on the adapter
 * (with the chain clock moved through the past week), and the read models are then built by
 * the indexer from the ledger — the seed never writes a read model directly.
 * Off-chain rows it does write: fictional profile metadata, launch drafts (coin metadata),
 * claims (through the claim service), collaboration notes, an association request and reports.
 */
import {
  COIN_CURVE_PRESETS, DEMO_PERSONAS, DEMO_VERIFIED_HUMAN_SLUG, LAMPORTS_PER_SOL, NATIVE_MINT, humanAuthoritySeed, keypairFromSeed, mintAddress, poolAddress,
  randomId, signTx,
  type ConfirmedTransaction, type Instruction, type Keypair, type SimTransaction,
} from '@kintra/shared';
import { assertSimAllowed } from '../config';
import type { AppContext, IndexableChain } from '../context';
import { schema } from '../db/client';
import { decideClaim, submitClaim } from '../services/identity';
import { sweepExpired } from '../services/expiry';
import { rng, sha256Hex } from '../util';
import { SEED_COINS, SEED_COLLABORATIONS, SEED_HUMANS, SEED_REPORTS, type SeedCoin } from './data';

export type ClockedChain = IndexableChain & { setNow(fn: () => number): void };

export interface SeedOptions {
  /** number of historical bot trades (default 2600; tests use far fewer) */
  trades?: number;
  /** days of attention history to backfill */
  attentionDays?: number;
}

const WEEK = 7 * 86_400_000;
const SOL = LAMPORTS_PER_SOL;
export const BOT_COUNT = 14;
export const botKeypair = (i: number) => keypairFromSeed(`seed:bot:${i}`);
const saltOf = (label: string) => sha256Hex(`seed-salt:${label}`).slice(0, 16);

export async function isSeeded(ctx: AppContext): Promise<boolean> {
  const [h] = await ctx.db.select({ id: schema.humans.id }).from(schema.humans).limit(1);
  return !!h;
}

export async function seed(ctx: AppContext, chain: ClockedChain, opts: SeedOptions = {}): Promise<{ transactions: number; ms: number }> {
  assertSimAllowed(ctx.config);
  const started = Date.now();
  const nTrades = opts.trades ?? 2600;
  const rand = rng('kintra-seed-v1');
  const end = ctx.clock();
  const t0 = end - WEEK;
  let t = t0;
  let sent = 0;
  ctx.seeding = true;
  chain.setNow(() => t);
  const { operator } = ctx.config;
  const log = ctx.log;

  const send = async (kp: Keypair, instructions: Instruction[], o: { allowFail?: boolean } = {}): Promise<ConfirmedTransaction> => {
    const { blockhash } = await chain.getLatestBlockhash();
    const tx: SimTransaction = { version: 1, cluster: ctx.config.cluster, feePayer: kp.publicKey, recentBlockhash: blockhash, instructions };
    const { signature } = await chain.send(signTx(tx, kp));
    sent++;
    const c = (await chain.getTransaction(signature))!;
    if (c.status === 'failed' && !o.allowFail) throw new Error(`seed transaction failed: ${instructions.map((i) => i.ix).join('+')}: ${c.error?.code} ${c.error?.message}`);
    return c;
  };
  const fund = (kp: Keypair, sol: bigint) => send(kp, [{ ix: 'faucet.airdrop', args: { lamports: (sol * SOL).toString() } }]);
  const at = (fraction: number) => { t = Math.max(t, Math.floor(t0 + WEEK * fraction)); };

  try {
    // ---------- profiles (off-chain metadata; all fictional) ----------
    await ctx.db.insert(schema.humans).values(SEED_HUMANS.map((h, i) => ({
      id: h.slug, slug: h.slug, displayName: h.name, category: h.category, bio: h.bio, isFictional: true, avatarSeed: h.slug,
      links: [{ label: 'Demo profile (fictional)', url: `https://example.com/${h.slug}` }], wikipediaArticle: null, createdAt: new Date(t0 - (SEED_HUMANS.length - i) * 3_600_000),
    }))).onConflictDoNothing();

    // ---------- registry + human markets (operator) ----------
    await fund(operator, 100n);
    for (const h of SEED_HUMANS) {
      t += 30_000;
      await send(operator, [
        { ix: 'registry.initialize_human', args: { humanKey: h.slug, metadataHash: sha256Hex(`${h.slug}|${h.name}|${h.bio}`) } },
        { ix: 'dbc.create_human_pool', args: { humanKey: h.slug, salt: saltOf(`human:${h.slug}`), name: h.name, symbol: h.symbol, uri: `kintra:human:${h.slug}` } },
      ]);
    }
    const humanMint = (slug: string) => mintAddress(operator.publicKey, saltOf(`human:${slug}`));

    // ---------- wallets ----------
    const personas = Object.fromEntries(DEMO_PERSONAS.map((p) => [p.id, keypairFromSeed(p.seed)])) as Record<string, Keypair>;
    const authority = (slug: string) => keypairFromSeed(humanAuthoritySeed(slug));
    const creators = new Map<string, Keypair>([['demo:creator', personas.creator!]]);
    for (let i = 1; i <= 6; i++) creators.set(`seed:creator:${i}`, keypairFromSeed(`seed:creator:${i}`));
    const bots = Array.from({ length: BOT_COUNT }, (_, i) => botKeypair(i));
    for (const kp of [personas.trader!, personas.creator!]) await fund(kp, 50n);
    for (const [k, kp] of creators) if (k !== 'demo:creator') await fund(kp, 10n);
    for (const b of bots) await fund(b, 100n);
    const withAuthority = SEED_HUMANS.filter((h) => h.identity === 'VERIFIED' || h.identity === 'DISPUTED');
    for (const h of withAuthority) await fund(authority(h.slug), h.slug === DEMO_VERIFIED_HUMAN_SLUG ? 50n : 5n);

    // ---------- identity claims (through the claim service -> operator-signed chain state) ----------
    const claimInput = (slug: string) => ({ evidenceCategory: 'SOCIAL_ACCOUNT_PROOF', evidenceRef: `demo-ticket:${slug}`, statement: 'Seeded demo claim for a fictional profile.', representative: false });
    for (const h of SEED_HUMANS) {
      t += 60_000;
      if (h.identity === 'VERIFIED' || h.identity === 'DISPUTED') {
        const c = await submitClaim(ctx, authority(h.slug).publicKey, h.slug, claimInput(h.slug));
        await decideClaim(ctx, operator.publicKey, c.id, 'START_REVIEW', 'Seed: evidence received, review started.');
        await decideClaim(ctx, operator.publicKey, c.id, 'APPROVE', 'Seed: control of the linked account was demonstrated.');
      } else if (h.identity === 'REVIEW_PENDING') {
        const c = await submitClaim(ctx, keypairFromSeed(`seed:claimant:${h.slug}`).publicKey, h.slug, { ...claimInput(h.slug), evidenceCategory: 'DOMAIN_PROOF', representative: true });
        await decideClaim(ctx, operator.publicKey, c.id, 'START_REVIEW', 'Seed: representative letter requested.');
      } else if (h.identity === 'CLAIM_REQUESTED') {
        await submitClaim(ctx, keypairFromSeed(`seed:claimant:${h.slug}`).publicKey, h.slug, { ...claimInput(h.slug), evidenceCategory: 'VIDEO_ATTESTATION' });
      }
    }

    // ---------- authorizations needed at launch ----------
    const authIds = new Map<string, string>();
    const grant = async (slug: string, grantee: string, mint: string | null, expiresAt: number | null, key: string) => {
      const id = `auth_seed_${sha256Hex(key).slice(0, 12)}`;
      await send(authority(slug), [{ ix: 'registry.authorize', args: { humanKey: slug, authorizationId: id, grantee, scope: 'TOKEN_ASSOCIATION', mint, expiresAt } }]);
      authIds.set(key, id);
      return id;
    };
    // demo:creator holds a LIVE, non-expiring TOKEN_ASSOCIATION grant from Mira Okafor (any token)
    await grant(DEMO_VERIFIED_HUMAN_SLUG, personas.creator!.publicKey, null, null, 'demo-creator');

    // ---------- coin launches (scheduled through the week) ----------
    const coinMint = new Map<string, string>();
    const launch = async (c: SeedCoin) => {
      const kp = creators.get(c.creator)!;
      const salt = saltOf(`coin:${c.symbol}`);
      const mint = mintAddress(kp.publicKey, salt);
      const curve = COIN_CURVE_PRESETS[c.preset];
      const launchedAuthorized = c.relationship === 'AUTHORIZED' || c.relationship === 'REVOKED' || c.relationship === 'EXPIRED';
      let authorizationId: string | null = null;
      if (launchedAuthorized) {
        authorizationId = c.creator === 'demo:creator' && c.human === DEMO_VERIFIED_HUMAN_SLUG ? authIds.get('demo-creator')!
          : await grant(c.human, kp.publicKey, mint, c.relationship === 'EXPIRED' ? Math.floor((t0 + WEEK * 0.45) / 1000) : null, `coin:${c.symbol}`);
      }
      const draftId = `drf_seed_${c.symbol.toLowerCase()}`;
      const input = {
        humanSlug: c.human, relationship: launchedAuthorized ? 'AUTHORIZED' : 'COMMUNITY_ASSOCIATED', authorizationId, name: c.name, symbol: c.symbol, description: c.description,
        imageSeed: c.symbol.toLowerCase(), links: [], curve: { virtualQuoteReserve: curve.virtualQuoteReserve.toString(), graduationThreshold: curve.graduationThreshold.toString(), feeBps: c.feeBps },
        initialBuyLamports: '0', slippageBps: 100, disclosureAccepted: true,
      };
      await ctx.db.insert(schema.launchDrafts).values({ id: draftId, wallet: kp.publicKey, input, salt, createdAt: new Date(t), updatedAt: new Date(t) }).onConflictDoNothing();
      await send(kp, [{
        ix: 'dbc.create_coin_pool',
        args: { salt, name: c.name, symbol: c.symbol, uri: `kintra:draft:${draftId}`, humanKey: c.human, relationship: launchedAuthorized ? 'AUTHORIZED' : 'COMMUNITY_ASSOCIATED', authorizationId, curve: input.curve },
      }]);
      coinMint.set(c.symbol, mint);
      markets.push({ mint, pool: poolAddress(mint), human: c.human, coin: true, weight: c.weight, pressure: 0.5 + (rand() - 0.5) * 0.1 });
    };

    // ---------- markets the bots trade ----------
    interface Mkt { mint: string; pool: string; human: string; coin: boolean; weight: number; pressure: number }
    const markets: Mkt[] = SEED_HUMANS.map((h) => ({ mint: humanMint(h.slug), pool: poolAddress(humanMint(h.slug)), human: h.slug, coin: false, weight: h.weight * 1.6, pressure: 0.55 }));
    const holdings = new Map<string, bigint>(); // `${bot}|${mint}` -> raw amount
    const track = (c: ConfirmedTransaction) => {
      for (const d of c.balanceDeltas) if (d.mint !== NATIVE_MINT) holdings.set(`${d.owner}|${d.mint}`, (holdings.get(`${d.owner}|${d.mint}`) ?? 0n) + d.delta);
    };
    const route = (m: Mkt, side: 'buy' | 'sell') => {
      const hp = poolAddress(humanMint(m.human));
      if (!m.coin) return [{ pool: m.pool, side }];
      return side === 'buy' ? [{ pool: hp, side }, { pool: m.pool, side }] : [{ pool: m.pool, side }, { pool: hp, side }];
    };
    const botTrade = async () => {
      const total = markets.reduce((s, m) => s + m.weight, 0);
      let x = rand() * total;
      const m = markets.find((mk) => (x -= mk.weight) <= 0) ?? markets[0]!;
      m.pressure = Math.min(0.68, Math.max(0.36, m.pressure + (rand() - 0.5) * 0.06)); // random-walk buy/sell pressure
      const bot = bots[Math.floor(rand() * bots.length)]!;
      const held = holdings.get(`${bot.publicKey}|${m.mint}`) ?? 0n;
      const sell = held > 1_000_000n && rand() > m.pressure;
      if (sell) {
        const pct = BigInt(10 + Math.floor(rand() * 60));
        track(await send(bot, [{ ix: 'dbc.swap_route', args: { legs: route(m, 'sell'), amountIn: ((held * pct) / 100n).toString(), minAmountOut: '0' } }], { allowFail: true }));
      } else {
        // log-uniform sizes: 0.0005–0.02 SOL for coins (their curves are small), 0.02–1.2 SOL for human tokens
        const size = m.coin ? 0.0005 * 40 ** rand() : 0.02 * 60 ** rand();
        const c = await send(bot, [{ ix: 'dbc.swap_route', args: { legs: route(m, 'buy'), amountIn: BigInt(Math.floor(size * 1e9)).toString(), minAmountOut: '0' } }], { allowFail: true });
        track(c);
        if (c.error?.code === 'INSUFFICIENT_FUNDS') await fund(bot, 100n);
      }
    };

    // ---------- scheduled scenario events ----------
    const coinBy = (s: string) => SEED_COINS.find((c) => c.symbol === s)!;
    const events: { at: number; run: () => Promise<unknown> }[] = SEED_COINS.map((c) => ({ at: c.at, run: () => launch(c) }));
    // OFFICIAL_PARTNERSHIP: authority grants a token-scoped authorization and declares the partnership in ONE transaction
    events.push({ at: 0.35, run: async () => {
      const c = coinBy('GLITCH'); const mint = coinMint.get('GLITCH')!; const id = `auth_seed_${sha256Hex('official:GLITCH').slice(0, 12)}`;
      await send(authority(c.human), [
        { ix: 'registry.authorize', args: { humanKey: c.human, authorizationId: id, grantee: creators.get(c.creator)!.publicKey, scope: 'TOKEN_ASSOCIATION', mint, expiresAt: null } },
        { ix: 'ecosystem.set_relationship', args: { mint, status: 'OFFICIAL_PARTNERSHIP', authorizationId: id } },
      ]);
    } });
    // REVOKED: the authority revokes the grant; the chain moves the relationship to REVOKED and keeps history
    events.push({ at: 0.6, run: () => send(authority(coinBy('CORE').human), [{ ix: 'registry.revoke_authorization', args: { humanKey: coinBy('CORE').human, authorizationId: authIds.get('coin:CORE')! } }]) });
    // a graduated pool: a whale completes the FRAME bonding curve
    events.push({ at: 0.5, run: async () => {
      const m = markets.find((x) => x.mint === coinMint.get('FRAME'))!;
      for (let i = 0; i < 60 && (await chain.getPool(m.pool))?.graduatedSlot === null; i++) { t += 45_000; track(await send(bots[i % bots.length]!, [{ ix: 'dbc.swap_route', args: { legs: route(m, 'buy'), amountIn: SOL.toString(), minAmountOut: '0' } }])); }
    } });
    for (const col of SEED_COLLABORATIONS) {
      events.push({ at: 0.3, run: async () => {
        const collabId = `col_seed_${sha256Hex(col.a + col.b).slice(0, 10)}`;
        await ctx.db.insert(schema.collaborationNotes).values({ collabId, note: col.note, createdBy: authority(col.a).publicKey }).onConflictDoNothing();
        await send(authority(col.a), [{ ix: 'ecosystem.propose_collaboration', args: { collabId, humanKeyA: col.a, humanKeyB: col.b, termsHash: sha256Hex(col.note) } }]);
        if (col.approve) { t += 3_600_000; await send(authority(col.b), [{ ix: 'ecosystem.approve_collaboration', args: { collabId } }]); }
      } });
    }
    // the disputed profile: verified first, then marked disputed by the operator
    events.push({ at: 0.7, run: async () => {
      const [claim] = await ctx.db.select().from(schema.humanClaims).where(sqlEq(schema.humanClaims.humanId, 'odette-marlow'));
      if (claim) await decideClaim(ctx, operator.publicKey, claim.id, 'MARK_DISPUTED', 'Seed: a second representative disputes control of this profile.');
    } });
    // demo trader positions
    events.push({ at: 0.9, run: async () => {
      for (const [sym, sol] of [['LOOP', 3n], ['GLITCH', 2n], ['FKT', 2n]] as const) {
        const m = markets.find((x) => x.mint === coinMint.get(sym))!;
        t += 120_000;
        await send(personas.trader!, [{ ix: 'dbc.swap_route', args: { legs: route(m, 'buy'), amountIn: (sol * SOL / 100n).toString(), minAmountOut: '0' } }]);
      }
      t += 120_000;
      await send(personas.trader!, [{ ix: 'dbc.swap_route', args: { legs: [{ pool: poolAddress(humanMint(DEMO_VERIFIED_HUMAN_SLUG)), side: 'buy' }], amountIn: (SOL * 2n).toString(), minAmountOut: '0' } }]);
    } });
    events.sort((a, b) => a.at - b.at);

    // ---------- the seeded week ----------
    const tradeStart = t0 + WEEK * 0.01;
    for (let i = 0; i < nTrades; i++) {
      const frac = 0.01 + (0.985 * (i + rand() * 0.9)) / nTrades;
      while (events.length && events[0]!.at <= frac) { at(events[0]!.at); await events.shift()!.run(); }
      t = Math.max(t + 1_000, Math.floor(tradeStart + (end - 60_000 - tradeStart) * ((i + rand() * 0.9) / nTrades)));
      if (t > end - 30_000) t = end - 30_000;
      await botTrade();
      if (i % 500 === 499) { await ctx.indexer.catchUp(); log.info({ trades: i + 1, of: nTrades }, 'seeding trade history'); }
    }
    while (events.length) { at(Math.min(events[0]!.at, 0.995)); await events.shift()!.run(); }

    // ---------- back to wall-clock time ----------
    t = Math.max(t, end - 5_000);
    chain.setNow(() => Math.max(Date.now(), t));
    await ctx.indexer.catchUp();

    // ---------- off-chain workflow rows ----------
    const street = coinBy('STREET');
    await ctx.db.insert(schema.associationRequests).values({
      id: 'req_seed_street', humanId: street.human, requesterWallet: creators.get(street.creator)!.publicKey, mint: coinMint.get('STREET')!, requestedStatus: 'AUTHORIZED',
      note: 'We run the street team and would like the token to be recognised. Happy to follow any conditions.', createdAt: new Date(end - 6 * 3_600_000),
    }).onConflictDoNothing();
    await ctx.db.insert(schema.reports).values(SEED_REPORTS.map((r, i) => ({
      id: `rpt_seed_${i}`, type: r.type, humanSlug: r.humanSlug, mint: r.symbol ? coinMint.get(r.symbol)! : null, reporterWallet: bots[i]!.publicKey, details: r.details,
      createdAt: new Date(end - (i + 2) * 5_400_000), updatedAt: new Date(end - (i + 2) * 5_400_000),
    }))).onConflictDoNothing();

    ctx.world.invalidate();
    await sweepExpired(ctx);
    await ctx.attention.backfill(opts.attentionDays ?? 30);
    await ctx.attention.runSnapshot();
    await ctx.rewards.reconcileAll();
  } finally {
    ctx.seeding = false;
    ctx.world.invalidate();
  }
  const ms = Date.now() - started;
  log.info({ transactions: sent, ms, reconciliation: ctx.rewards.last.status }, 'seed complete');
  return { transactions: sent, ms };
}

import { eq } from 'drizzle-orm';
const sqlEq = eq;
export { randomId };
