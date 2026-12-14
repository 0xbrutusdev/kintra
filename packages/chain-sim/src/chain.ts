/**
 * SimChain — a deterministic, single-process stand-in for a Solana cluster that implements the
 * `ChainAdapter` contract from @kintra/shared.
 */
import {
  BLOCKHASH_TTL_SLOTS,
  ChainSendError,
  NATIVE_MINT,
  NETWORK_FEE_LAMPORTS,
  SLOT_MS,
  deriveAddress,
  humanVaultAddress,
  poolAddress,
  verifyTx,
  zSignedTransaction,
  zSimTransaction,
  type AuthorizationAccount,
  type BalanceDelta,
  type ChainAdapter,
  type ChainEvent,
  type ClaimableBalance,
  type Cluster,
  type CollaborationAccount,
  type ConfirmedTransaction,
  type HumanAccount,
  type Keypair,
  type MintAccount,
  type PoolAccount,
  type RelationshipAccount,
  type SignatureStatus,
  type SignedTransaction,
  type SimTransaction,
  type SimulationResult,
  type TxError,
  type TxErrorCode,
} from '@kintra/shared';
import { Ctx, IxError, effectiveRelationshipStatus, executeInstruction } from './exec';
import { FEE_SINK_ADDRESS, Journal, REWARD_VAULT_ADDRESS, deserializeState, emptyState, serializeState, type State } from './state';

export interface SimChainOptions {
  /** default 'kintra-localnet' */
  cluster?: Cluster;
  /** signer for operator-only instructions; only `publicKey` is stored */
  operator: Keypair;
  /** unix ms clock; default Date.now */
  now?: () => number;
  /** unix ms of slot 0; default: the clock at creation. Ignored by restoreSimChain (the snapshot's value wins). */
  genesisTime?: number;
}

export interface SimChain extends ChainAdapter {
  /** Full state as JSON (bigints encoded as {"$n":"..."}). Deterministic for a given transaction history. */
  snapshot(): string;
  /** Swap the clock. Slots and block times never go backwards even if the new clock does. */
  setNow(fn: () => number): void;
  /** seq of the latest ledger entry (0 when empty) */
  readonly headSeq: number;
  /** Fires after each landed transaction (confirmed or failed). Returns an unsubscribe function. */
  onTransaction(cb: (tx: ConfirmedTransaction) => void): () => void;
  /** Checks the accounting invariants (conservation, pool solvency, reward vault). Empty array = healthy. */
  audit(): string[];
}

type Outcome =
  | { landed: false; error: TxError; logs: string[] }
  | { landed: true; error: TxError | null; events: ChainEvent[]; balanceDeltas: BalanceDelta[]; logs: string[] };

const BLOCKHASH_RE = /^bh(\d{1,15})-([1-9A-HJ-NP-Za-km-z]{12})$/;

class SimChainImpl implements SimChain {
  private listeners = new Set<(tx: ConfirmedTransaction) => void>();

  constructor(
    private st: State,
    private now: () => number,
  ) {}

  get cluster(): Cluster {
    return this.st.cluster;
  }

  get operator(): string {
    return this.st.operator;
  }

  get headSeq(): number {
    return this.st.ledger.length;
  }

  // ---------- clock ----------

  private readClock(): number {
    const t = this.now();
    if (!Number.isFinite(t)) throw new Error('chain-sim clock returned a non-finite time');
    return t;
  }

  /** Current slot; advances `lastSlot`, never decreases. */
  private currentSlot(): number {
    const s = Math.floor((this.readClock() - this.st.genesisTime) / SLOT_MS);
    if (s > this.st.lastSlot) this.st.lastSlot = s;
    return this.st.lastSlot;
  }

  private currentBlockTime(): number {
    return Math.max(Math.floor(this.readClock()), this.st.lastBlockTime);
  }

  setNow(fn: () => number): void {
    this.now = fn;
  }

  private blockhashAt(slot: number): string {
    return `bh${slot}-${deriveAddress('blockhash', this.st.cluster, String(this.st.genesisTime), String(slot)).slice(0, 12)}`;
  }

  private isBlockhashValid(blockhash: string, slot: number): boolean {
    const m = BLOCKHASH_RE.exec(blockhash);
    if (!m) return false;
    const issued = Number(m[1]);
    return issued <= slot && slot - issued <= BLOCKHASH_TTL_SLOTS && this.blockhashAt(issued) === blockhash;
  }

  async getSlot(): Promise<number> {
    return this.currentSlot();
  }

  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidSlot: number }> {
    const slot = this.currentSlot();
    return { blockhash: this.blockhashAt(slot), lastValidSlot: slot + BLOCKHASH_TTL_SLOTS };
  }

  // ---------- execution ----------

  /**
   * Charge the network fee and run every instruction against the journal.
   * `commit: false` rolls everything back (simulation); otherwise the journal is kept.
   */
  private execute(tx: SimTransaction, signature: string, slot: number, blockTime: number, commit: boolean): Outcome {
    const j = new Journal();
    const c = new Ctx(this.st, j, tx, signature, slot, blockTime);
    const notLanded = (code: TxErrorCode, message: string): Outcome => {
      j.rollbackTo(0);
      return { landed: false, error: { code, message, instructionIndex: null }, logs: [...c.logs, `Transaction rejected: ${code}: ${message}`] };
    };
    const chargeFee = () => c.move(tx.feePayer, FEE_SINK_ADDRESS, NATIVE_MINT, NETWORK_FEE_LAMPORTS);

    // A wallet with no lamports can still bootstrap itself: a transaction that starts with
    // faucet.airdrop pays the fee out of the airdrop. Such a transaction is all-or-nothing,
    // because rolling it back would leave nothing to pay the fee with.
    const deferFee = c.balance(tx.feePayer, NATIVE_MINT) < NETWORK_FEE_LAMPORTS;
    if (deferFee && tx.instructions[0]!.ix !== 'faucet.airdrop') {
      return notLanded('INSUFFICIENT_FUNDS', `fee payer cannot pay the ${NETWORK_FEE_LAMPORTS} lamport network fee`);
    }
    if (!deferFee) chargeFee();
    const feeMark = j.mark();
    const feeDeltas = [...c.deltas.values()].map((d) => ({ ...d }));

    let error: TxError | null = null;
    for (let i = 0; i < tx.instructions.length; i++) {
      try {
        executeInstruction(c, tx.instructions[i]!);
        if (deferFee && i === 0) chargeFee();
      } catch (e) {
        const code: TxErrorCode = e instanceof IxError ? e.code : 'PROGRAM_ERROR';
        const message = e instanceof Error ? e.message : String(e);
        if (deferFee) return notLanded('INSUFFICIENT_FUNDS', `fee payer cannot pay the network fee (instruction ${i} failed: ${code}: ${message})`);
        error = { code, message, instructionIndex: i };
        c.log(`Instruction ${i} failed: ${code}: ${message}`);
        break;
      }
    }

    let events = c.events;
    let balanceDeltas = [...c.deltas.values()];
    if (error) {
      j.rollbackTo(feeMark);
      events = [];
      balanceDeltas = feeDeltas;
      c.log('Transaction failed; all instruction effects rolled back (network fee kept)');
    } else {
      c.log('Transaction succeeded');
    }
    if (!commit) j.rollbackTo(0);
    return { landed: true, error, events, balanceDeltas: balanceDeltas.filter((d) => d.delta !== 0n), logs: c.logs };
  }

  async simulate(tx: SimTransaction): Promise<SimulationResult> {
    const slot = this.currentSlot();
    const rejected = (code: TxErrorCode, message: string): SimulationResult => ({
      ok: false,
      error: { code, message, instructionIndex: null },
      events: [],
      balanceDeltas: [],
      logs: [`Transaction rejected: ${code}: ${message}`],
      feeLamports: NETWORK_FEE_LAMPORTS,
      slot,
    });
    const parsed = zSimTransaction.safeParse(tx);
    if (!parsed.success) return rejected('PROGRAM_ERROR', `malformed transaction: ${parsed.error.message}`);
    if (parsed.data.cluster !== this.st.cluster) return rejected('WRONG_CLUSTER', `transaction is for ${parsed.data.cluster}, this cluster is ${this.st.cluster}`);
    if (!this.isBlockhashValid(parsed.data.recentBlockhash, slot)) return rejected('BLOCKHASH_EXPIRED', 'blockhash is unknown or expired');

    const out = this.execute(parsed.data, 'simulated', slot, this.currentBlockTime(), false);
    if (!out.landed) return { ...rejected(out.error.code, out.error.message), logs: out.logs };
    return { ok: out.error === null, error: out.error, events: out.events, balanceDeltas: out.balanceDeltas, logs: out.logs, feeLamports: NETWORK_FEE_LAMPORTS, slot };
  }

  async send(signed: SignedTransaction): Promise<{ signature: string; slot: number }> {
    const parsed = zSignedTransaction.safeParse(signed);
    if (!parsed.success) throw new ChainSendError('PROGRAM_ERROR', `malformed transaction: ${parsed.error.message}`);
    const { tx, signature } = parsed.data;
    if (tx.cluster !== this.st.cluster) throw new ChainSendError('WRONG_CLUSTER', `transaction is for ${tx.cluster}, this cluster is ${this.st.cluster}`);
    if (!verifyTx(tx, signature)) throw new ChainSendError('INVALID_SIGNATURE', 'signature does not match the transaction and fee payer');
    const slot = this.currentSlot();
    if (!this.isBlockhashValid(tx.recentBlockhash, slot)) throw new ChainSendError('BLOCKHASH_EXPIRED', 'blockhash is unknown or expired');
    if (this.st.signatures.has(signature)) throw new ChainSendError('DUPLICATE_TRANSACTION', 'this transaction has already been processed');

    const blockTime = this.currentBlockTime();
    const out = this.execute(tx, signature, slot, blockTime, true);
    if (!out.landed) throw new ChainSendError(out.error.code, out.error.message);

    const record: ConfirmedTransaction = {
      seq: this.st.ledger.length + 1,
      signature,
      slot,
      blockTime,
      feePayer: tx.feePayer,
      tx,
      status: out.error ? 'failed' : 'confirmed',
      error: out.error,
      events: out.events,
      balanceDeltas: out.balanceDeltas,
      logs: out.logs,
      feeLamports: NETWORK_FEE_LAMPORTS,
    };
    // Detach from live state objects and from the caller's input.
    const stored = structuredClone(record);
    this.st.ledger.push(stored);
    this.st.signatures.set(signature, this.st.ledger.length - 1);
    this.st.lastBlockTime = blockTime;

    for (const cb of [...this.listeners]) {
      try {
        cb(structuredClone(stored));
      } catch {
        // a faulty subscriber must not be able to break the ledger
      }
    }
    return { signature, slot };
  }

  onTransaction(cb: (tx: ConfirmedTransaction) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  // ---------- ledger reads ----------

  async getSignatureStatus(signature: string): Promise<SignatureStatus> {
    const i = this.st.signatures.get(signature);
    if (i === undefined) return { state: 'not_found' };
    const t = this.st.ledger[i]!;
    return t.status === 'failed' && t.error ? { state: 'failed', slot: t.slot, error: { ...t.error } } : { state: 'confirmed', slot: t.slot };
  }

  async getTransaction(signature: string): Promise<ConfirmedTransaction | null> {
    const i = this.st.signatures.get(signature);
    return i === undefined ? null : structuredClone(this.st.ledger[i]!);
  }

  async getTransactionsAfter(cursor: number, limit: number): Promise<ConfirmedTransaction[]> {
    const from = Math.max(0, Math.floor(cursor));
    const n = Math.max(0, Math.floor(limit));
    return this.st.ledger.slice(from, from + n).map((t) => structuredClone(t));
  }

  // ---------- balances ----------

  async getBalance(owner: string): Promise<bigint> {
    return this.st.balances.get(NATIVE_MINT)?.get(owner) ?? 0n;
  }

  async getTokenBalance(owner: string, mint: string): Promise<bigint> {
    return this.st.balances.get(mint)?.get(owner) ?? 0n;
  }

  async getTokenAccounts(owner: string): Promise<{ mint: string; amount: bigint }[]> {
    const out: { mint: string; amount: bigint }[] = [];
    for (const [mint, inner] of this.st.balances) {
      if (mint === NATIVE_MINT) continue;
      const amount = inner.get(owner) ?? 0n;
      if (amount > 0n) out.push({ mint, amount });
    }
    return out;
  }

  async getTokenHolders(mint: string, limit: number): Promise<{ holders: { owner: string; amount: bigint }[]; holderCount: number }> {
    const all = [...(this.st.balances.get(mint) ?? [])].filter(([, amount]) => amount > 0n).map(([owner, amount]) => ({ owner, amount }));
    all.sort((a, b) => (a.amount === b.amount ? (a.owner < b.owner ? -1 : 1) : a.amount > b.amount ? -1 : 1));
    return { holders: all.slice(0, Math.max(0, Math.floor(limit))), holderCount: all.length };
  }

  // ---------- accounts ----------

  async getMint(mint: string): Promise<MintAccount | null> {
    const m = this.st.mints.get(mint);
    return m ? { ...m } : null;
  }

  /** A pool-level pause is reported as status 'PAUSED'; `graduatedSlot` still tells the curve phase. */
  private viewPool(p: PoolAccount): PoolAccount {
    return this.st.paused.get(p.address) === true ? { ...p, status: 'PAUSED' } : { ...p };
  }

  async getPool(address: string): Promise<PoolAccount | null> {
    const p = this.st.pools.get(address);
    return p ? this.viewPool(p) : null;
  }

  async getPoolByMint(baseMint: string): Promise<PoolAccount | null> {
    return this.getPool(poolAddress(baseMint));
  }

  async listPools(): Promise<PoolAccount[]> {
    return [...this.st.pools.values()].map((p) => this.viewPool(p));
  }

  async getHuman(humanKey: string): Promise<HumanAccount | null> {
    const h = this.st.humans.get(humanKey);
    return h ? { ...h } : null;
  }

  async getAuthorization(authorizationId: string): Promise<AuthorizationAccount | null> {
    const a = this.st.authorizations.get(authorizationId);
    return a ? { ...a } : null;
  }

  async listAuthorizations(humanKey: string): Promise<AuthorizationAccount[]> {
    return [...this.st.authorizations.values()].filter((a) => a.humanKey === humanKey).map((a) => ({ ...a }));
  }

  async getRelationship(mint: string): Promise<RelationshipAccount | null> {
    const r = this.st.relationships.get(mint);
    if (!r) return null;
    return { ...r, status: effectiveRelationshipStatus(this.st, r, Math.floor(this.currentBlockTime() / 1000)) };
  }

  async getCollaboration(collabId: string): Promise<CollaborationAccount | null> {
    const c = this.st.collaborations.get(collabId);
    return c ? { ...c } : null;
  }

  // ---------- rewards / admin ----------

  private claimable(recipient: string): ClaimableBalance[] {
    return [...(this.st.rewards.get(recipient) ?? [])].map(([mint, e]) => ({ mint, accrued: e.accrued, claimed: e.claimed, claimable: e.accrued - e.claimed }));
  }

  async getClaimable(owner: string): Promise<ClaimableBalance[]> {
    return this.claimable(owner);
  }

  async getHumanVault(humanKey: string): Promise<ClaimableBalance[]> {
    return this.claimable(humanVaultAddress(humanKey));
  }

  async isPaused(target: string): Promise<boolean> {
    return this.st.paused.get(target) === true;
  }

  // ---------- snapshot / audit ----------

  snapshot(): string {
    return serializeState(this.st);
  }

  audit(): string[] {
    const st = this.st;
    const problems: string[] = [];
    const bal = (owner: string, mint: string) => st.balances.get(mint)?.get(owner) ?? 0n;
    const sum = (mint: string) => [...(st.balances.get(mint)?.values() ?? [])].reduce((s, v) => s + v, 0n);

    for (const [mint, inner] of st.balances) {
      for (const [owner, amount] of inner) if (amount < 0n) problems.push(`negative balance: ${owner} holds ${amount} of ${mint}`);
    }

    let airdropped = 0n;
    for (const t of st.ledger) for (const e of t.events) if (e.type === 'Airdrop') airdropped += e.lamports;
    if (sum(NATIVE_MINT) !== airdropped) problems.push(`lamport conservation: balances sum to ${sum(NATIVE_MINT)}, airdropped ${airdropped}`);
    const fees = BigInt(st.ledger.length) * NETWORK_FEE_LAMPORTS;
    if (bal(FEE_SINK_ADDRESS, NATIVE_MINT) < fees) problems.push(`fee sink holds less than the ${fees} lamports of network fees charged`);

    for (const m of st.mints.values()) {
      if (sum(m.mint) !== m.supply) problems.push(`token conservation: ${m.mint} balances sum to ${sum(m.mint)}, supply ${m.supply}`);
    }

    for (const p of st.pools.values()) {
      const realQuote = p.quoteReserve - p.virtualQuoteReserve;
      if (bal(p.address, p.quoteMint) !== realQuote) problems.push(`pool solvency: ${p.address} holds ${bal(p.address, p.quoteMint)} quote, reserves say ${realQuote}`);
      if (bal(p.address, p.baseMint) !== p.baseReserve) problems.push(`pool solvency: ${p.address} holds ${bal(p.address, p.baseMint)} base, reserves say ${p.baseReserve}`);
    }

    const owed = new Map<string, bigint>();
    for (const [recipient, inner] of st.rewards) {
      for (const [mint, e] of inner) {
        if (e.claimed > e.accrued || e.claimed < 0n) problems.push(`reward ledger: ${recipient} claimed ${e.claimed} of ${e.accrued} accrued in ${mint}`);
        owed.set(mint, (owed.get(mint) ?? 0n) + e.accrued - e.claimed);
      }
    }
    for (const mint of new Set([...owed.keys(), ...st.balances.keys()])) {
      const held = bal(REWARD_VAULT_ADDRESS, mint);
      if (held !== (owed.get(mint) ?? 0n)) problems.push(`reward vault: holds ${held} of ${mint}, owes ${owed.get(mint) ?? 0n}`);
    }
    return problems;
  }
}

export function createSimChain(opts: SimChainOptions): SimChain {
  const now = opts.now ?? Date.now;
  const genesisTime = Math.floor(opts.genesisTime ?? now());
  if (!Number.isFinite(genesisTime)) throw new Error('genesisTime must be a finite unix-ms timestamp');
  return new SimChainImpl(emptyState(opts.cluster ?? 'kintra-localnet', opts.operator.publicKey, genesisTime), now);
}

/** Rebuild a chain from `snapshot()`. Cluster, genesis time and operator come from the snapshot; mismatching options are rejected. */
export function restoreSimChain(snapshot: string, opts: SimChainOptions): SimChain {
  const st = deserializeState(snapshot);
  if (opts.cluster !== undefined && opts.cluster !== st.cluster) throw new Error(`snapshot is for cluster ${st.cluster}, not ${opts.cluster}`);
  if (opts.operator.publicKey !== st.operator) throw new Error('snapshot was taken with a different operator key');
  return new SimChainImpl(st, opts.now ?? Date.now);
}

