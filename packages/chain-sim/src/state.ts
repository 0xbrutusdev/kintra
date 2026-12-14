/**
 * In-memory ledger state of the simulated cluster, the undo journal that gives transactions
 * their atomicity, and the JSON snapshot codec.
 *
 * Rules that keep rollback exact:
 *  - account objects are immutable: an update replaces the map entry with a new object;
 *  - map keys are never deleted by execution, so undoing a write restores both the value
 *    and the insertion order (which makes snapshots byte-stable across simulate/rollback).
 */
import {
  deriveAddress,
  type AuthorizationAccount,
  type Cluster,
  type CollaborationAccount,
  type ConfirmedTransaction,
  type HumanAccount,
  type MintAccount,
  type PoolAccount,
  type RelationshipAccount,
} from '@kintra/shared';

/** Collects the network fee of every landed transaction. */
export const FEE_SINK_ADDRESS = deriveAddress('fee-sink');
/** Holds every accrued-but-unclaimed trade fee, in every mint. */
export const REWARD_VAULT_ADDRESS = deriveAddress('reward-vault');
/** Pause target that halts trading on every pool. */
export const GLOBAL_PAUSE_TARGET = 'global';

export const SNAPSHOT_VERSION = 1;

export interface RewardEntry {
  accrued: bigint;
  claimed: bigint;
}

export interface State {
  cluster: Cluster;
  operator: string;
  genesisTime: number;
  lastSlot: number;
  lastBlockTime: number;
  /** mint -> owner -> raw amount. Lamports live under NATIVE_MINT. */
  balances: Map<string, Map<string, bigint>>;
  mints: Map<string, MintAccount>;
  /** keyed by pool address */
  pools: Map<string, PoolAccount>;
  humans: Map<string, HumanAccount>;
  authorizations: Map<string, AuthorizationAccount>;
  /** keyed by coin mint */
  relationships: Map<string, RelationshipAccount>;
  collaborations: Map<string, CollaborationAccount>;
  /** recipient (wallet or human-vault address) -> mint -> entry */
  rewards: Map<string, Map<string, RewardEntry>>;
  paused: Map<string, boolean>;
  ledger: ConfirmedTransaction[];
  /** signature -> index into `ledger` */
  signatures: Map<string, number>;
}

export function emptyState(cluster: Cluster, operator: string, genesisTime: number): State {
  return {
    cluster,
    operator,
    genesisTime,
    lastSlot: 0,
    lastBlockTime: genesisTime,
    balances: new Map(),
    mints: new Map(),
    pools: new Map(),
    humans: new Map(),
    authorizations: new Map(),
    relationships: new Map(),
    collaborations: new Map(),
    rewards: new Map(),
    paused: new Map(),
    ledger: [],
    signatures: new Map(),
  };
}

/** Undo log. Every state write during execution goes through `set`. */
export class Journal {
  private undo: (() => void)[] = [];

  set<K, V>(map: Map<K, V>, key: K, value: V): void {
    if (map.has(key)) {
      const old = map.get(key) as V;
      this.undo.push(() => map.set(key, old));
    } else {
      this.undo.push(() => map.delete(key));
    }
    map.set(key, value);
  }

  mark(): number {
    return this.undo.length;
  }

  rollbackTo(mark: number): void {
    while (this.undo.length > mark) this.undo.pop()!();
  }
}

// ---------- snapshot codec ----------

const BIGINT_TAG = '$n';

function replacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? { [BIGINT_TAG]: value.toString() } : value;
}

function reviver(_key: string, value: unknown): unknown {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === BIGINT_TAG) return BigInt((value as Record<string, string>)[BIGINT_TAG]!);
  }
  return value;
}

const nested = <V>(m: Map<string, Map<string, V>>) => [...m].map(([k, inner]) => [k, [...inner]] as const);
const unnest = <V>(a: [string, [string, V][]][]) => new Map(a.map(([k, inner]) => [k, new Map(inner)]));

export function serializeState(s: State): string {
  return JSON.stringify(
    {
      snapshotVersion: SNAPSHOT_VERSION,
      cluster: s.cluster,
      operator: s.operator,
      genesisTime: s.genesisTime,
      lastSlot: s.lastSlot,
      lastBlockTime: s.lastBlockTime,
      balances: nested(s.balances),
      mints: [...s.mints.values()],
      pools: [...s.pools.values()],
      humans: [...s.humans.values()],
      authorizations: [...s.authorizations.values()],
      relationships: [...s.relationships.values()],
      collaborations: [...s.collaborations.values()],
      rewards: nested(s.rewards),
      paused: [...s.paused],
      ledger: s.ledger,
    },
    replacer,
  );
}

export function deserializeState(snapshot: string): State {
  const raw = JSON.parse(snapshot, reviver);
  if (raw === null || typeof raw !== 'object' || raw.snapshotVersion !== SNAPSHOT_VERSION) {
    throw new Error(`unsupported chain-sim snapshot (expected snapshotVersion ${SNAPSHOT_VERSION})`);
  }
  const by = <T>(items: T[], key: (t: T) => string) => new Map(items.map((i) => [key(i), i]));
  const ledger = raw.ledger as ConfirmedTransaction[];
  ledger.forEach((t, i) => {
    if (t.seq !== i + 1) throw new Error('corrupt chain-sim snapshot: ledger seq is not contiguous');
  });
  return {
    cluster: raw.cluster,
    operator: raw.operator,
    genesisTime: raw.genesisTime,
    lastSlot: raw.lastSlot,
    lastBlockTime: raw.lastBlockTime,
    balances: unnest<bigint>(raw.balances),
    mints: by(raw.mints as MintAccount[], (m) => m.mint),
    pools: by(raw.pools as PoolAccount[], (p) => p.address),
    humans: by(raw.humans as HumanAccount[], (h) => h.humanKey),
    authorizations: by(raw.authorizations as AuthorizationAccount[], (a) => a.authorizationId),
    relationships: by(raw.relationships as RelationshipAccount[], (r) => r.mint),
    collaborations: by(raw.collaborations as CollaborationAccount[], (c) => c.collabId),
    rewards: unnest<RewardEntry>(raw.rewards),
    paused: new Map(raw.paused as [string, boolean][]),
    ledger,
    signatures: new Map(ledger.map((t, i) => [t.signature, i])),
  };
}
