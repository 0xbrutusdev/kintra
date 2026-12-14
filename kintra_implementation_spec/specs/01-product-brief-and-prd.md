# 01 — Product Brief & PRD

## 1. Product summary

KINTRA is the proposed rebrand and evolution of into a Solana-native human-powered token ecosystem. The product connects human profiles, community-created tokens, liquidity markets, creator relationships, and transparent market discovery.

The differentiating concept is not merely launching a token against SOL. It is enabling a community token to be associated with a human-token market, creating a connected ecosystem of human profiles and independently traded community assets.

**Positioning:** Where humans become ecosystems.

**Product promise:** Discover people, explore their communities, launch transparently, and trade with clear market and relationship information.

## 2. Product principles

- **Consent before endorsement:** A profile claim, identity verification, or market association is not endorsement of every linked token.
- **Markets are independent:** Each community token has its own market risk, liquidity, and price discovery.
- **On-chain truth:** Balances, swaps, pool state, ownership and program-controlled rewards must be verified on-chain.
- **Transparent economics:** Fees, recipients, vesting and payout states must be inspectable.
- **No false certainty:** Attention scores are descriptive signals, not predictions or guaranteed trading signals.
- **Reuse before rebuild:** Retain validated Meteora and Solana infrastructure where appropriate.
- **Security before mainnet:** Devnet and simulation first; mainnet only after audits and operational sign-off.

## 3. Target users

### Traders
Need fast discovery, accurate SOL-denominated prices, route transparency, slippage controls, and reliable execution.

### Community launchers
Need to create a token, associate it with a human profile under clear rules, configure permitted launch parameters, and monitor market activity.

### Humans / creators / authorized representatives
Need to claim and manage profiles, approve specific associations, configure permitted revenue arrangements, and revoke future authorization.

### Community members
Need transparent launch information, allocation terms if offered, vesting, treasury activity, and creator relationship status.

### Platform operators
Need moderation, verification review, abuse response, indexing health, fee reconciliation, and audit trails.

## 4. Core user journeys

1. Discover a human profile.
2. Inspect identity status, authorization status, linked tokens and market data.
3. Open a community token and inspect its relationship label.
4. Buy or sell through the configured route.
5. Create a launch draft, select a human association, and prove required authorization.
6. Simulate and sign the launch transaction.
7. Verify launch and index the pool.
8. Manage profile, collaborations and reward settings when authorized.

## 5. MVP scope (P0)

- Rebrand and design system.
- Human profile directory and status labels.
- Human claim / review workflow.
- Community token launch under a valid human association.
- Two-hop buy/sell route, if validated by current contracts and SDK support.
- Effective SOL price and route breakdown.
- Transaction simulation and confirmed transaction verification.
- Live market data and trade history.
- Basic token detail / trading terminal.
- On-chain indexing and reconciliation.
- Admin verification and moderation console.
- Observability, rate limits and security controls.

## 6. Post-MVP scope (P1/P2)

- Human Ecosystem Graph.
- Human-to-human collaborations.
- Reward router improvements.
- Attention and discovery index.
- Community treasury and allocation/vesting.
- Advanced analytics and alerts.
- Public developer API.

## 7. Non-goals for initial release

- Building a new AMM.
- Custodial wallets or arbitrary platform custody.
- Unverified celebrity endorsement claims.
- Automated trading recommendations from attention metrics.
- Complex presale / fundraising features before legal and security review.
- Cross-chain launch support.
- Token governance that implies control over a human or their identity.

## 8. Product success metrics

Track quality and retention, not just launch count:

- Successful swap rate.
- Quote-to-confirmation conversion.
- Median quote latency.
- Transaction failure rate by failure class.
- Indexing lag.
- Active traders and repeat traders.
- Human profile claim completion rate.
- Percentage of linked tokens with clearly disclosed relationship status.
- Reward reconciliation variance.
- Support incidents per 1,000 trades.
- Verified creator retention.
- Ecosystem discovery-to-trade conversion.

Do not optimize solely for raw token launches or volume.

## 9. Functional requirements

### Human profiles
- Search, filter and view human profiles.
- Display claim state and verification evidence category.
- Distinguish verified identity, authorized association, official partnership and unclaimed profile.
- Show linked token relationships and history.
- Support claim review and appeals.

### Launch
- Validate human status and authorization scope.
- Validate mint, pool, curve and fee configuration.
- Preview all launch parameters before signing.
- Simulate transaction.
- Verify confirmed launch on-chain.
- Publish only after authoritative verification.

### Trading
- Show route legs and intermediate liquidity.
- Quote in SOL and human-token units.
- Show minimum received, price impact, fees and slippage.
- Build user-signed transaction.
- Verify actual output from confirmed transaction.
- Provide useful failure messages.

### Discovery
- Filter humans and coins by activity, volume, recency and category.
- Label attention data with source and timestamp.
- Distinguish market metrics from attention metrics.

## 10. Product/legal safeguards

The product must not imply that a human endorses a token without explicit, scoped authorization. Establish procedures for impersonation reports, takedown requests, disputed identity claims, revoked authorization, trademark/publicity-rights review, sanctions screening where applicable, and jurisdiction-specific legal review.
