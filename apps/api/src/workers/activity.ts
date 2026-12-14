/**
 * LOCALNET activity simulator: a few bot wallets trade every 1–3 s through the SAME path a
 * user takes — quote -> transaction (re-quote + simulate) -> sign -> send -> verify — so the
 * UI is alive. Reported as `simulatedActivity: true` in /status. Cannot run off localnet.
 */
import { NATIVE_MINT, signTx } from '@kintra/shared';
import { assertSimAllowed } from '../config';
import type { AppContext } from '../context';
import { ApiError } from '../errors';
import { BOT_COUNT, botKeypair } from '../seed/seed';
import { verifyTrade } from '../services/views';

export function startActivitySimulator(ctx: AppContext): () => void {
  assertSimAllowed(ctx.config);
  if (!ctx.config.enableActivitySim) return () => undefined;
  const bots = Array.from({ length: BOT_COUNT }, (_, i) => botKeypair(i));
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  ctx.simulatedActivity = true;

  const once = async () => {
    const pools = ctx.indexer.allPools().filter((p) => !p.paused);
    if (pools.length === 0) return;
    const bot = bots[Math.floor(Math.random() * bots.length)]!;
    const pool = pools[Math.floor(Math.random() * pools.length)]!;
    const held = await ctx.chain.getTokenBalance(bot.publicKey, pool.baseMint);
    const sell = held > 1_000_000n && Math.random() < 0.47;
    let amount: bigint;
    if (sell) amount = (held * BigInt(5 + Math.floor(Math.random() * 35))) / 100n;
    else {
      const sol = pool.kind === 'HUMAN' ? 0.01 * 30 ** Math.random() : 0.0004 * 25 ** Math.random();
      amount = BigInt(Math.floor(sol * 1e9));
      if ((await ctx.chain.getBalance(bot.publicKey)) < amount + 10_000_000n) {
        const { blockhash } = await ctx.chain.getLatestBlockhash();
        await ctx.chain.send(signTx({ version: 1, cluster: ctx.config.cluster, feePayer: bot.publicKey, recentBlockhash: blockhash, instructions: [{ ix: 'faucet.airdrop', args: { lamports: '50000000000' } }] }, bot));
      }
    }
    const quote = await ctx.quotes.quote({ inputMint: sell ? pool.baseMint : NATIVE_MINT, outputMint: sell ? NATIVE_MINT : pool.baseMint, amount: amount.toString(), side: sell ? 'sell' : 'buy', slippageBps: 300 });
    const unsigned = await ctx.quotes.transaction(quote.quoteId, bot.publicKey);
    if (!unsigned.simulation.ok) return; // same rule as the UI: never sign a transaction whose simulation failed
    const { signature } = await ctx.chain.send(signTx(unsigned.tx, bot));
    await verifyTrade(ctx, signature);
  };

  const loop = async () => {
    if (stopped) return;
    try { await once(); } catch (e) {
      if (!(e instanceof ApiError)) ctx.log.debug({ err: e instanceof Error ? e.message : String(e) }, 'activity simulator tick failed');
    }
    if (!stopped) timer = setTimeout(loop, 1_000 + Math.random() * 2_000);
  };
  timer = setTimeout(loop, 3_000);
  return () => { stopped = true; ctx.simulatedActivity = false; if (timer) clearTimeout(timer); };
}
