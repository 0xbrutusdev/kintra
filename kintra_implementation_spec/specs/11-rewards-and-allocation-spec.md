# 11 — Rewards & Community Allocation Specification

## 1. Fee accounting

Before implementing a new router, map the actual current FEAT/Meteora fee path:
- Fee source.
- Fee asset.
- Collection authority.
- Recipient accounts.
- Claim mechanism.
- Graduated-pool behavior.
- Rounding and dust.
- Existing payout worker.
- Historical reconciliation.

Do not assume the same fee distribution applies before and after graduation.

## 2. Reward configuration

A distribution configuration must define:
- Version.
- Effective slot/time.
- Eligible fee source.
- Denominator.
- Recipient wallet and role.
- Share in integer basis points or another exact integer unit.
- Rounding policy.
- Update authority.
- Whether updates are timelocked.
- Treatment of accrued but unclaimed rewards.

Recipient shares must sum exactly to the configured denominator.

## 3. Ledger

Use an append-only accounting ledger:
- Accrual event.
- Recipient.
- Asset mint.
- Amount in raw integer units.
- Source signature/event.
- Distribution version.
- Claim signature.
- Reconciliation status.

## 4. Claims

- Verify claimant wallet.
- Read on-chain entitlement.
- Build claim transaction.
- Simulate.
- User signs.
- Verify confirmed claim.
- Mark ledger event claimed idempotently.

## 5. Community allocation — later phase

Only implement after legal review and audited escrow design.

Specify:
- Contribution window.
- Accepted asset.
- Minimum/maximum contribution.
- Wallet and aggregate caps.
- Allocation formula.
- Oversubscription handling.
- Cancellation/refund conditions.
- Vesting schedule.
- Claim conditions.
- Administrative powers.
- Dispute and failure handling.

Do not market an allocation as an investment return or guaranteed profit. Jurisdiction-specific securities and consumer-protection review is required.
