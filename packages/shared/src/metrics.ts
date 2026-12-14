/**
 * Metric definitions. Spec 07 §3: "Every metric must have a definition, source and time window."
 * The UI renders these in an info popover next to every number, so a metric cannot be shown
 * without one.
 */
export interface MetricDef {
  label: string;
  definition: string;
  source: string;
  window: string;
}

export const METRICS = {
  priceSol: { label: 'Price (SOL)', definition: 'Effective SOL price of one token: pool spot price, composed with the human-token market price for community coins.', source: 'On-chain pool reserves (indexed)', window: 'Latest indexed slot' },
  priceQuote: { label: 'Price (quote)', definition: 'Pool spot price in the pool\'s own quote asset: quote reserve ÷ base reserve.', source: 'On-chain pool reserves (indexed)', window: 'Latest indexed slot' },
  marketCap: { label: 'Market cap', definition: 'Effective SOL price × fixed total supply (1,000,000,000). A spot valuation, not realisable liquidity.', source: 'On-chain pool reserves (indexed)', window: 'Latest indexed slot' },
  liquidity: { label: 'Liquidity', definition: 'Real (non-virtual) quote reserve held by the pool, valued in SOL.', source: 'On-chain pool reserves (indexed)', window: 'Latest indexed slot' },
  volume24h: { label: '24h volume', definition: 'Sum of the SOL-equivalent value of confirmed swaps touching this market.', source: 'Indexed confirmed trades', window: 'Rolling 24 hours' },
  change24h: { label: '24h change', definition: 'Change in effective SOL price versus the last trade at least 24 hours ago.', source: 'Indexed confirmed trades', window: 'Rolling 24 hours' },
  trades24h: { label: '24h trades', definition: 'Count of confirmed swaps touching this market.', source: 'Indexed confirmed trades', window: 'Rolling 24 hours' },
  holders: { label: 'Holders', definition: 'Wallets with a non-zero balance, excluding the bonding-curve pool.', source: 'Chain token accounts', window: 'Latest indexed slot' },
  concentration: { label: 'Top-10 concentration', definition: 'Share of circulating supply held by the ten largest wallets, excluding the pool.', source: 'Chain token accounts', window: 'At request time' },
  bondingProgress: { label: 'Bonding progress', definition: 'Real quote reserve ÷ graduation threshold. At 100% the pool graduates and the fee schedule changes.', source: 'On-chain pool reserves (indexed)', window: 'Latest indexed slot' },
  priceImpact: { label: 'Price impact', definition: 'How far this trade moves the pool price, per leg and combined across the route. Excludes fees.', source: 'Quote engine (integer math on pool reserves)', window: 'Quote slot' },
  ecosystemVolume: { label: 'Ecosystem volume', definition: 'Combined 24h volume of the human market and every community coin linked to the human.', source: 'Indexed confirmed trades', window: 'Rolling 24 hours' },
  activeTraders: { label: 'Active traders', definition: 'Distinct wallets with at least one confirmed swap.', source: 'Indexed confirmed trades', window: 'Rolling 24 hours' },
  attention: { label: 'Attention', definition: 'External public interest, normalised 0–100 within category. Descriptive only — not a price signal.', source: 'External attention providers (see source list)', window: 'Latest snapshot' },
  momentum: { label: 'Momentum', definition: 'Rate of change of attention versus its own trailing baseline, 0–100 (50 = unchanged).', source: 'Derived from attention history', window: '24h vs trailing 7d' },
  community: { label: 'Community activity', definition: 'Participation inside KINTRA: launches, distinct traders and holders across the ecosystem, 0–100.', source: 'KINTRA indexed activity', window: 'Rolling 24 hours' },
  market: { label: 'Market activity', definition: 'On-chain volume and liquidity across the ecosystem, 0–100. Reported separately from attention.', source: 'Indexed confirmed trades and pool reserves', window: 'Rolling 24 hours' },
  confidence: { label: 'Confidence', definition: 'Share of expected data sources that reported fresh data for this snapshot. Low confidence means missing or stale inputs.', source: 'Attention pipeline', window: 'Latest snapshot' },
  claimable: { label: 'Claimable', definition: 'Accrued fee share minus claimed amount, read from the reward router on-chain.', source: 'On-chain reward router', window: 'At request time' },
  indexerLag: { label: 'Indexer lag', definition: 'Confirmed transactions on the ledger that the indexer has not yet processed.', source: 'Indexer', window: 'Now' },
} as const satisfies Record<string, MetricDef>;

export type MetricKey = keyof typeof METRICS;

/** Standing risk disclosures (spec 08 §7). */
export const RISK_DISCLOSURES = [
  'Buying a community coin routes through two pools. Each has its own liquidity and price risk.',
  'Human-token liquidity may be shallow; the intermediate leg can move the effective SOL price.',
  'Community-coin liquidity may be shallow; price impact is nonlinear and grows with trade size.',
  'Graduation changes the fee schedule and may change the execution venue.',
  'A token being linked to a human profile does not mean that person endorses it. Check the relationship label.',
  'Attention metrics describe public interest. They are not predictions, recommendations or price signals.',
] as const;

export const RELATIONSHIP_COPY: Record<string, { label: string; short: string; disclosure: string }> = {
  COMMUNITY_ASSOCIATED: { label: 'Community · unofficial', short: 'Unofficial', disclosure: 'Created by a community member. The person has NOT authorized or endorsed this token.' },
  AUTHORIZATION_PENDING: { label: 'Authorization pending', short: 'Pending', disclosure: 'The creator has asked for authorization. Until it is granted, this token is unofficial.' },
  AUTHORIZED: { label: 'Authorized', short: 'Authorized', disclosure: 'The verified profile authority granted a scoped, revocable authorization for this specific token.' },
  OFFICIAL_PARTNERSHIP: { label: 'Official partnership', short: 'Official', disclosure: 'The verified profile authority declared an official partnership for this specific token. It can be revoked.' },
  REVOKED: { label: 'Authorization revoked', short: 'Revoked', disclosure: 'A previous authorization was revoked. The token is no longer authorized; history remains on-chain.' },
  EXPIRED: { label: 'Authorization expired', short: 'Expired', disclosure: 'A previous authorization has expired and was not renewed.' },
};

export const IDENTITY_COPY: Record<string, { label: string; disclosure: string }> = {
  UNCLAIMED: { label: 'Unclaimed profile', disclosure: 'Nobody has proven they are this person. The profile is community-maintained.' },
  CLAIM_REQUESTED: { label: 'Claim requested', disclosure: 'A wallet has requested this profile. The claim has not been reviewed.' },
  REVIEW_PENDING: { label: 'Claim under review', disclosure: 'A claim is being reviewed. Identity is not yet verified.' },
  IDENTITY_VERIFIED: { label: 'Identity verified', disclosure: 'KINTRA verified who controls this profile. Verification is NOT an endorsement of any linked token.' },
  DISPUTED: { label: 'Identity disputed', disclosure: 'Control of this profile is disputed. Treat all relationship labels with caution.' },
  REJECTED: { label: 'Claim rejected', disclosure: 'The most recent claim was rejected. The profile remains unclaimed.' },
};
