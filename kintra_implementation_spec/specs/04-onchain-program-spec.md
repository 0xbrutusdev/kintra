# 04 — On-chain Program Specification

## 1. Strategy

Reuse Meteora DBC and DAMM programs for liquidity and market mechanics. Build custom Anchor programs only for product-specific guarantees that cannot be safely implemented as backend-only metadata.

Do not fork or reimplement an AMM as part of the initial scope.

## 2. Candidate programs

### A. Human Registry (only if on-chain enforcement is required)
Stores:
- Human profile identifier/hash.
- Current authority.
- Claim state.
- Authorization policy reference.
- Revocation nonce/version.
- Optional market association.

Instructions:
- `initialize_human`
- `set_authority`
- `update_claim_state`
- `authorize_association`
- `revoke_association`
- `close_or_archive` (only if safe and policy permits)

Invariant: only the current authorized authority may modify authorization state. Verification by the platform must not be represented as endorsement.

### B. Ecosystem Registry
Stores minimal relationship records:
- Human identifier.
- Token mint.
- Relationship type.
- Authorizing wallet or authority.
- Status and version.

Instructions:
- `register_coin_association`
- `update_relationship_status`
- `register_collaboration`
- `revoke_relationship`

Invariant: a relationship can be labeled official only with valid scoped authorization. Unofficial community association must remain possible only with clear UI disclosure and applicable policy review.

### C. Reward Router
Responsibilities:
- Validate recipient configuration.
- Account for eligible fees.
- Track claimable balances.
- Prevent double claims.
- Emit auditable events.

Instructions:
- `initialize_distribution`
- `record_fee` or approved CPI-based fee collection
- `update_distribution` with authority and timelock policy
- `claim`
- `pause` / `resume` under defined emergency authority

Invariant: total recipient shares must equal the configured denominator; rounding dust has a deterministic destination; claims cannot exceed accrued balance.

### D. Community Allocation and Vesting (later phase)
Responsibilities:
- Escrow deposits.
- Enforce contribution caps and time windows.
- Refund under defined conditions.
- Vest and claim allocations.

Instructions:
- `initialize_allocation`
- `contribute`
- `finalize`
- `refund`
- `claim_vested`

Invariant: total withdrawals never exceed deposits or finalized allocation; all state transitions are explicit and replay-safe.

## 3. Account design

Use PDAs with documented seeds and bump validation. Avoid unbounded account data. Store content hashes or references for off-chain metadata.

Every account must document:
- Owner program.
- PDA seeds.
- Mutability.
- Signer requirements.
- Rent payer.
- Close behavior.
- Upgrade/migration strategy.

## 4. Security requirements

- Checked arithmetic.
- Explicit integer units and decimals.
- Signer and authority validation.
- Account ownership validation.
- Token mint and token program validation.
- PDA derivation and bump validation.
- Reentrancy/CPI assumptions documented.
- Duplicate event/claim protection.
- No arbitrary CPI targets.
- No unchecked account deserialization.
- Upgrade authority governance and emergency policy.
- Fuzz/property tests for accounting invariants.

## 5. Required tests

- Unauthorized authority update rejected.
- Unauthorized official association rejected.
- Revoked association cannot be used.
- Invalid mint/program rejected.
- Fee shares not summing to denominator rejected.
- Rounding dust handled deterministically.
- Duplicate claim rejected.
- Claim above accrued balance rejected.
- Allocation cannot over-withdraw.
- Vesting cliff and schedule boundaries correct.
- Pause behavior tested.
- Upgrade/migration compatibility tested.

## 6. Deployment gates

Before mainnet:
- Pin program IDs and IDL versions.
- Verify deployed bytecode and upgrade authority.
- Independent audit.
- Reproducible build.
- Testnet soak period.
- Emergency runbook.
- Multisig / timelock policy where appropriate.
- Public documentation of authorities and program addresses.
