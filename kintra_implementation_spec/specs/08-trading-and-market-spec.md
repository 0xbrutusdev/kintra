# 08 — Trading & Market Specification

## 1. Core route concept

Validate the existing FEAT implementation before adopting this route as a fixed protocol requirement.

Proposed buy:
SOL → Human Token → Community Coin

Proposed sell:
Community Coin → Human Token → SOL

The two legs should execute atomically in one transaction if the selected program/SDK composition supports it. If not, do not present a non-atomic sequence as equivalent; explicitly redesign and disclose the execution risk.

## 2. Quote calculation

For a route with two legs:
- Leg 1: SOL input to human-token output.
- Leg 2: human-token input to community-token output.

The final quote must account for:
- Both curve states.
- Both fee schedules.
- Token decimals.
- Transfer fees, if applicable.
- Priority/network fees separately.
- Slippage on the full route.
- Intermediate token rounding.
- Quote slot and freshness.

Never calculate with JavaScript floating point. Use BN/bigint or exact decimal arithmetic and raw integer token units.

## 3. User-visible quote

Display:
- SOL input.
- Expected community-token output.
- Minimum output.
- Effective SOL price.
- Human-token intermediate amount.
- Price impact per leg and combined.
- Protocol fees.
- Network fee estimate.
- Slippage setting.
- Quote timestamp/slot.
- Liquidity warning.

## 4. Transaction lifecycle

States:
- Draft
- Quoted
- Simulating
- Simulation failed
- Awaiting signature
- Submitted
- Confirming
- Confirmed
- Failed
- Expired
- Unknown / reconciliation required

Never mark a trade complete on wallet submission alone.

## 5. Failure handling

Classify:
- Stale quote.
- Insufficient funds.
- Slippage exceeded.
- Pool state changed.
- Missing account.
- Invalid token/mint.
- RPC unavailable.
- Simulation error.
- User rejected signature.
- Blockhash expired.
- Program error.
- Confirmation timeout.

Provide retry only when safe. Rebuild transaction after stale blockhash or stale quote.

## 6. Market data

Index:
- Trades.
- Pool reserves/liquidity.
- Bonding-curve progress.
- Graduation state.
- Price snapshots.
- Holder distribution where available.
- Creator and fee destinations.

Display source timestamp and stale-data state. Never show cached data as live if the stream is delayed.

## 7. Risk disclosures

- Two pools introduce two sources of liquidity and price risk.
- Human-token liquidity may be shallow.
- Community-token liquidity may be shallow.
- Route price impact may be nonlinear.
- Graduation may change execution venue and fee mechanics.
- Token metadata and human association do not establish endorsement.
