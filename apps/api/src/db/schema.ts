/**
 * PostgreSQL schema (spec 06). Solana stays authoritative for balances, pool state, ownership
 * and reward entitlement; everything here is application metadata, workflow state or a read
 * model derived from indexed chain events.
 *
 * Raw token/SOL amounts are NUMERIC(78,0) (returned as strings) — never floats.
 *
 * Table groups:
 *   OFF-CHAIN  (never rebuilt from the ledger): users, wallets, auth_nonces, sessions, human profile
 *              columns, human_claims(+history), launch_drafts, collaboration_notes, association_requests,
 *              reports, coin_moderation, admin_actions, idempotency_keys, attention_*
 *   READ MODEL (rebuilt by replaying the ledger — see READ_MODEL_TABLES): the rest.
 */
import { sql } from 'drizzle-orm';
import {
  bigint, bigserial, boolean, doublePrecision, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex,
} from 'drizzle-orm/pg-core';

const amount = (name: string) => numeric(name, { precision: 78, scale: 0 });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

// ---------- accounts & auth ----------

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  status: text('status').notNull().default('ACTIVE'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const wallets = pgTable('wallets', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id),
  publicKey: text('public_key').notNull(),
  verifiedAt: ts('verified_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('wallets_public_key_uq').on(t.publicKey)]);

export const authNonces = pgTable('auth_nonces', {
  nonce: text('nonce').primaryKey(),
  wallet: text('wallet').notNull(),
  issuedAt: ts('issued_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
}, (t) => [index('auth_nonces_expires_idx').on(t.expiresAt)]);

export const sessions = pgTable('sessions', {
  /** sha256 of the opaque cookie token — the raw token is never stored */
  id: text('id').primaryKey(),
  wallet: text('wallet').notNull(),
  roles: jsonb('roles').$type<('USER' | 'ADMIN')[]>().notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
}, (t) => [index('sessions_wallet_idx').on(t.wallet)]);

// ---------- humans, identity & consent ----------

export const humans = pgTable('humans', {
  /** equals the slug / on-chain humanKey */
  id: text('id').primaryKey(),
  slug: text('slug').notNull(),
  displayName: text('display_name').notNull(),
  category: text('category').notNull(),
  bio: text('bio').notNull().default(''),
  isFictional: boolean('is_fictional').notNull().default(false),
  avatarSeed: text('avatar_seed').notNull(),
  links: jsonb('links').$type<{ label: string; url: string }[]>().notNull().default([]),
  wikipediaArticle: text('wikipedia_article'),
  profileStatus: text('profile_status').notNull().default('ACTIVE'),
  createdAt: ts('created_at').notNull().defaultNow(),
  // --- chain-derived (read model; reset on replay)
  identityStatus: text('identity_status').notNull().default('UNCLAIMED'),
  authority: text('authority'),
  registryVersion: integer('registry_version').notNull().default(0),
  metadataHash: text('metadata_hash'),
  mint: text('mint'),
  verifiedAt: ts('verified_at'),
  updatedSlot: integer('updated_slot').notNull().default(0),
}, (t) => [
  uniqueIndex('humans_slug_uq').on(t.slug),
  index('humans_status_idx').on(t.identityStatus),
  index('humans_category_idx').on(t.category),
]);

export const humanClaims = pgTable('human_claims', {
  id: text('id').primaryKey(),
  humanId: text('human_id').notNull().references(() => humans.id),
  claimantWallet: text('claimant_wallet').notNull(),
  status: text('status').notNull(),
  evidenceCategory: text('evidence_category').notNull(),
  /** a reference, never a document. Returned only to the claimant and admins; never logged. */
  evidenceRef: text('evidence_ref').notNull(),
  statement: text('statement').notNull().default(''),
  representative: boolean('representative').notNull().default(false),
  decisionReason: text('decision_reason'),
  reviewedBy: text('reviewed_by'),
  chainSignature: text('chain_signature'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  // one ACTIVE claim per human + wallet (spec 06 §3)
  uniqueIndex('human_claims_active_uq').on(t.humanId, t.claimantWallet).where(sql`status in ('SUBMITTED','IN_REVIEW','APPEALED')`),
  index('human_claims_status_idx').on(t.status),
  index('human_claims_wallet_idx').on(t.claimantWallet),
]);

export const humanClaimHistory = pgTable('human_claim_history', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  claimId: text('claim_id').notNull().references(() => humanClaims.id),
  at: ts('at').notNull().defaultNow(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  note: text('note'),
}, (t) => [index('human_claim_history_claim_idx').on(t.claimId)]);

/** READ MODEL of on-chain authorization accounts (history retained, including revoked). */
export const humanAuthorizations = pgTable('human_authorizations', {
  id: text('id').primaryKey(),
  humanId: text('human_id').notNull(),
  grantor: text('grantor').notNull(),
  grantee: text('grantee').notNull(),
  scope: text('scope').notNull(),
  mint: text('mint'),
  expiresAt: ts('expires_at'),
  revokedAt: ts('revoked_at'),
  revokedBy: text('revoked_by'),
  createdSlot: integer('created_slot').notNull(),
  createdSignature: text('created_signature').notNull(),
  createdAt: ts('created_at').notNull(),
}, (t) => [index('human_auth_human_idx').on(t.humanId), index('human_auth_grantee_idx').on(t.grantee), index('human_auth_grantor_idx').on(t.grantor)]);

export const associationRequests = pgTable('association_requests', {
  id: text('id').primaryKey(),
  humanId: text('human_id').notNull().references(() => humans.id),
  requesterWallet: text('requester_wallet').notNull(),
  mint: text('mint').notNull(),
  requestedStatus: text('requested_status').notNull(),
  note: text('note').notNull().default(''),
  status: text('status').notNull().default('PENDING'),
  authorizationId: text('authorization_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  decidedAt: ts('decided_at'),
}, (t) => [
  uniqueIndex('association_requests_pending_uq').on(t.mint).where(sql`status = 'PENDING'`),
  index('association_requests_human_idx').on(t.humanId),
  index('association_requests_requester_idx').on(t.requesterWallet),
]);

export const reports = pgTable('reports', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  humanSlug: text('human_slug'),
  mint: text('mint'),
  reporterWallet: text('reporter_wallet'),
  details: text('details').notNull(),
  /** private: never returned by the API */
  contact: text('contact'),
  status: text('status').notNull().default('OPEN'),
  resolution: text('resolution'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('reports_status_idx').on(t.status)]);

// ---------- tokens, markets, coins ----------

/** READ MODEL: every mint (human tokens and community coins) — symbol/decimals lookup. */
export const tokens = pgTable('tokens', {
  mint: text('mint').primaryKey(),
  name: text('name').notNull(),
  symbol: text('symbol').notNull(),
  decimals: integer('decimals').notNull(),
  kind: text('kind').notNull(),
  humanKey: text('human_key').notNull(),
  creator: text('creator').notNull(),
  uri: text('uri').notNull().default(''),
  createdSlot: integer('created_slot').notNull(),
  createdSignature: text('created_signature').notNull(),
  createdAt: ts('created_at').notNull(),
}, (t) => [index('tokens_symbol_idx').on(t.symbol), index('tokens_human_idx').on(t.humanKey)]);

/** READ MODEL: pools. Human markets are rows with kind = 'HUMAN' (spec 06 `human_markets`). */
export const markets = pgTable('markets', {
  poolAddress: text('pool_address').primaryKey(),
  protocol: text('protocol').notNull(),
  kind: text('kind').notNull(),
  baseMint: text('base_mint').notNull(),
  quoteMint: text('quote_mint').notNull(),
  humanKey: text('human_key').notNull(),
  creator: text('creator').notNull(),
  /** BONDING | GRADUATED (curve phase). The pause flag is separate so the phase survives a pause. */
  status: text('status').notNull(),
  paused: boolean('paused').notNull().default(false),
  baseReserve: amount('base_reserve').notNull(),
  quoteReserve: amount('quote_reserve').notNull(),
  virtualQuoteReserve: amount('virtual_quote_reserve').notNull(),
  graduationThreshold: amount('graduation_threshold').notNull(),
  feeBps: integer('fee_bps').notNull(),
  bondingFeeBps: integer('bonding_fee_bps').notNull(),
  feeConfigVersion: integer('fee_config_version').notNull(),
  graduatedSlot: integer('graduated_slot'),
  createdSlot: integer('created_slot').notNull(),
  updatedSlot: integer('updated_slot').notNull(),
  updatedAt: ts('updated_at').notNull(),
}, (t) => [
  uniqueIndex('markets_base_mint_uq').on(t.baseMint),
  index('markets_quote_mint_idx').on(t.quoteMint),
  index('markets_human_idx').on(t.humanKey),
]);

/** READ MODEL: community coins, with the relationship read model (chain is the source of truth). */
export const coins = pgTable('coins', {
  mint: text('mint').primaryKey(),
  creatorWallet: text('creator_wallet').notNull(),
  humanId: text('human_id').notNull(),
  poolAddress: text('pool_address').notNull(),
  status: text('status').notNull().default('PUBLISHED'),
  createdSignature: text('created_signature').notNull(),
  createdSlot: integer('created_slot').notNull(),
  createdAt: ts('created_at').notNull(),
  relationshipStatus: text('relationship_status').notNull(),
  relationshipAuthorizationId: text('relationship_authorization_id'),
  relationshipSince: ts('relationship_since').notNull(),
  relationshipRevokedAt: ts('relationship_revoked_at'),
}, (t) => [index('coins_human_idx').on(t.humanId), index('coins_created_idx').on(t.createdAt), index('coins_creator_idx').on(t.creatorWallet)]);

/** READ MODEL: joined from the launch draft referenced by the mint `uri` (kintra:draft:<id>). */
export const coinMetadata = pgTable('coin_metadata', {
  mint: text('mint').primaryKey(),
  name: text('name').notNull(),
  symbol: text('symbol').notNull(),
  description: text('description').notNull().default(''),
  imageSeed: text('image_seed').notNull(),
  links: jsonb('links').$type<{ label: string; url: string }[]>().notNull().default([]),
  metadataUri: text('metadata_uri').notNull().default(''),
});

/** READ MODEL: immutable launch parameters as created on-chain. */
export const launchConfigs = pgTable('launch_configs', {
  mint: text('mint').primaryKey(),
  virtualQuoteReserve: amount('virtual_quote_reserve').notNull(),
  graduationThreshold: amount('graduation_threshold').notNull(),
  feeBps: integer('fee_bps').notNull(),
  feeConfigVersion: integer('fee_config_version').notNull(),
});

export const launchDrafts = pgTable('launch_drafts', {
  id: text('id').primaryKey(),
  wallet: text('wallet').notNull(),
  input: jsonb('input').$type<Record<string, unknown>>().notNull(),
  salt: text('salt'),
  status: text('status').notNull().default('DRAFT'),
  mint: text('mint'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('launch_drafts_wallet_idx').on(t.wallet)]);

export const coinModeration = pgTable('coin_moderation', {
  mint: text('mint').primaryKey(),
  state: text('state').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

// ---------- trades & candles (READ MODEL) ----------

export const trades = pgTable('trades', {
  /** signature, or `${signature}#${n}` for the n-th additional route in the same transaction */
  id: text('id').primaryKey(),
  signature: text('signature').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  slot: integer('slot').notNull(),
  blockTime: ts('block_time').notNull(),
  wallet: text('wallet').notNull(),
  side: text('side').notNull(),
  mint: text('mint').notNull(),
  humanKey: text('human_key').notNull(),
  inputMint: text('input_mint').notNull(),
  outputMint: text('output_mint').notNull(),
  inputAmount: amount('input_amount').notNull(),
  outputAmount: amount('output_amount').notNull(),
  lamportsAmount: amount('lamports_amount').notNull(),
  /** SOL-equivalent value (equals lamports_amount when SOL is one end of the route) */
  volumeLamports: amount('volume_lamports').notNull(),
  effectivePriceLamportsX18: amount('effective_price_lamports_x18').notNull(),
  status: text('status').notNull(),
  errorCode: text('error_code'),
}, (t) => [
  index('trades_signature_idx').on(t.signature),
  index('trades_wallet_idx').on(t.wallet, t.seq),
  index('trades_mint_idx').on(t.mint, t.seq),
  index('trades_human_idx').on(t.humanKey, t.seq),
  index('trades_slot_idx').on(t.slot),
  index('trades_time_idx').on(t.blockTime),
  index('trades_seq_idx').on(t.seq),
]);

export const tradeLegs = pgTable('trade_legs', {
  tradeId: text('trade_id').notNull(),
  legIndex: integer('leg_index').notNull(),
  pool: text('pool').notNull(),
  side: text('side').notNull(),
  trader: text('trader').notNull(),
  inputMint: text('input_mint').notNull(),
  outputMint: text('output_mint').notNull(),
  amountIn: amount('amount_in').notNull(),
  amountOut: amount('amount_out').notNull(),
  fee: amount('fee').notNull(),
  feeMint: text('fee_mint').notNull(),
  priceImpactBps: integer('price_impact_bps').notNull(),
  /** SOL-equivalent value of this leg's quote-asset side */
  volumeLamports: amount('volume_lamports').notNull(),
  blockTime: ts('block_time').notNull(),
}, (t) => [primaryKey({ columns: [t.tradeId, t.legIndex] }), index('trade_legs_pool_time_idx').on(t.pool, t.blockTime)]);

export const candles = pgTable('candles', {
  mint: text('mint').notNull(),
  interval: text('interval').notNull(),
  denom: text('denom').notNull(),
  /** bucket start, unix seconds */
  t: integer('t').notNull(),
  o: amount('o').notNull(),
  h: amount('h').notNull(),
  l: amount('l').notNull(),
  c: amount('c').notNull(),
  v: amount('v').notNull(),
  n: integer('n').notNull(),
}, (t) => [primaryKey({ columns: [t.mint, t.interval, t.denom, t.t] })]);

// ---------- ecosystem (READ MODEL) ----------

export const relationshipEvents = pgTable('relationship_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  mint: text('mint').notNull(),
  humanKey: text('human_key').notNull(),
  at: ts('at').notNull(),
  slot: integer('slot').notNull(),
  signature: text('signature').notNull(),
  previous: text('previous'),
  status: text('status').notNull(),
  authorizationId: text('authorization_id'),
  setBy: text('set_by').notNull(),
  /** 'chain' for on-chain events; 'expiry-sweep' for the derived EXPIRED transition */
  source: text('source').notNull().default('chain'),
}, (t) => [index('relationship_events_mint_idx').on(t.mint, t.id)]);

export const ecosystemEdges = pgTable('ecosystem_edges', {
  id: text('id').primaryKey(),
  sourceType: text('source_type').notNull(),
  sourceId: text('source_id').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  relationshipType: text('relationship_type').notNull(),
  authorizationStatus: text('authorization_status').notNull(),
  authorizationId: text('authorization_id'),
  since: ts('since').notNull(),
  revokedAt: ts('revoked_at'),
}, (t) => [index('ecosystem_edges_source_idx').on(t.sourceId), index('ecosystem_edges_target_idx').on(t.targetId)]);

export const collaborations = pgTable('collaborations', {
  id: text('id').primaryKey(),
  humanA: text('human_a').notNull(),
  humanB: text('human_b').notNull(),
  status: text('status').notNull(),
  termsHash: text('terms_hash').notNull().default(''),
  proposedBy: text('proposed_by').notNull(),
  approvedBy: text('approved_by'),
  revokedBy: text('revoked_by'),
  signature: text('signature'),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
}, (t) => [index('collaborations_a_idx').on(t.humanA), index('collaborations_b_idx').on(t.humanB)]);

/** OFF-CHAIN: the human-readable note whose hash is the on-chain `termsHash`. */
export const collaborationNotes = pgTable('collaboration_notes', {
  collabId: text('collab_id').primaryKey(),
  note: text('note').notNull().default(''),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const activity = pgTable('activity', {
  id: text('id').primaryKey(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  type: text('type').notNull(),
  at: ts('at').notNull(),
  slot: integer('slot'),
  signature: text('signature'),
  title: text('title').notNull(),
  detail: text('detail').notNull(),
  mint: text('mint'),
  humanSlug: text('human_slug'),
  wallet: text('wallet'),
}, (t) => [index('activity_human_idx').on(t.humanSlug, t.seq), index('activity_seq_idx').on(t.seq)]);

// ---------- attention ----------

export const attentionSnapshots = pgTable('attention_snapshots', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  humanId: text('human_id').notNull(),
  /** `score` in spec 06 = the optional composite */
  attention: doublePrecision('attention').notNull(),
  momentum: doublePrecision('momentum').notNull(),
  community: doublePrecision('community').notNull(),
  market: doublePrecision('market').notNull(),
  composite: doublePrecision('composite'),
  confidence: doublePrecision('confidence').notNull(),
  coverage: doublePrecision('coverage').notNull(),
  componentCoverage: jsonb('component_coverage').$type<Record<string, number>>().notNull().default({}),
  simulated: boolean('simulated').notNull(),
  modelVersion: text('model_version').notNull(),
  capturedAt: ts('captured_at').notNull(),
}, (t) => [index('attention_snapshots_human_time_idx').on(t.humanId, t.capturedAt)]);

export const attentionSources = pgTable('attention_sources', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  snapshotId: bigint('snapshot_id', { mode: 'number' }).notNull(),
  component: text('component').notNull(),
  provider: text('provider').notNull(),
  metric: text('metric').notNull(),
  value: doublePrecision('value').notNull(),
  unit: text('unit').notNull(),
  sourceTimestamp: ts('source_timestamp').notNull(),
  simulated: boolean('simulated').notNull(),
}, (t) => [index('attention_sources_snapshot_idx').on(t.snapshotId)]);

// ---------- rewards (READ MODEL) ----------

export const rewardConfigs = pgTable('reward_configs', {
  id: text('id').primaryKey(),
  marketId: text('market_id').notNull(),
  version: integer('version').notNull(),
  phase: text('phase').notNull(),
  feeBps: integer('fee_bps').notNull(),
  recipientsJson: jsonb('recipients_json').$type<{ role: string; bps: number; recipient: string | null }[]>().notNull(),
  effectiveSlot: integer('effective_slot').notNull(),
}, (t) => [index('reward_configs_market_idx').on(t.marketId)]);

/** Append-only (UPDATE/DELETE blocked by trigger; replay uses TRUNCATE). */
export const rewardLedger = pgTable('reward_ledger', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  role: text('role'),
  /** wallet, or the human-vault address for the HUMAN share */
  recipient: text('recipient').notNull(),
  /** wallet that signed the claim (CLAIM entries) */
  claimant: text('claimant'),
  humanSlug: text('human_slug'),
  assetMint: text('asset_mint').notNull(),
  amount: amount('amount').notNull(),
  pool: text('pool'),
  signature: text('signature').notNull(),
  eventIndex: integer('event_index').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  slot: integer('slot').notNull(),
  at: ts('at').notNull(),
  feeConfigVersion: integer('fee_config_version'),
  status: text('status').notNull().default('CONFIRMED'),
}, (t) => [
  uniqueIndex('reward_ledger_event_uq').on(t.signature, t.eventIndex),
  index('reward_ledger_recipient_idx').on(t.recipient, t.status, t.seq),
  index('reward_ledger_claimant_idx').on(t.claimant, t.seq),
]);

// ---------- indexer ----------

export const indexedEvents = pgTable('indexed_events', {
  signature: text('signature').notNull(),
  /** event index within the transaction; -1 is the transaction-level record */
  instructionIndex: integer('instruction_index').notNull(),
  eventType: text('event_type').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  slot: integer('slot').notNull(),
  payloadHash: text('payload_hash').notNull(),
  parserVersion: text('parser_version').notNull(),
  processedAt: ts('processed_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.signature, t.instructionIndex] }), index('indexed_events_seq_idx').on(t.seq)]);

export const quarantinedEvents = pgTable('quarantined_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  signature: text('signature').notNull(),
  eventIndex: integer('event_index').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  reason: text('reason').notNull(),
  payload: jsonb('payload').notNull(),
  parserVersion: text('parser_version').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('quarantined_events_uq').on(t.signature, t.eventIndex)]);

export const indexerCursor = pgTable('indexer_cursor', {
  id: integer('id').primaryKey(),
  cursor: bigint('cursor', { mode: 'number' }).notNull(),
  lastSlot: integer('last_slot'),
  parserVersion: text('parser_version').notNull(),
  lastProcessedAt: ts('last_processed_at'),
});

// ---------- audit & idempotency ----------

/** Append-only (UPDATE/DELETE blocked by trigger). */
export const adminActions = pgTable('admin_actions', {
  id: text('id').primaryKey(),
  admin: text('admin').notNull(),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  reason: text('reason').notNull(),
  signature: text('signature'),
  createdAt: ts('created_at').notNull().defaultNow(),
  n: bigserial('n', { mode: 'number' }).notNull(),
}, (t) => [index('admin_actions_n_idx').on(t.n)]);

export const idempotencyKeys = pgTable('idempotency_keys', {
  key: text('key').notNull(),
  route: text('route').notNull(),
  scope: text('scope').notNull(),
  bodyHash: text('body_hash').notNull(),
  state: text('state').notNull(),
  response: jsonb('response'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.key, t.route, t.scope] })]);

export const kv = pgTable('kv', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Tables rebuilt from the ledger. TRUNCATEd before a full replay. */
export const READ_MODEL_TABLES = [
  'human_authorizations', 'tokens', 'markets', 'coins', 'coin_metadata', 'launch_configs', 'trades', 'trade_legs', 'candles',
  'relationship_events', 'ecosystem_edges', 'collaborations', 'activity', 'reward_configs', 'reward_ledger',
  'indexed_events', 'quarantined_events', 'indexer_cursor',
] as const;

/** Every table, for a full wipe. */
export const ALL_TABLES = [
  ...READ_MODEL_TABLES, 'users', 'wallets', 'auth_nonces', 'sessions', 'human_claim_history', 'human_claims', 'association_requests',
  'reports', 'launch_drafts', 'coin_moderation', 'collaboration_notes', 'attention_sources', 'attention_snapshots', 'admin_actions',
  'idempotency_keys', 'kv', 'humans',
] as const;
