/**
 * API data-transfer schemas (spec 05). Single source of truth for the API and the web app.
 *
 * Conventions:
 *  - token/SOL amounts are integer strings of RAW units (never floats);
 *  - prices are `X18` fixed-point integer strings: raw quote units per raw base unit × 1e18;
 *    `...LamportsX18` means the quote side is lamports (effective SOL price);
 *  - timestamps are ISO-8601 strings; `slot` is the source slot when applicable;
 *  - attention values are descriptive 0–100 numbers, never prices.
 */
import { z } from 'zod';
import { CANDLE_INTERVALS, CLUSTERS, HUMAN_CATEGORIES } from './constants';
import {
  zAmount, zAuthorizationScope, zHumanKey, zId, zIdentityStatus, zPubkey, zRelationshipStatus,
  zSide, zSignedAmount, zSimTransaction, zSymbol,
} from './tx';
import { API_ERROR_CODES } from './errors';

const iso = z.string();
const x18 = z.string().regex(/^\d+$/);
const score = z.number().min(0).max(100);
const unit = z.number().min(0).max(1);

// ---------- envelope ----------

export const zMeta = z.object({
  requestId: z.string(),
  cluster: z.enum(CLUSTERS),
  /** chain slot the read model reflects */
  slot: z.number().int().nullable(),
  asOf: iso,
});
export type Meta = z.infer<typeof zMeta>;

export const zApiError = z.object({
  error: z.object({
    code: z.enum(API_ERROR_CODES),
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string(),
  }),
});
export type ApiErrorBody = z.infer<typeof zApiError>;

export const paginated = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() });
export const zPageQuery = z.object({ cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).optional() });

// ---------- shared refs ----------

export const zMarketKind = z.enum(['HUMAN', 'COMMUNITY']);
export const zMarketStatus = z.enum(['BONDING', 'GRADUATED', 'PAUSED']);

export const zMarketSnapshot = z.object({
  poolAddress: zPubkey,
  kind: zMarketKind,
  status: zMarketStatus,
  baseMint: zPubkey,
  quoteMint: zPubkey,
  quoteSymbol: z.string(),
  baseReserve: zAmount,
  quoteReserve: zAmount,
  virtualQuoteReserve: zAmount,
  realQuoteReserve: zAmount,
  graduationThreshold: zAmount,
  progressBps: z.number().int(),
  feeBps: z.number().int(),
  feeConfigVersion: z.number().int(),
  /** quote raw per base raw ×1e18 (quote = SOL for human markets, human token for coins) */
  priceX18: x18,
  /** effective lamports per base raw ×1e18 (for coins: priceX18 composed with the human market price) */
  priceLamportsX18: x18,
  marketCapLamports: zAmount,
  /** real (non-virtual) quote reserve valued in lamports */
  liquidityLamports: zAmount,
  volume24hLamports: zAmount,
  trades24h: z.number().int(),
  /** change of priceLamportsX18 over 24h, bps */
  change24hBps: z.number().int(),
  holders: z.number().int(),
  updatedSlot: z.number().int(),
  updatedAt: iso,
  /** true when the indexer is lagging and this snapshot must not be presented as live */
  stale: z.boolean(),
});
export type MarketSnapshot = z.infer<typeof zMarketSnapshot>;

export const zHumanRef = z.object({
  id: z.string(),
  slug: zHumanKey,
  displayName: z.string(),
  category: z.enum(HUMAN_CATEGORIES),
  identityStatus: zIdentityStatus,
  mint: zPubkey.nullable(),
  symbol: z.string().nullable(),
  avatarSeed: z.string(),
});
export type HumanRef = z.infer<typeof zHumanRef>;

export const zRelationshipLabel = z.object({
  status: zRelationshipStatus,
  /** true ONLY for AUTHORIZED / OFFICIAL_PARTNERSHIP backed by a live scoped authorization */
  official: z.boolean(),
  authorizationId: z.string().nullable(),
  since: iso,
  /** plain-language disclosure that must be rendered next to the label */
  disclosure: z.string(),
});
export type RelationshipLabel = z.infer<typeof zRelationshipLabel>;

export const zAttentionBrief = z.object({
  attention: score,
  momentum: score,
  community: score,
  market: score,
  composite: score.nullable(),
  confidence: unit,
  coverage: unit,
  change24h: z.number().nullable(),
  modelVersion: z.string(),
  capturedAt: iso,
  /** true when any contributing source is a simulated provider */
  simulated: z.boolean(),
});
export type AttentionBrief = z.infer<typeof zAttentionBrief>;

// ---------- humans ----------

export const zHumanSummary = zHumanRef.extend({
  bio: z.string(),
  /** seed personas are fictional; real profiles would be false */
  isFictional: z.boolean(),
  market: zMarketSnapshot.nullable(),
  coinCount: z.number().int(),
  officialCoinCount: z.number().int(),
  ecosystemVolume24hLamports: zAmount,
  attention: zAttentionBrief.nullable(),
  createdAt: iso,
});
export type HumanSummary = z.infer<typeof zHumanSummary>;

export const zAuthorizationView = z.object({
  id: z.string(),
  humanSlug: zHumanKey,
  grantor: zPubkey,
  grantee: zPubkey,
  scope: zAuthorizationScope,
  mint: zPubkey.nullable(),
  mintSymbol: z.string().nullable(),
  expiresAt: iso.nullable(),
  revokedAt: iso.nullable(),
  status: z.enum(['ACTIVE', 'REVOKED', 'EXPIRED']),
  createdAt: iso,
  createdSignature: z.string(),
});
export type AuthorizationView = z.infer<typeof zAuthorizationView>;

export const zCollaborationView = z.object({
  id: z.string(),
  humanA: zHumanRef,
  humanB: zHumanRef,
  status: z.enum(['PROPOSED', 'ACTIVE', 'REVOKED']),
  note: z.string(),
  proposedBy: zPubkey,
  createdAt: iso,
  updatedAt: iso,
  signature: z.string().nullable(),
});
export type CollaborationView = z.infer<typeof zCollaborationView>;

export const zRewardBalance = z.object({
  mint: zPubkey,
  symbol: z.string(),
  accrued: zAmount,
  claimed: zAmount,
  claimable: zAmount,
  lamportsEquivalent: zAmount,
});
export type RewardBalance = z.infer<typeof zRewardBalance>;

export const zCoinSummary = z.object({
  mint: zPubkey,
  name: z.string(),
  symbol: z.string(),
  description: z.string(),
  imageSeed: z.string(),
  creatorWallet: zPubkey,
  human: zHumanRef,
  relationship: zRelationshipLabel,
  market: zMarketSnapshot,
  moderation: z.enum(['VISIBLE', 'FLAGGED', 'HIDDEN']),
  createdAt: iso,
  createdSignature: z.string(),
});
export type CoinSummary = z.infer<typeof zCoinSummary>;

export const zHumanDetail = zHumanSummary.extend({
  links: z.array(z.object({ label: z.string(), url: z.string() })),
  evidenceCategory: z.string().nullable(),
  authority: zPubkey.nullable(),
  verifiedAt: iso.nullable(),
  registryVersion: z.number().int(),
  linkedCoins: z.array(zCoinSummary),
  authorizations: z.array(zAuthorizationView),
  collaborations: z.array(zCollaborationView),
  /** fee share accrued for this human; claimable only by the verified authority */
  humanVault: z.array(zRewardBalance),
  disclosures: z.array(z.string()),
});
export type HumanDetail = z.infer<typeof zHumanDetail>;

export const zHumanListQuery = zPageQuery.extend({
  q: z.string().max(80).optional(),
  category: z.enum(HUMAN_CATEGORIES).optional(),
  claimStatus: zIdentityStatus.optional(),
  sort: z.enum(['marketCap', 'volume', 'attention', 'momentum', 'recent', 'coins']).optional(),
});

// ---------- coins / markets ----------

export const zHolder = z.object({
  owner: zPubkey,
  amount: zAmount,
  shareBps: z.number().int(),
  label: z.string().nullable(),
});

export const zFeeRecipient = z.object({
  role: z.enum(['CREATOR', 'HUMAN', 'PROTOCOL']),
  bps: z.number().int(),
  recipient: z.string().nullable(),
  note: z.string(),
});

export const zRelationshipEvent = z.object({
  at: iso,
  slot: z.number().int(),
  signature: z.string(),
  previous: zRelationshipStatus.nullable(),
  status: zRelationshipStatus,
  authorizationId: z.string().nullable(),
  setBy: zPubkey,
});

export const zCoinDetail = zCoinSummary.extend({
  humanMarket: zMarketSnapshot,
  holders: z.array(zHolder),
  holderCount: z.number().int(),
  top10ConcentrationBps: z.number().int(),
  feeSplit: z.array(zFeeRecipient),
  graduatedFeeBps: z.number().int(),
  graduatedFeeSplit: z.array(zFeeRecipient),
  launchConfig: z.object({
    virtualQuoteReserve: zAmount,
    graduationThreshold: zAmount,
    feeBps: z.number().int(),
    feeConfigVersion: z.number().int(),
  }),
  links: z.array(z.object({ label: z.string(), url: z.string() })),
  relationshipHistory: z.array(zRelationshipEvent),
  riskDisclosures: z.array(z.string()),
});
export type CoinDetail = z.infer<typeof zCoinDetail>;

export const zCoinListQuery = zPageQuery.extend({
  q: z.string().max(80).optional(),
  humanId: z.string().optional(),
  status: zMarketStatus.optional(),
  relationship: zRelationshipStatus.optional(),
  sort: z.enum(['marketCap', 'volume', 'recent', 'progress', 'change']).optional(),
});

export const zTradeLeg = z.object({
  legIndex: z.number().int(),
  pool: zPubkey,
  side: zSide,
  inputMint: zPubkey,
  outputMint: zPubkey,
  amountIn: zAmount,
  amountOut: zAmount,
  fee: zAmount,
  feeMint: zPubkey,
  priceImpactBps: z.number().int(),
});

export const zTrade = z.object({
  signature: z.string(),
  slot: z.number().int(),
  blockTime: iso,
  wallet: zPubkey,
  side: zSide,
  /** the non-SOL asset being bought or sold */
  mint: zPubkey,
  symbol: z.string(),
  inputMint: zPubkey,
  outputMint: zPubkey,
  inputAmount: zAmount,
  outputAmount: zAmount,
  /** SOL side of the trade in lamports (0 when neither side is SOL) */
  lamportsAmount: zAmount,
  effectivePriceLamportsX18: x18,
  legs: z.array(zTradeLeg),
  status: z.enum(['CONFIRMED', 'FAILED']),
  errorCode: z.string().nullable(),
});
export type Trade = z.infer<typeof zTrade>;

export const zCandle = z.object({
  /** bucket start, unix seconds */
  t: z.number().int(),
  o: x18, h: x18, l: x18, c: x18,
  /** volume in lamports */
  v: zAmount,
  n: z.number().int(),
});
export type Candle = z.infer<typeof zCandle>;

export const zCandleQuery = z.object({
  interval: z.enum(CANDLE_INTERVALS).optional(),
  /** SOL = effective lamports price; QUOTE = price in the pool's own quote asset */
  denom: z.enum(['SOL', 'QUOTE']).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
});
export const zCandleSeries = z.object({
  mint: zPubkey,
  interval: z.enum(CANDLE_INTERVALS),
  denom: z.enum(['SOL', 'QUOTE']),
  baseDecimals: z.number().int(),
  quoteDecimals: z.number().int(),
  candles: z.array(zCandle),
});
export type CandleSeries = z.infer<typeof zCandleSeries>;

export const zTradeListQuery = zPageQuery.extend({ mint: zPubkey.optional(), wallet: zPubkey.optional(), humanId: z.string().optional() });

// ---------- trading ----------

export const zQuoteRequest = z.object({
  inputMint: zPubkey,
  outputMint: zPubkey,
  /** exact input, raw units */
  amount: zAmount,
  side: zSide,
  slippageBps: z.number().int().min(0).max(5000),
});
export type QuoteRequest = z.infer<typeof zQuoteRequest>;

export const zRouteLeg = z.object({
  legIndex: z.number().int(),
  pool: zPubkey,
  kind: zMarketKind,
  poolStatus: zMarketStatus,
  side: zSide,
  inputMint: zPubkey,
  inputSymbol: z.string(),
  outputMint: zPubkey,
  outputSymbol: z.string(),
  amountIn: zAmount,
  amountOut: zAmount,
  fee: zAmount,
  feeMint: zPubkey,
  feeSymbol: z.string(),
  feeBps: z.number().int(),
  priceImpactBps: z.number().int(),
  spotPriceBeforeX18: x18,
  spotPriceAfterX18: x18,
  baseReserve: zAmount,
  quoteReserve: zAmount,
});
export type RouteLeg = z.infer<typeof zRouteLeg>;

export const zWarning = z.object({
  code: z.string(),
  severity: z.enum(['info', 'warn', 'danger']),
  message: z.string(),
});
export type Warning = z.infer<typeof zWarning>;

export const zQuote = z.object({
  quoteId: z.string(),
  side: zSide,
  inputMint: zPubkey,
  inputSymbol: z.string(),
  inputDecimals: z.number().int(),
  outputMint: zPubkey,
  outputSymbol: z.string(),
  outputDecimals: z.number().int(),
  inputAmount: zAmount,
  expectedOutput: zAmount,
  minimumOutput: zAmount,
  slippageBps: z.number().int(),
  routeLegs: z.array(zRouteLeg),
  intermediateMint: zPubkey.nullable(),
  intermediateSymbol: z.string().nullable(),
  intermediateAmount: zAmount.nullable(),
  /** combined across legs */
  priceImpactBps: z.number().int(),
  /** lamports per raw token ×1e18 actually paid/received, when SOL is one end of the route */
  effectivePriceLamportsX18: x18.nullable(),
  platformFees: z.array(z.object({ mint: zPubkey, symbol: z.string(), amount: zAmount, lamportsEquivalent: zAmount })),
  platformFeeLamportsEquivalent: zAmount,
  networkFeeEstimate: zAmount,
  quoteSlot: z.number().int(),
  quotedAt: iso,
  expiresAt: iso,
  warnings: z.array(zWarning),
});
export type Quote = z.infer<typeof zQuote>;

export const zInstructionSummary = z.object({
  program: z.string(),
  title: z.string(),
  details: z.array(z.object({ label: z.string(), value: z.string() })),
  irreversible: z.boolean(),
});

export const zBalanceDeltaView = z.object({ owner: z.string(), mint: zPubkey, symbol: z.string(), decimals: z.number().int(), delta: zSignedAmount });

export const zTxErrorView = z.object({ code: z.string(), message: z.string(), failureClass: z.string(), instructionIndex: z.number().int().nullable() });

export const zSimulationView = z.object({
  ok: z.boolean(),
  error: zTxErrorView.nullable(),
  balanceDeltas: z.array(zBalanceDeltaView),
  logs: z.array(z.string()),
  feeLamports: zAmount,
  slot: z.number().int(),
});
export type SimulationView = z.infer<typeof zSimulationView>;

/**
 * An unsigned transaction for the wallet. The client MUST recompute `txSignBytes(tx)` and
 * render `describeInstruction` from `tx` itself rather than trusting `summary`.
 */
export const zUnsignedTx = z.object({
  tx: zSimTransaction,
  signBytesBase64: z.string(),
  summary: z.array(zInstructionSummary),
  lastValidSlot: z.number().int(),
  simulation: zSimulationView,
});
export type UnsignedTx = z.infer<typeof zUnsignedTx>;

export const zTradeTransactionRequest = z.object({ quoteId: z.string(), wallet: zPubkey });
export const zVerifyRequest = z.object({ signature: z.string().min(64).max(100) });

export const zTradeVerification = z.object({
  signature: z.string(),
  state: z.enum(['CONFIRMED', 'FAILED', 'NOT_FOUND']),
  slot: z.number().int().nullable(),
  error: zTxErrorView.nullable(),
  /** derived from chain data, not from the quote */
  balanceDeltas: z.array(zBalanceDeltaView),
  trade: zTrade.nullable(),
});
export type TradeVerification = z.infer<typeof zTradeVerification>;

// ---------- rpc facade ----------

export const zRpcStatus = z.object({
  cluster: z.enum(CLUSTERS),
  slot: z.number().int(),
  blockhash: z.string(),
  lastValidSlot: z.number().int(),
  slotMs: z.number().int(),
  tradingEnabled: z.boolean(),
  faucetEnabled: z.boolean(),
  operator: zPubkey,
});
export type RpcStatus = z.infer<typeof zRpcStatus>;

export const zRpcSimulateRequest = z.object({ tx: zSimTransaction });
export const zRpcSendResult = z.object({ signature: z.string(), slot: z.number().int() });
export const zRpcSignatureStatus = z.object({
  signature: z.string(),
  state: z.enum(['CONFIRMED', 'FAILED', 'NOT_FOUND']),
  slot: z.number().int().nullable(),
  error: zTxErrorView.nullable(),
  balanceDeltas: z.array(zBalanceDeltaView),
  summary: z.array(zInstructionSummary),
  blockTime: iso.nullable(),
});
export type RpcSignatureStatus = z.infer<typeof zRpcSignatureStatus>;

export const zWalletAccounts = z.object({
  wallet: zPubkey,
  lamports: zAmount,
  tokens: z.array(z.object({
    mint: zPubkey, symbol: z.string(), name: z.string(), decimals: z.number().int(), amount: zAmount,
    kind: zMarketKind, humanSlug: z.string(),
  })),
});
export type WalletAccounts = z.infer<typeof zWalletAccounts>;

// ---------- launch ----------

export const zLaunchInput = z.object({
  humanSlug: zHumanKey,
  relationship: z.enum(['COMMUNITY_ASSOCIATED', 'AUTHORIZED']),
  authorizationId: z.string().nullable(),
  name: z.string().min(1).max(40),
  symbol: zSymbol,
  description: z.string().max(600),
  imageSeed: z.string().max(64).optional(),
  links: z.array(z.object({ label: z.string().max(30), url: z.string().url().max(200) })).max(5).optional(),
  curve: z.object({ virtualQuoteReserve: zAmount, graduationThreshold: zAmount, feeBps: z.number().int() }),
  /** optional creator first buy, paid in SOL and routed through the human market in the same atomic transaction */
  initialBuyLamports: zAmount,
  slippageBps: z.number().int().min(0).max(5000),
  /** the launcher acknowledges the relationship disclosure shown in the wizard */
  disclosureAccepted: z.boolean(),
});
export type LaunchInput = z.infer<typeof zLaunchInput>;

export const zLaunchDraft = z.object({
  id: z.string(),
  wallet: zPubkey,
  input: zLaunchInput.partial(),
  status: z.enum(['DRAFT', 'LAUNCHED']),
  mint: zPubkey.nullable(),
  createdAt: iso,
  updatedAt: iso,
});
export type LaunchDraft = z.infer<typeof zLaunchDraft>;

export const zLaunchQuote = z.object({
  valid: z.boolean(),
  issues: z.array(z.object({ field: z.string(), code: z.string(), message: z.string() })),
  human: zHumanRef.nullable(),
  relationship: zRelationshipLabel.nullable(),
  salt: z.string(),
  mint: zPubkey.nullable(),
  poolAddress: zPubkey.nullable(),
  curve: z.object({
    virtualQuoteReserve: zAmount,
    graduationThreshold: zAmount,
    feeBps: z.number().int(),
    quoteSymbol: z.string(),
    initialPriceX18: x18,
    initialPriceLamportsX18: x18,
    initialMarketCapLamports: zAmount,
    graduationLamportsEquivalent: zAmount,
  }).nullable(),
  feeSplit: z.array(zFeeRecipient),
  graduatedFeeBps: z.number().int(),
  graduatedFeeSplit: z.array(zFeeRecipient),
  costs: z.object({ networkFeeLamports: zAmount, initialBuyLamports: zAmount, totalLamports: zAmount }),
  initialBuy: zQuote.nullable(),
  /** settings that cannot be changed after signature */
  irreversible: z.array(z.string()),
  warnings: z.array(zWarning),
});
export type LaunchQuote = z.infer<typeof zLaunchQuote>;

export const zLaunchQuoteRequest = z.object({ wallet: zPubkey, input: zLaunchInput, salt: z.string().optional() });
export const zLaunchTransactionRequest = z.object({ wallet: zPubkey, draftId: z.string(), input: zLaunchInput, salt: z.string() });
export const zLaunchTransaction = z.object({ draftId: z.string(), mint: zPubkey, poolAddress: zPubkey, unsigned: zUnsignedTx });
export const zLaunchVerification = z.object({
  signature: z.string(),
  state: z.enum(['CONFIRMED', 'FAILED', 'NOT_FOUND']),
  error: zTxErrorView.nullable(),
  coin: zCoinSummary.nullable(),
});
export type LaunchVerification = z.infer<typeof zLaunchVerification>;

// ---------- identity & consent ----------

export const zEvidenceCategory = z.enum(['SOCIAL_ACCOUNT_PROOF', 'DOMAIN_PROOF', 'REPRESENTATIVE_LETTER', 'VIDEO_ATTESTATION', 'OTHER']);

export const zClaimInput = z.object({
  evidenceCategory: zEvidenceCategory,
  /** a reference (URL / ticket id) — never a raw identity document */
  evidenceRef: z.string().min(3).max(500),
  statement: z.string().max(1000),
  representative: z.boolean(),
});

export const zClaimView = z.object({
  id: z.string(),
  human: zHumanRef,
  claimantWallet: zPubkey,
  status: z.enum(['SUBMITTED', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'APPEALED', 'WITHDRAWN']),
  evidenceCategory: zEvidenceCategory,
  /** only returned to the claimant and to admins */
  evidenceRef: z.string().nullable(),
  statement: z.string(),
  representative: z.boolean(),
  decisionReason: z.string().nullable(),
  reviewedBy: z.string().nullable(),
  createdAt: iso,
  updatedAt: iso,
  history: z.array(z.object({ at: iso, actor: z.string(), action: z.string(), note: z.string().nullable() })),
});
export type ClaimView = z.infer<typeof zClaimView>;

export const zAuthorizationInput = z.object({
  grantee: zPubkey,
  scope: zAuthorizationScope,
  mint: zPubkey.nullable(),
  expiresAt: iso.nullable(),
});
export const zPreparedAuthorization = z.object({ authorizationId: z.string(), unsigned: zUnsignedTx });
export const zPreparedTx = z.object({ unsigned: zUnsignedTx });

export const zAssociationRequestInput = z.object({
  mint: zPubkey,
  requestedStatus: z.enum(['AUTHORIZED', 'OFFICIAL_PARTNERSHIP']),
  note: z.string().max(600),
});
export const zAssociationRequest = z.object({
  id: z.string(),
  human: zHumanRef,
  requesterWallet: zPubkey,
  mint: zPubkey,
  mintSymbol: z.string(),
  requestedStatus: z.enum(['AUTHORIZED', 'OFFICIAL_PARTNERSHIP']),
  note: z.string(),
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN']),
  createdAt: iso,
  decidedAt: iso.nullable(),
});
export type AssociationRequest = z.infer<typeof zAssociationRequest>;

export const zReportType = z.enum(['IMPERSONATION', 'UNAUTHORIZED_ASSOCIATION', 'IDENTITY_DISPUTE', 'RIGHTS_COMPLAINT', 'COMPROMISED_WALLET', 'OTHER']);
export const zReportInput = z.object({
  type: zReportType,
  humanSlug: zHumanKey.optional(),
  mint: zPubkey.optional(),
  details: z.string().min(10).max(2000),
  contact: z.string().max(200).optional(),
});
export const zReportView = z.object({
  id: z.string(),
  type: zReportType,
  humanSlug: z.string().nullable(),
  mint: z.string().nullable(),
  reporterWallet: z.string().nullable(),
  details: z.string(),
  status: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']),
  resolution: z.string().nullable(),
  createdAt: iso,
  updatedAt: iso,
});
export type ReportView = z.infer<typeof zReportView>;

// ---------- ecosystems ----------

export const zEcosystemSummary = z.object({
  human: zHumanRef,
  rank: z.number().int(),
  coinCount: z.number().int(),
  officialCoinCount: z.number().int(),
  collaborationCount: z.number().int(),
  volume24hLamports: zAmount,
  liquidityLamports: zAmount,
  marketCapLamports: zAmount,
  traders24h: z.number().int(),
});
export type EcosystemSummary = z.infer<typeof zEcosystemSummary>;

export const zGraphNode = z.object({
  id: z.string(),
  type: z.enum(['HUMAN', 'COIN']),
  root: z.boolean(),
  label: z.string(),
  symbol: z.string().nullable(),
  slug: z.string().nullable(),
  mint: z.string().nullable(),
  identityStatus: zIdentityStatus.nullable(),
  avatarSeed: z.string(),
  marketCapLamports: zAmount,
  volume24hLamports: zAmount,
  change24hBps: z.number().int(),
});
export type GraphNode = z.infer<typeof zGraphNode>;

export const zGraphEdge = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  relationshipType: z.enum(['COIN_ASSOCIATION', 'COLLABORATION']),
  /** RelationshipStatus for coin associations; PROPOSED | ACTIVE | REVOKED for collaborations */
  status: z.string(),
  /** drives the line style; never inferred from colour alone */
  lineStyle: z.enum(['official', 'unofficial', 'pending', 'revoked']),
  authorizationId: z.string().nullable(),
  since: iso,
  revokedAt: iso.nullable(),
});
export type GraphEdge = z.infer<typeof zGraphEdge>;

export const zEcosystemGraph = z.object({
  rootId: z.string(),
  nodes: z.array(zGraphNode),
  edges: z.array(zGraphEdge),
  metrics: zEcosystemSummary,
  /** when graph metrics were last reconciled against indexed source data */
  reconciledAt: iso,
});
export type EcosystemGraph = z.infer<typeof zEcosystemGraph>;

export const zActivityItem = z.object({
  id: z.string(),
  type: z.enum(['TRADE', 'LAUNCH', 'GRADUATION', 'RELATIONSHIP', 'AUTHORIZATION', 'CLAIM', 'COLLABORATION', 'REWARD']),
  at: iso,
  slot: z.number().int().nullable(),
  signature: z.string().nullable(),
  title: z.string(),
  detail: z.string(),
  mint: z.string().nullable(),
  humanSlug: z.string().nullable(),
  wallet: z.string().nullable(),
});
export type ActivityItem = z.infer<typeof zActivityItem>;

export const zCollaborationInput = z.object({ humanSlugA: zHumanKey, humanSlugB: zHumanKey, note: z.string().max(600) });
export const zPreparedCollaboration = z.object({ collabId: z.string(), unsigned: zUnsignedTx });

// ---------- attention ----------

export const zAttentionSourceMetric = z.object({
  provider: z.string(),
  metric: z.string(),
  value: z.number(),
  unit: z.string(),
  sourceTimestamp: iso,
  simulated: z.boolean(),
});

export const zAttentionComponent = z.object({
  key: z.enum(['attention', 'momentum', 'community', 'market']),
  label: z.string(),
  definition: z.string(),
  value: score,
  change: z.object({ h1: z.number().nullable(), h24: z.number().nullable(), d7: z.number().nullable(), d30: z.number().nullable() }),
  coverage: unit,
  sources: z.array(zAttentionSourceMetric),
});

export const zAttentionSnapshot = z.object({
  human: zHumanRef,
  modelVersion: z.string(),
  capturedAt: iso,
  components: z.array(zAttentionComponent),
  composite: z.object({ value: score, formula: z.string() }).nullable(),
  confidence: unit,
  coverage: unit,
  simulated: z.boolean(),
  disclaimer: z.string(),
});
export type AttentionSnapshot = z.infer<typeof zAttentionSnapshot>;

export const zAttentionHistoryPoint = z.object({
  t: iso, attention: score, momentum: score, community: score, market: score, composite: score.nullable(), confidence: unit,
});
export const zAttentionHistory = z.object({
  humanId: z.string(),
  modelVersion: z.string(),
  window: z.enum(['24h', '7d', '30d']),
  points: z.array(zAttentionHistoryPoint),
});
export type AttentionHistory = z.infer<typeof zAttentionHistory>;

export const zLeaderboardRow = zAttentionBrief.extend({ rank: z.number().int(), human: zHumanRef });
export type LeaderboardRow = z.infer<typeof zLeaderboardRow>;
export const zLeaderboardQuery = z.object({
  sort: z.enum(['attention', 'momentum', 'community', 'market', 'composite']).optional(),
  category: z.enum(HUMAN_CATEGORIES).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const zLeaderboard = z.object({ modelVersion: z.string(), sort: z.string(), capturedAt: iso.nullable(), rows: z.array(zLeaderboardRow) });

export const zAttentionModel = z.object({
  version: z.string(),
  formula: z.string(),
  components: z.array(z.object({ key: z.string(), label: z.string(), definition: z.string(), sources: z.array(z.string()), normalization: z.string() })),
  safeguards: z.array(z.string()),
  limitations: z.array(z.string()),
  changelog: z.array(z.object({ version: z.string(), date: z.string(), note: z.string() })),
});
export type AttentionModel = z.infer<typeof zAttentionModel>;

// ---------- rewards ----------

export const zReconciliation = z.object({
  status: z.enum(['MATCHED', 'VARIANCE', 'PENDING']),
  checkedAt: iso.nullable(),
  variance: z.array(z.object({ mint: z.string(), ledger: zAmount, chain: zAmount })),
});

export const zRewardsView = z.object({
  wallet: zPubkey,
  balances: z.array(zRewardBalance),
  humanVaults: z.array(z.object({ human: zHumanRef, canClaim: z.boolean(), balances: z.array(zRewardBalance) })),
  totalClaimableLamportsEquivalent: zAmount,
  reconciliation: zReconciliation,
});
export type RewardsView = z.infer<typeof zRewardsView>;

export const zRewardLedgerEntry = z.object({
  id: z.string(),
  type: z.enum(['ACCRUAL', 'CLAIM']),
  role: z.enum(['CREATOR', 'HUMAN', 'PROTOCOL']).nullable(),
  recipient: z.string(),
  humanSlug: z.string().nullable(),
  mint: zPubkey,
  symbol: z.string(),
  amount: zAmount,
  pool: z.string().nullable(),
  signature: z.string(),
  slot: z.number().int(),
  at: iso,
  feeConfigVersion: z.number().int().nullable(),
});
export type RewardLedgerEntry = z.infer<typeof zRewardLedgerEntry>;

export const zClaimTransactionRequest = z.object({ wallet: zPubkey, mint: zPubkey, humanSlug: zHumanKey.optional() });

export const zDistribution = z.object({
  pool: zPubkey,
  kind: zMarketKind,
  status: zMarketStatus,
  version: z.number().int(),
  effectiveSlot: z.number().int(),
  feeBps: z.number().int(),
  feeAssetMint: zPubkey,
  feeAssetSymbol: z.string(),
  denominatorBps: z.literal(10000),
  recipients: z.array(zFeeRecipient),
  postGraduation: z.object({ feeBps: z.number().int(), recipients: z.array(zFeeRecipient) }),
  roundingPolicy: z.string(),
  updateAuthority: z.string(),
  timelocked: z.boolean(),
  unclaimedPolicy: z.string(),
});
export type Distribution = z.infer<typeof zDistribution>;

// ---------- portfolio / overview / search / studio ----------

export const zPortfolio = z.object({
  wallet: zPubkey,
  lamports: zAmount,
  holdings: z.array(z.object({
    mint: zPubkey, symbol: z.string(), name: z.string(), kind: zMarketKind, humanSlug: z.string(), imageSeed: z.string(),
    amount: zAmount, priceLamportsX18: x18, valueLamports: zAmount, change24hBps: z.number().int(),
  })),
  totalValueLamports: zAmount,
});
export type Portfolio = z.infer<typeof zPortfolio>;

export const zOverview = z.object({
  stats: z.object({
    volume24hLamports: zAmount,
    trades24h: z.number().int(),
    activeTraders24h: z.number().int(),
    humans: z.number().int(),
    coins: z.number().int(),
    graduated: z.number().int(),
    liquidityLamports: zAmount,
  }),
  trendingHumans: z.array(zHumanSummary),
  trendingCoins: z.array(zCoinSummary),
  newLaunches: z.array(zCoinSummary),
  ecosystems: z.array(zEcosystemSummary),
  recentTrades: z.array(zTrade),
  attentionMovers: z.array(zLeaderboardRow),
});
export type Overview = z.infer<typeof zOverview>;

export const zSearchResults = z.object({
  humans: z.array(zHumanRef),
  coins: z.array(z.object({ mint: zPubkey, symbol: z.string(), name: z.string(), humanSlug: z.string(), humanName: z.string(), relationship: zRelationshipStatus, imageSeed: z.string() })),
});
export type SearchResults = z.infer<typeof zSearchResults>;

export const zStudio = z.object({
  wallet: zPubkey,
  /** humans this wallet is the verified authority for */
  humans: z.array(zHumanSummary),
  claims: z.array(zClaimView),
  authorizationsGranted: z.array(zAuthorizationView),
  authorizationsReceived: z.array(zAuthorizationView),
  incomingRequests: z.array(zAssociationRequest),
  outgoingRequests: z.array(zAssociationRequest),
  coinsCreated: z.array(zCoinSummary),
  collaborations: z.array(zCollaborationView),
});
export type Studio = z.infer<typeof zStudio>;

// ---------- auth ----------

export const zNonceRequest = z.object({ wallet: zPubkey });
export const zNonceResponse = z.object({ nonce: z.string(), message: z.string(), expiresAt: iso });
export const zAuthVerifyRequest = z.object({ wallet: zPubkey, nonce: z.string(), signature: z.string() });
export const zSession = z.object({ wallet: zPubkey, roles: z.array(z.enum(['USER', 'ADMIN'])), expiresAt: iso });
export type Session = z.infer<typeof zSession>;
export const zSessionState = z.object({ session: zSession.nullable() });

// ---------- admin / ops ----------

export const zClaimDecision = z.object({
  decision: z.enum(['START_REVIEW', 'APPROVE', 'REJECT', 'MARK_DISPUTED']),
  reason: z.string().min(3).max(1000),
});
export const zReportResolution = z.object({ status: z.enum(['RESOLVED', 'DISMISSED']), resolution: z.string().min(3).max(1000) });
export const zModerationInput = z.object({
  action: z.enum(['FLAG', 'HIDE', 'RESTORE', 'REVOKE_RELATIONSHIP', 'PAUSE_MARKET', 'RESUME_MARKET']),
  reason: z.string().min(3).max(1000),
});
export const zAdminAction = z.object({
  id: z.string(),
  admin: z.string(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  reason: z.string(),
  signature: z.string().nullable(),
  createdAt: iso,
});
export type AdminAction = z.infer<typeof zAdminAction>;

export const zOpsStatus = z.object({
  cluster: z.enum(CLUSTERS),
  slot: z.number().int(),
  tradingEnabled: z.boolean(),
  uptimeSec: z.number(),
  indexer: z.object({ cursor: z.number().int(), headSeq: z.number().int(), lag: z.number().int(), lastProcessedAt: iso.nullable(), quarantined: z.number().int(), parserVersion: z.string() }),
  quotes: z.object({ count: z.number().int(), p50Ms: z.number(), p95Ms: z.number(), expired: z.number().int() }),
  transactions: z.object({ confirmed: z.number().int(), failed: z.number().int(), byErrorCode: z.record(z.string(), z.number()) }),
  realtime: z.object({ clients: z.number().int(), eventsPublished: z.number().int() }),
  rewards: zReconciliation,
  db: z.object({ ok: z.boolean(), driver: z.string() }),
  /** true while the localnet market-activity simulator is producing trades */
  simulatedActivity: z.boolean(),
});
export type OpsStatus = z.infer<typeof zOpsStatus>;

export const zOk = z.object({ ok: z.literal(true) });
export { zId };
