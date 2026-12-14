/**
 * KINTRA shared constants.
 *
 * IMPORTANT: every economic number in this file is a LOCALNET DEFAULT used by the
 * simulated cluster. None of them is an approved mainnet parameter (spec README caveat 6,
 * spec 11 §1). They are versioned (`FEE_CONFIG_VERSION`) so they can be replaced.
 */

export const CLUSTERS = ['kintra-localnet', 'devnet', 'staging', 'mainnet-beta'] as const;
export type Cluster = (typeof CLUSTERS)[number];

/** Clusters on which trading may be enabled without explicit go/no-go approval. */
export const TRADING_ENABLED_CLUSTERS: readonly Cluster[] = ['kintra-localnet'];

export const API_PREFIX = '/api/v1';
export const SCHEMA_VERSION = 1;

/** Quote asset identifier for native SOL (wrapped-SOL mint address convention). */
export const NATIVE_MINT = 'So11111111111111111111111111111111111111112';
export const SOL_DECIMALS = 9;
export const TOKEN_DECIMALS = 6;
export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const TOKEN_UNIT = 1_000_000n;
/** Fixed supply of every human token and community coin: 1,000,000,000 tokens. */
export const TOKEN_TOTAL_SUPPLY = 1_000_000_000n * TOKEN_UNIT;

export const BPS_DENOMINATOR = 10_000n;
export const X18 = 10n ** 18n;

/** Simulated program identifiers. Prefixed `sim:` so they can never be mistaken for deployed program IDs. */
export const PROGRAMS = {
  system: 'sim:system',
  token: 'sim:token',
  faucet: 'sim:faucet',
  registry: 'sim:human-registry',
  ecosystem: 'sim:ecosystem-registry',
  dbc: 'sim:dbc',
  rewards: 'sim:reward-router',
  admin: 'sim:admin',
} as const;

export const SLOT_MS = 400;
export const BLOCKHASH_TTL_SLOTS = 150;
export const NETWORK_FEE_LAMPORTS = 5_000n;
export const QUOTE_TTL_MS = 20_000;
export const QUOTE_MAX_SLOT_AGE = 50;
export const MAX_SLIPPAGE_BPS = 5_000;
export const DEFAULT_SLIPPAGE_BPS = 100;
export const FAUCET_MAX_LAMPORTS = 100n * LAMPORTS_PER_SOL;

export const FEE_CONFIG_VERSION = 1;

/** Human market (human token / SOL) curve defaults. */
export const HUMAN_CURVE = {
  virtualQuoteReserve: 30n * LAMPORTS_PER_SOL,
  graduationThreshold: 85n * LAMPORTS_PER_SOL,
  feeBps: 100,
} as const;

/** Fee charged once a pool has graduated (different schedule on purpose — spec 11 §1). */
export const GRADUATED_FEE_BPS = 25;

/**
 * Community coin (coin / human token) curve presets, denominated in human-token raw units.
 * Sized so that at the human market's launch price (~3e-8 SOL per human token) a standard pool
 * starts with roughly 3 SOL of virtual depth — a 0.5 SOL buy moves it a few percent, not 200%.
 */
export const COIN_CURVE_PRESETS = {
  tight: { label: 'Tight', virtualQuoteReserve: 50_000_000n * TOKEN_UNIT, graduationThreshold: 100_000_000n * TOKEN_UNIT },
  standard: { label: 'Standard', virtualQuoteReserve: 100_000_000n * TOKEN_UNIT, graduationThreshold: 200_000_000n * TOKEN_UNIT },
  deep: { label: 'Deep', virtualQuoteReserve: 200_000_000n * TOKEN_UNIT, graduationThreshold: 500_000_000n * TOKEN_UNIT },
} as const;
export type CoinCurvePreset = keyof typeof COIN_CURVE_PRESETS;

export const COIN_CURVE_BOUNDS = {
  minVirtualQuoteReserve: 10_000_000n * TOKEN_UNIT,
  maxVirtualQuoteReserve: 500_000_000n * TOKEN_UNIT,
  /** graduationThreshold must be within [2x, 5x] of virtualQuoteReserve */
  minThresholdMultiple: 2n,
  maxThresholdMultiple: 5n,
  allowedFeeBps: [50, 100, 200] as readonly number[],
} as const;

export type RewardRole = 'CREATOR' | 'HUMAN' | 'PROTOCOL';
export type FeeSplit = readonly { role: RewardRole; bps: number }[];

/**
 * Fee splits, in basis points of the trade fee. Each split sums to exactly 10_000.
 * Rounding dust always goes to PROTOCOL (deterministic — spec 11 §2).
 * The HUMAN share accrues to a per-human vault that only a verified human authority can claim.
 */
export const FEE_SPLITS: Record<'HUMAN_BONDING' | 'COMMUNITY_BONDING' | 'GRADUATED', FeeSplit> = {
  HUMAN_BONDING: [
    { role: 'HUMAN', bps: 5_000 },
    { role: 'PROTOCOL', bps: 5_000 },
  ],
  COMMUNITY_BONDING: [
    { role: 'CREATOR', bps: 4_000 },
    { role: 'HUMAN', bps: 3_000 },
    { role: 'PROTOCOL', bps: 3_000 },
  ],
  GRADUATED: [
    { role: 'HUMAN', bps: 5_000 },
    { role: 'PROTOCOL', bps: 5_000 },
  ],
};
export const DUST_ROLE: RewardRole = 'PROTOCOL';

export const FEATURE_FLAGS = {
  /** P2 — disabled until legal review and audited escrow design (spec 11 §5). */
  communityAllocation: false,
  /** Anyone may launch an unofficial COMMUNITY_ASSOCIATED coin, with mandatory disclosure. */
  unofficialAssociation: true,
} as const;

export const ATTENTION_MODEL_VERSION = 'pulse-0.1.0';

export const HUMAN_CATEGORIES = [
  'creator', 'musician', 'athlete', 'founder', 'artist', 'scientist', 'gamer', 'writer', 'chef', 'filmmaker',
] as const;
export type HumanCategory = (typeof HUMAN_CATEGORIES)[number];

export const CANDLE_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const;
export type CandleInterval = (typeof CANDLE_INTERVALS)[number];
export const CANDLE_INTERVAL_SECONDS: Record<CandleInterval, number> = {
  '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400,
};
