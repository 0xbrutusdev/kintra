import {
  ChainSendError,
  COIN_CURVE_PRESETS,
  LAMPORTS_PER_SOL,
  SLOT_MS,
  keypairFromSeed,
  mintAddress,
  poolAddress,
  signTx,
  type Cluster,
  type ConfirmedTransaction,
  type Instruction,
  type Keypair,
  type SimTransaction,
  type TxErrorCode,
} from '@kintra/shared';
import { createSimChain, type SimChain } from '../src';

export const T0 = 1_750_000_000_000;
export const SOL = LAMPORTS_PER_SOL;

export const STANDARD_CURVE = {
  virtualQuoteReserve: COIN_CURVE_PRESETS.standard.virtualQuoteReserve.toString(),
  graduationThreshold: COIN_CURVE_PRESETS.standard.graduationThreshold.toString(),
  feeBps: 100,
};

export interface World {
  chain: SimChain;
  operator: Keypair;
  clock: { t: number };
  now: () => number;
  /** advance the clock by n slots */
  tick(slots?: number): void;
  build(kp: Keypair, ixs: Instruction[]): Promise<SimTransaction>;
  /** sign + send; returns the ledger record (confirmed OR failed). Throws ChainSendError if it never lands. */
  send(kp: Keypair, ...ixs: Instruction[]): Promise<ConfirmedTransaction>;
  /** like send, but asserts the transaction confirmed */
  ok(kp: Keypair, ...ixs: Instruction[]): Promise<ConfirmedTransaction>;
  /** like send, but returns the error code whether the tx failed on-chain or never landed */
  code(kp: Keypair, ...ixs: Instruction[]): Promise<TxErrorCode | null>;
}

export function world(cluster: Cluster = 'kintra-localnet'): World {
  const clock = { t: T0 };
  const now = () => clock.t;
  const operator = keypairFromSeed('operator');
  const chain = createSimChain({ cluster, operator, now });
  const w: World = {
    chain,
    operator,
    clock,
    now,
    tick(slots = 1) {
      clock.t += slots * SLOT_MS;
    },
    async build(kp, ixs) {
      const { blockhash } = await w.chain.getLatestBlockhash();
      return { version: 1, cluster: w.chain.cluster, feePayer: kp.publicKey, recentBlockhash: blockhash, instructions: ixs };
    },
    async send(kp, ...ixs) {
      // every send gets its own slot, so identical instructions never collide on signature
      w.tick();
      const { signature } = await w.chain.send(signTx(await w.build(kp, ixs), kp));
      return (await w.chain.getTransaction(signature))!;
    },
    async ok(kp, ...ixs) {
      const t = await w.send(kp, ...ixs);
      if (t.status !== 'confirmed') throw new Error(`expected confirmed, got ${t.error?.code}: ${t.error?.message}`);
      return t;
    },
    async code(kp, ...ixs) {
      try {
        return (await w.send(kp, ...ixs)).error?.code ?? null;
      } catch (e) {
        if (e instanceof ChainSendError) return e.code;
        throw e;
      }
    },
  };
  return w;
}

export const airdrop = (sol: bigint | number): Instruction => ({ ix: 'faucet.airdrop', args: { lamports: (BigInt(sol) * SOL).toString() } });

export const swap = (legs: { pool: string; side: 'buy' | 'sell' }[], amountIn: bigint, minAmountOut = 0n): Instruction => ({
  ix: 'dbc.swap_route',
  args: { legs, amountIn: amountIn.toString(), minAmountOut: minAmountOut.toString() },
});

export interface Market {
  humanKey: string;
  authority: Keypair;
  mint: string;
  pool: string;
}

/** Operator creates a human, verifies it with a deterministic authority wallet and opens its market. */
export async function setupHuman(w: World, humanKey: string, salt: string): Promise<Market> {
  const authority = keypairFromSeed(`human:${humanKey}`);
  if ((await w.chain.getBalance(w.operator.publicKey)) === 0n) await w.ok(w.operator, airdrop(100));
  await w.ok(
    w.operator,
    { ix: 'registry.initialize_human', args: { humanKey, metadataHash: `hash-${humanKey}` } },
    { ix: 'registry.set_claim_state', args: { humanKey, identityStatus: 'IDENTITY_VERIFIED', authority: authority.publicKey } },
    { ix: 'dbc.create_human_pool', args: { humanKey, salt, name: `Human ${humanKey}`, symbol: 'HUM', uri: '' } },
  );
  await w.ok(authority, airdrop(10));
  const mint = mintAddress(w.operator.publicKey, salt);
  return { humanKey, authority, mint, pool: poolAddress(mint) };
}

export interface Coin {
  creator: Keypair;
  mint: string;
  pool: string;
}

export const coinPoolIx = (humanKey: string, salt: string, over: Partial<Extract<Instruction, { ix: 'dbc.create_coin_pool' }>['args']> = {}): Instruction => ({
  ix: 'dbc.create_coin_pool',
  args: { salt, name: `Coin ${salt}`, symbol: 'COIN', uri: '', humanKey, relationship: 'COMMUNITY_ASSOCIATED', authorizationId: null, curve: STANDARD_CURVE, ...over },
});

export async function setupCoin(w: World, m: Market, creator: Keypair, salt: string): Promise<Coin> {
  await w.ok(creator, coinPoolIx(m.humanKey, salt));
  const mint = mintAddress(creator.publicKey, salt);
  return { creator, mint, pool: poolAddress(mint) };
}

export async function funded(w: World, label: string, sol = 100): Promise<Keypair> {
  const kp = keypairFromSeed(label);
  await w.ok(kp, airdrop(sol));
  return kp;
}

/** Snapshot with the ledger and clock bookkeeping removed — "the accounts". */
export function accountsOf(chain: SimChain): Record<string, unknown> {
  const s = JSON.parse(chain.snapshot());
  delete s.ledger;
  delete s.lastSlot;
  delete s.lastBlockTime;
  return s;
}

/** `owner|mint` -> balance for every non-zero balance on the chain. */
export function balanceMap(chain: SimChain): Map<string, bigint> {
  const s = JSON.parse(chain.snapshot()) as { balances: [string, [string, { $n: string }][]][] };
  const out = new Map<string, bigint>();
  for (const [mint, owners] of s.balances) for (const [owner, v] of owners) if (v.$n !== '0') out.set(`${owner}|${mint}`, BigInt(v.$n));
  return out;
}

/** Non-zero differences between two balance maps, as sorted `owner|mint=delta` strings. */
export function balanceDiff(before: Map<string, bigint>, after: Map<string, bigint>): string[] {
  const out: string[] = [];
  for (const k of new Set([...before.keys(), ...after.keys()])) {
    const d = (after.get(k) ?? 0n) - (before.get(k) ?? 0n);
    if (d !== 0n) out.push(`${k}=${d}`);
  }
  return out.sort();
}

export const deltaStrings = (tx: Pick<ConfirmedTransaction, 'balanceDeltas'>): string[] => tx.balanceDeltas.map((d) => `${d.owner}|${d.mint}=${d.delta}`).sort();
