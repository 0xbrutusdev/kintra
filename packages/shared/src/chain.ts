/**
 * Chain adapter contract. The API and indexer depend ONLY on this interface.
 * `@kintra/chain-sim` implements it for the local simulated cluster; a devnet adapter backed
 * by Solana RPC + Meteora DBC/DAMM would implement the same interface (spec 03 §2, 04 §1).
 *
 * All amounts are bigint raw units. All methods are async so an RPC-backed adapter fits.
 */
import type { Cluster, RewardRole } from './constants';
import type { AuthorizationScope, IdentityStatus, RelationshipStatus, SignedTransaction, SimTransaction } from './tx';

export type MarketKind = 'HUMAN' | 'COMMUNITY';
export type MarketStatus = 'BONDING' | 'GRADUATED' | 'PAUSED';

export interface MintAccount {
  mint: string;
  name: string;
  symbol: string;
  uri: string;
  decimals: number;
  supply: bigint;
  creator: string;
  kind: MarketKind;
  humanKey: string;
  createdSlot: number;
  createdSignature: string;
}

export interface PoolAccount {
  address: string;
  kind: MarketKind;
  baseMint: string;
  /** NATIVE_MINT for human markets; the human token mint for community coins. */
  quoteMint: string;
  humanKey: string;
  creator: string;
  status: MarketStatus;
  baseReserve: bigint;
  /** includes virtualQuoteReserve */
  quoteReserve: bigint;
  virtualQuoteReserve: bigint;
  graduationThreshold: bigint;
  /** fee currently in force (changes at graduation) */
  feeBps: number;
  bondingFeeBps: number;
  feeConfigVersion: number;
  graduatedSlot: number | null;
  createdSlot: number;
  updatedSlot: number;
}

export interface HumanAccount {
  humanKey: string;
  identityStatus: IdentityStatus;
  /** wallet allowed to authorize/revoke on behalf of the human; null until verified */
  authority: string | null;
  metadataHash: string;
  /** bumped on every authority/claim change; cached authorizations must be re-checked */
  version: number;
  mint: string | null;
  updatedSlot: number;
}

export interface AuthorizationAccount {
  authorizationId: string;
  humanKey: string;
  grantor: string;
  grantee: string;
  scope: AuthorizationScope;
  mint: string | null;
  expiresAt: number | null;
  revokedAt: number | null;
  revokedBy: string | null;
  createdSlot: number;
  createdSignature: string;
}

export interface RelationshipAccount {
  mint: string;
  humanKey: string;
  status: RelationshipStatus;
  authorizationId: string | null;
  setBy: string;
  version: number;
  updatedSlot: number;
}

export interface CollaborationAccount {
  collabId: string;
  humanKeyA: string;
  humanKeyB: string;
  termsHash: string;
  status: 'PROPOSED' | 'ACTIVE' | 'REVOKED';
  proposedBy: string;
  approvedBy: string | null;
  revokedBy: string | null;
  updatedSlot: number;
}

export type ChainEvent =
  | { type: 'Airdrop'; recipient: string; lamports: bigint }
  | { type: 'Transfer'; from: string; to: string; mint: string; amount: bigint }
  | { type: 'HumanInitialized'; humanKey: string; metadataHash: string }
  | { type: 'ClaimStateChanged'; humanKey: string; identityStatus: IdentityStatus; authority: string | null; version: number }
  | { type: 'AuthorizationGranted'; authorization: AuthorizationAccount }
  | { type: 'AuthorizationRevoked'; authorizationId: string; humanKey: string; revokedBy: string; revokedAt: number }
  | { type: 'RelationshipChanged'; mint: string; humanKey: string; previous: RelationshipStatus | null; status: RelationshipStatus; authorizationId: string | null; setBy: string }
  | { type: 'CollaborationChanged'; collaboration: CollaborationAccount }
  | { type: 'PoolCreated'; pool: PoolAccount; mint: MintAccount }
  | {
      type: 'Swap';
      legIndex: number;
      pool: string;
      kind: MarketKind;
      trader: string;
      side: 'buy' | 'sell';
      inputMint: string;
      outputMint: string;
      amountIn: bigint;
      amountOut: bigint;
      fee: bigint;
      feeMint: string;
      baseReserveAfter: bigint;
      quoteReserveAfter: bigint;
      priceImpactBps: number;
    }
  | { type: 'Graduated'; pool: string; realQuoteReserve: bigint; newFeeBps: number }
  | {
      type: 'FeeAccrued';
      pool: string;
      role: RewardRole;
      /** recipient wallet, or the human vault address when role === 'HUMAN' */
      recipient: string;
      humanKey: string | null;
      mint: string;
      amount: bigint;
      feeConfigVersion: number;
      legIndex: number;
    }
  | { type: 'RewardClaimed'; claimant: string; humanKey: string | null; mint: string; amount: bigint }
  | { type: 'PauseChanged'; target: string; paused: boolean };

export interface BalanceDelta {
  owner: string;
  mint: string;
  /** signed raw units */
  delta: bigint;
}

export type TxErrorCode =
  | 'INVALID_SIGNATURE'
  | 'BLOCKHASH_EXPIRED'
  | 'DUPLICATE_TRANSACTION'
  | 'WRONG_CLUSTER'
  | 'INSUFFICIENT_FUNDS'
  | 'SLIPPAGE_EXCEEDED'
  | 'POOL_NOT_FOUND'
  | 'INVALID_MINT'
  | 'INVALID_ROUTE'
  | 'ZERO_AMOUNT'
  | 'INSUFFICIENT_LIQUIDITY'
  | 'UNAUTHORIZED'
  | 'AUTHORIZATION_INVALID'
  | 'HUMAN_NOT_FOUND'
  | 'ALREADY_EXISTS'
  | 'INVALID_CONFIG'
  | 'NOTHING_TO_CLAIM'
  | 'PAUSED'
  | 'FAUCET_LIMIT'
  | 'PROGRAM_ERROR';

export interface TxError {
  code: TxErrorCode;
  message: string;
  instructionIndex: number | null;
}

export interface ConfirmedTransaction {
  /** monotonically increasing position in the ledger — the indexer's replay cursor */
  seq: number;
  signature: string;
  slot: number;
  /** unix ms */
  blockTime: number;
  feePayer: string;
  tx: SimTransaction;
  status: 'confirmed' | 'failed';
  error: TxError | null;
  events: ChainEvent[];
  balanceDeltas: BalanceDelta[];
  logs: string[];
  feeLamports: bigint;
}

export interface SimulationResult {
  ok: boolean;
  error: TxError | null;
  events: ChainEvent[];
  balanceDeltas: BalanceDelta[];
  logs: string[];
  feeLamports: bigint;
  slot: number;
}

export type SignatureStatus =
  | { state: 'confirmed'; slot: number }
  | { state: 'failed'; slot: number; error: TxError }
  | { state: 'not_found' };

export interface ClaimableBalance {
  mint: string;
  accrued: bigint;
  claimed: bigint;
  claimable: bigint;
}

export interface ChainAdapter {
  readonly cluster: Cluster;
  readonly operator: string;

  getSlot(): Promise<number>;
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidSlot: number }>;

  /** Dry-run without committing. Never throws for execution errors — returns ok:false. */
  simulate(tx: SimTransaction): Promise<SimulationResult>;
  /**
   * Verify signature + blockhash, then execute atomically.
   * Throws ChainSendError for transactions that never land (bad signature, expired blockhash, duplicate, wrong cluster).
   * A transaction that lands but fails is recorded with status 'failed' and still pays the network fee.
   */
  send(signed: SignedTransaction): Promise<{ signature: string; slot: number }>;

  getSignatureStatus(signature: string): Promise<SignatureStatus>;
  getTransaction(signature: string): Promise<ConfirmedTransaction | null>;
  /** Ledger replay for the indexer: transactions with seq > cursor, ascending. */
  getTransactionsAfter(cursor: number, limit: number): Promise<ConfirmedTransaction[]>;

  getBalance(owner: string): Promise<bigint>;
  getTokenBalance(owner: string, mint: string): Promise<bigint>;
  getTokenAccounts(owner: string): Promise<{ mint: string; amount: bigint }[]>;
  getTokenHolders(mint: string, limit: number): Promise<{ holders: { owner: string; amount: bigint }[]; holderCount: number }>;

  getMint(mint: string): Promise<MintAccount | null>;
  getPool(address: string): Promise<PoolAccount | null>;
  getPoolByMint(baseMint: string): Promise<PoolAccount | null>;
  listPools(): Promise<PoolAccount[]>;

  getHuman(humanKey: string): Promise<HumanAccount | null>;
  getAuthorization(authorizationId: string): Promise<AuthorizationAccount | null>;
  listAuthorizations(humanKey: string): Promise<AuthorizationAccount[]>;
  getRelationship(mint: string): Promise<RelationshipAccount | null>;
  getCollaboration(collabId: string): Promise<CollaborationAccount | null>;

  getClaimable(owner: string): Promise<ClaimableBalance[]>;
  getHumanVault(humanKey: string): Promise<ClaimableBalance[]>;

  isPaused(target: string): Promise<boolean>;
}

export class ChainSendError extends Error {
  constructor(public code: TxErrorCode, message: string) {
    super(message);
    this.name = 'ChainSendError';
  }
}

/** True when a TOKEN_ASSOCIATION-style authorization is usable right now. */
export function isAuthorizationLive(a: Pick<AuthorizationAccount, 'expiresAt' | 'revokedAt'>, nowSec: number): boolean {
  return a.revokedAt === null && (a.expiresAt === null || a.expiresAt > nowSec);
}
