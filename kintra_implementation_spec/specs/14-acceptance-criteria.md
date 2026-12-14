# 14 — Acceptance Criteria & Release Gates

## Launch
- [ ] Human association is validated against current authorization policy.
- [ ] Token mint and pool addresses are verified on-chain.
- [ ] Launch parameters are previewed before signature.
- [ ] Transaction simulation is available.
- [ ] Launch record is created only after confirmed verification.
- [ ] Duplicate verification requests are idempotent.

## Trading
- [ ] Buy route is correct for configured market topology.
- [ ] Sell route is correct for configured market topology.
- [ ] Atomicity is proven if product claims atomic execution.
- [ ] Quote includes both route legs.
- [ ] Effective SOL price is calculated with integer-safe math.
- [ ] Minimum output and slippage are enforced.
- [ ] Stale quote is rejected or rebuilt.
- [ ] Confirmed output is derived from chain data.
- [ ] Failures resolve to a visible state.

## Identity and consent
- [ ] Identity status and authorization status are separate.
- [ ] Verified identity does not imply endorsement.
- [ ] Official label requires scoped authorization.
- [ ] Revocation prevents future unauthorized actions.
- [ ] Disputes and admin decisions are audited.

## Ecosystem graph
- [ ] Every edge has a relationship type.
- [ ] Official and unofficial relationships are visually distinct.
- [ ] Revoked links remain historically auditable.
- [ ] Graph metrics reconcile to indexed source data.

## Rewards
- [ ] Fee sources and post-graduation behavior are documented.
- [ ] Recipient shares sum to exact denominator.
- [ ] Rounding policy is deterministic.
- [ ] Claims cannot exceed accrued balances.
- [ ] Duplicate claims are rejected.
- [ ] Ledger reconciles against chain.

## Attention
- [ ] Every metric has source and timestamp.
- [ ] Data coverage is exposed.
- [ ] Composite formula and version are documented.
- [ ] No attention metric is represented as a price oracle.

## Production
- [ ] Independent audit completed.
- [ ] Program IDs and authorities verified.
- [ ] RPC and indexer monitoring enabled.
- [ ] Backup/restore tested.
- [ ] Incident response runbook approved.
- [ ] Legal review completed.
- [ ] Mainnet rollout has explicit go/no-go approval.
