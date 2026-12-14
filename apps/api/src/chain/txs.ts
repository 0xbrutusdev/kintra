/**
 * Transaction helpers shared by every flow that hands a wallet something to sign, and by the
 * operator-signed sends. Nothing here knows about the simulator — only `ChainAdapter`.
 */
import {
  NATIVE_MINT, SOL_DECIMALS, base64, classifyFailure, describeInstruction, signTx, txSignBytes,
  type BalanceDelta, type ConfirmedTransaction, type Instruction, type SimTransaction, type SimulationResult, type SimulationView,
  type TxError, type UnsignedTx,
} from '@kintra/shared';
import type { AppContext } from '../context';
import { ApiError, chainErrorToApi, withChain } from '../errors';

type DeltaView = SimulationView['balanceDeltas'][number];

/** Symbol/decimals lookup for balance-delta views: read model first, chain as fallback. */
export async function tokenMeta(ctx: AppContext, mint: string): Promise<{ symbol: string; decimals: number; name: string }> {
  if (mint === NATIVE_MINT) return { symbol: 'SOL', decimals: SOL_DECIMALS, name: 'SOL' };
  const t = ctx.indexer.token(mint);
  if (t) return { symbol: t.symbol, decimals: t.decimals, name: t.name };
  const m = await ctx.chain.getMint(mint);
  return m ? { symbol: m.symbol, decimals: m.decimals, name: m.name } : { symbol: 'UNKNOWN', decimals: 0, name: 'Unknown' };
}

export async function deltaViews(ctx: AppContext, deltas: BalanceDelta[]): Promise<DeltaView[]> {
  const out: DeltaView[] = [];
  for (const d of deltas) {
    const m = await tokenMeta(ctx, d.mint);
    out.push({ owner: d.owner, mint: d.mint, symbol: m.symbol, decimals: m.decimals, delta: d.delta.toString() });
  }
  return out;
}

export function txErrorView(e: TxError | null) {
  return e ? { code: e.code, message: e.message, failureClass: classifyFailure(e.code), instructionIndex: e.instructionIndex } : null;
}

export async function simulationView(ctx: AppContext, sim: SimulationResult): Promise<SimulationView> {
  if (!sim.ok && sim.error) ctx.metrics.recordSimulationFailure(sim.error.code);
  return {
    ok: sim.ok,
    error: txErrorView(sim.error),
    balanceDeltas: await deltaViews(ctx, sim.balanceDeltas),
    logs: sim.logs,
    feeLamports: sim.feeLamports.toString(),
    slot: sim.slot,
  };
}

/** Build, simulate and describe an unsigned transaction for `feePayer` to sign. */
export async function buildUnsigned(ctx: AppContext, feePayer: string, instructions: Instruction[]): Promise<UnsignedTx> {
  return withChain(async () => {
    const { blockhash, lastValidSlot } = await ctx.chain.getLatestBlockhash();
    const tx: SimTransaction = { version: 1, cluster: ctx.config.cluster, feePayer, recentBlockhash: blockhash, instructions };
    const sim = await ctx.chain.simulate(tx);
    return {
      tx,
      signBytesBase64: base64.encode(txSignBytes(tx)),
      summary: instructions.map(describeInstruction),
      lastValidSlot,
      simulation: await simulationView(ctx, sim),
    };
  });
}

/**
 * Sign and submit with the operator key (the only server-held key), then wait for the
 * indexer so the caller reads its own write. A transaction that lands but fails is an error.
 */
export async function operatorSend(ctx: AppContext, instructions: Instruction[]): Promise<ConfirmedTransaction> {
  return withChain(async () => {
    const { blockhash } = await ctx.chain.getLatestBlockhash();
    const tx: SimTransaction = { version: 1, cluster: ctx.config.cluster, feePayer: ctx.config.operator.publicKey, recentBlockhash: blockhash, instructions };
    const { signature, slot } = await ctx.chain.send(signTx(tx, ctx.config.operator));
    const confirmed = await ctx.chain.getTransaction(signature);
    if (!confirmed) throw new ApiError('TRANSACTION_NOT_FOUND', 'operator transaction was not found after submission');
    ctx.log.info({ signature, slot, status: confirmed.status, instructions: instructions.map((i) => i.ix) }, 'operator transaction');
    await ctx.indexer.waitFor(confirmed.seq);
    if (confirmed.status === 'failed' && confirmed.error) throw chainErrorToApi(confirmed.error.code, confirmed.error.message);
    return confirmed;
  });
}

/** Program-owned accounts that are not "holders" (derivations mirror the cluster's PDAs). */
import { deriveAddress } from '@kintra/shared';
export const SYSTEM_ACCOUNTS: ReadonlySet<string> = new Set([deriveAddress('reward-vault'), deriveAddress('fee-sink'), deriveAddress('protocol-vault')]);
