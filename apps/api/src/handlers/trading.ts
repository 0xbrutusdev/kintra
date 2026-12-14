/** Trading + RPC facade. The facade is a thin, validated pass-through to the ChainAdapter. */
import { ChainSendError, SLOT_MS, describeInstruction } from '@kintra/shared';
import { ApiError, chainErrorToApi, withChain } from '../errors';
import type { Handlers } from '../http/types';
import { deltaViews, simulationView, txErrorView } from '../chain/txs';
import { verifyTrade } from '../services/views';
import { iso } from '../util';

export const tradingHandlers: Pick<Handlers, 'tradeQuote' | 'tradeTransaction' | 'tradeVerify' | 'rpcStatus' | 'rpcSimulate' | 'rpcSend' | 'rpcSignature' | 'rpcAccounts'> = {
  async tradeQuote({ ctx, body }) { return ctx.quotes.quote(body); },
  async tradeTransaction({ ctx, body }) { return ctx.quotes.transaction(body.quoteId, body.wallet); },
  async tradeVerify({ ctx, body }) { return verifyTrade(ctx, body.signature); },

  async rpcStatus({ ctx }) {
    return withChain(async () => {
      const slot = await ctx.chain.getSlot();
      const { blockhash, lastValidSlot } = await ctx.chain.getLatestBlockhash();
      return {
        cluster: ctx.config.cluster, slot, blockhash, lastValidSlot, slotMs: SLOT_MS, tradingEnabled: ctx.config.tradingEnabled,
        faucetEnabled: ctx.config.faucetEnabled, operator: ctx.chain.operator,
      };
    });
  },

  async rpcSimulate({ ctx, body }) {
    if (body.tx.cluster !== ctx.config.cluster) throw new ApiError('VALIDATION_FAILED', `transaction is for ${body.tx.cluster}; this API serves ${ctx.config.cluster}`, { chainCode: 'WRONG_CLUSTER' });
    return simulationView(ctx, await withChain(() => ctx.chain.simulate(body.tx)));
  },

  async rpcSend({ ctx, body }) {
    const names = body.tx.instructions.map((i) => i.ix);
    if (!ctx.config.tradingEnabled && names.some((n) => n.startsWith('dbc.'))) throw new ApiError('TRADING_DISABLED', `trading is not enabled on cluster ${ctx.config.cluster}`);
    if (!ctx.config.faucetEnabled && names.includes('faucet.airdrop')) throw new ApiError('FEATURE_DISABLED', 'the faucet only exists on kintra-localnet');
    try {
      const res = await ctx.chain.send(body);
      ctx.log.info({ signature: res.signature, slot: res.slot, instructions: names }, 'transaction submitted');
      ctx.indexer.nudge();
      return res;
    } catch (e) {
      if (e instanceof ChainSendError) {
        ctx.metrics.recordSendFailure(e.code);
        throw chainErrorToApi(e.code, e.message);
      }
      ctx.metrics.recordSendFailure('CHAIN_UNAVAILABLE');
      throw new ApiError('CHAIN_UNAVAILABLE', 'the cluster could not be reached; nothing was sent', { chainCode: 'CHAIN_UNAVAILABLE' });
    }
  },

  async rpcSignature({ ctx, params }) {
    const signature = params.signature!;
    const tx = await withChain(() => ctx.chain.getTransaction(signature));
    if (!tx) return { signature, state: 'NOT_FOUND', slot: null, error: null, balanceDeltas: [], summary: [], blockTime: null };
    return {
      signature, state: tx.status === 'confirmed' ? 'CONFIRMED' : 'FAILED', slot: tx.slot, error: txErrorView(tx.error),
      balanceDeltas: await deltaViews(ctx, tx.balanceDeltas), summary: tx.tx.instructions.map(describeInstruction), blockTime: iso(tx.blockTime),
    };
  },

  async rpcAccounts({ ctx, params }) {
    const owner = params.wallet!;
    return withChain(async () => {
      const lamports = await ctx.chain.getBalance(owner);
      const tokens = [];
      for (const a of await ctx.chain.getTokenAccounts(owner)) {
        const m = ctx.indexer.token(a.mint) ?? await ctx.chain.getMint(a.mint);
        if (!m) continue;
        tokens.push({ mint: a.mint, symbol: m.symbol, name: m.name, decimals: m.decimals, amount: a.amount.toString(), kind: m.kind, humanSlug: m.humanKey });
      }
      return { wallet: owner, lamports: lamports.toString(), tokens };
    });
  },
};
