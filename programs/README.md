# KINTRA on-chain programs

> **Status: UNAUDITED · UNDEPLOYED · PLACEHOLDER PROGRAM IDs · NOT FOR MAINNET.**
> These are program *sources*. Nothing here has been built for SBF, deployed, or executed on any
> cluster. See [Verification status](#verification-status) and [Deployment gates](#deployment-gates).

Real-cluster counterpart of the simulated cluster in `packages/shared` (`tx.ts`, `chain.ts`,
`math.ts`). Per spec 04 §1, liquidity and market mechanics are **reused from Meteora DBC / DAMM**;
no AMM is implemented here. The custom programs only provide guarantees that cannot safely live in
backend metadata.

## Inventory

| Crate | Spec | What it is | Placeholder program ID |
|---|---|---|---|
| `kintra-core` | 04 §4–5 | Dependency-free pure logic (fee split, claim ledger, authorization liveness, state machines, timelock). `#![forbid(unsafe_code)]`. Unit + property tested. | n/a (library) |
| `human_registry` | 04 §2.A, 09 | Human profile, authority, claim state, scoped authorizations. | `CYNZWLjYuG9wELXApn9RJTVCohPnrmiaf1RjrstxPrVj` |
| `ecosystem_registry` | 04 §2.B, 09 | Token ↔ human relationship records, human ↔ human collaborations. | `A9pFU1rtaJvpxv53TwLGZeCuDCSpKYKnNbuFvKiUewnK` |
| `reward_router` | 04 §2.C, 11 | Fee vaults, versioned recipient shares, claims. | `G9vQa6tN29RqdbLYCCxsT9WXnoXfA4TR7iQSUV5Efs4S` |
| Program D — community allocation & vesting | 04 §2.D, 11 §5 | **DEFERRED. Not implemented.** | — |

The IDs are `sha256("kintra-placeholder-program-id:<name>")` in base58. Nobody holds a keypair for
them; they exist only because `declare_id!` needs a valid key. Each is marked
`// PLACEHOLDER — not deployed` in source and in `Anchor.toml`.

Toolchain: `anchor-lang = "=1.2.2"`, `anchor-spl = "=1.2.2"` (latest stable on crates.io when
written; 2.0.0 was still a release candidate), Rust 1.95.

```
programs/
  Cargo.toml  Anchor.toml
  kintra-core/         src/{fees,claims,authorization,relationship,collaboration,timelock,error}.rs  tests/properties.rs
  human_registry/      src/{lib,state,errors,events}.rs
  ecosystem_registry/  src/{lib,state,errors,events}.rs
  reward_router/       src/{lib,state,errors,events}.rs
  tests/               *.ts — integration test PLAN (pending cases only)
```

## Verification status

| What | Status |
|---|---|
| `cargo test -p kintra-core` | **Run, passing**: 38 unit tests + 18 property tests (proptest, 1 000–4 000 cases each). |
| `cargo check --workspace` (host target `x86_64-pc-windows-gnu`) | **Run, passing, 0 warnings** for all three Anchor crates. Also passes with `--features idl-build`. |
| `cargo clippy` | **Not run** (clippy component not installed). |
| `anchor build` / `cargo build-sbf` (SBF target) | **Not run.** Solana CLI and Anchor CLI were not available. SBF-only failure modes (4 KB stack frames, compute budget, binary size) are therefore unchecked. |
| IDL generation | **Not run.** No IDL exists yet. |
| `Anchor.toml` | **Never parsed** by the Anchor CLI. |
| Integration tests (`tests/*.ts`) | **Plan only.** Every case is a pending test; none has a body; none has ever run. |
| Any instruction executed on any validator | **Never.** |
| Audit | **None.** |

A host `cargo check` proves the code type-checks against Anchor 1.2.2. It does not prove the
programs behave correctly on-chain.

## Shared conventions

* **Arithmetic**: `checked_*` only; no `as` casts on amounts; widening via `u128::from`, narrowing
  via `u64::try_from`. Workspace release profile sets `overflow-checks = true`.
* **Units**: all amounts are raw integer token units of the relevant mint. Shares are basis points,
  denominator `10_000`. Time is unix seconds (`Clock::unix_timestamp`) for expiries and slots for
  timelocks.
* **Accounts**: every account is a PDA with documented seeds, canonical bump stored in the account
  and re-validated with `bump = account.bump` on every use; all are `InitSpace`-bounded.
* **No account is ever closed** in v1 (see each account's "Close" column for why).
* **Config initialization** in every program requires the signer to be the program's **upgrade
  authority**, verified against the BPF-upgradeable-loader `ProgramData` account. This prevents
  front-running of `initialize_config`.
* **CPI targets** are only the System Program and (router only) the classic SPL Token program,
  both pinned by `Program<'info, _>` types. No program ID is ever taken from instruction data.
* **Cross-program reads** (`ecosystem_registry` and `reward_router` reading `human_registry`
  accounts) use typed `Account<'info, T>` (Anchor checks owner program + discriminator) **and**
  re-derive the PDA with `seeds::program = human_registry::ID`.
* **Upgrade / migration strategy**: 8-byte Anchor discriminator, fields append-only. A layout
  change requires a new account type plus an explicit migration instruction; never reinterpret
  existing bytes. Not yet exercised (see deployment gates).

---

## Program A — `human_registry`

### Accounts

| Account | PDA seeds | Owner | Mutability | Created by (signer) | Rent payer | Close |
|---|---|---|---|---|---|---|
| `RegistryConfig` | `["config"]` | `human_registry` | `admin` via `update_config`; `pause_authority` via `set_paused` | program upgrade authority | upgrade authority | Never |
| `HumanProfile` | `["human", human_key_hash]` (`human_key_hash = sha256(humanKey)`) | `human_registry` | `authority`/`claim_state`/`policy_ref`/`version`/`mint`/`archived`/counters | verification authority | verification authority | Never. `archive_human` sets a permanent flag; closing would allow re-initialization and resurrect stale references |
| `Authorization` | `["authorization", human_profile, authorization_id]` | `human_registry` | Immutable except one-way `revoked*` fields | the human's current authority | the human's authority | Never. Keeps audit history; an id can never be reused |

`HumanProfile` fields: `human_key_hash`, `metadata_hash`, `policy_ref` (authorization policy
reference), `authority: Option<Pubkey>`, `claim_state`, `version` (revocation nonce), `mint:
Option<Pubkey>` (optional market association), `archived`, `authorization_count`, slots, `bump`.
Only hashes are stored — never identity documents or personal data (spec 09 §6).

`Authorization` fields: `human`, `authorization_id`, `grantor`, `grantee`, `scope`
(`ProfileManagement | TokenAssociation | RewardRecipient | Collaboration`), `mint: Option<Pubkey>`,
`expires_at: Option<i64>`, `revoked`, `revoked_at`, `revoked_by`, `revoked_by_role`,
`issued_version`, `evidence_hash`, `created_slot`, `created_at`, `bump`.

### Instructions → authority

| Instruction | Required signer(s) | Blocked while paused | Notes |
|---|---|---|---|
| `initialize_config(admin, verification_authority, pause_authority)` | program upgrade authority | – | once |
| `update_config(...)` | `admin` | no | rotates all three authorities |
| `set_paused(paused)` | `pause_authority` | – | |
| `initialize_human(human_key_hash, metadata_hash, policy_ref)` | `verification_authority` | yes | creates `Unclaimed`, version 0 |
| `set_authority()` | current `authority` **and** the new authority | yes | profile must be verified + unarchived; bumps `version` |
| `update_claim_state(claim_state, authority, policy_ref)` | `verification_authority` | **no** | always bumps `version` |
| `set_market_association(mint)` | `verification_authority` | yes | set-once (addition to the spec's list, needed for the "optional market association" field) |
| `authorize_association(id, grantee, scope, mint, expires_at, evidence_hash)` | current `authority` | yes | profile must be verified + unarchived |
| `revoke_association()` | current `authority`, **or** the grantee, **or** `verification_authority` | **no** | one-way |
| `archive_human()` | current `authority` or `verification_authority` | **no** | spec's `close_or_archive`; archives, never closes; bumps `version` |

### Invariants

1. Only the profile's current authority can grant an authorization or hand over authority. The
   verification authority decides identity state and can revoke, but can never grant.
2. Every authority or claim-state change bumps `version`; an authorization is usable only while
   `issued_version == profile.version`, the profile is `IdentityVerified` and unarchived, and the
   grant is unrevoked and unexpired (`expires_at > now`; dead *at* the expiry second, matching
   `isAuthorizationLive` in `chain.ts`).
3. Identity verification is never endorsement. `IdentityVerified` says who controls a profile;
   it satisfies no authorization requirement anywhere in these programs.
4. Reducing privileges is always possible: revocation, claim-state changes and archive ignore the
   pause flag.

### Events

`ConfigInitialized`, `ConfigUpdated`, `PauseChanged`, `HumanInitialized`, `AuthorityChanged`,
`ClaimStateChanged`, `MarketAssociated`, `AuthorizationGranted`, `AuthorizationRevoked`,
`HumanArchived`.

### Error codes (`RegistryError`)

| Code | Name | Code | Name |
|---|---|---|---|
| 6000 | `Unauthorized` | 6009 | `InvalidExpiry` |
| 6001 | `NotUpgradeAuthority` | 6010 | `AuthorizationHumanMismatch` |
| 6002 | `InvalidProgramData` | 6011 | `AlreadyRevoked` |
| 6003 | `Paused` | 6012 | `MarketAlreadyAssociated` |
| 6004 | `HumanArchived` | 6013 | `InvalidConfigKey` |
| 6005 | `HumanNotVerified` | 6014 | `NoStateChange` |
| 6006 | `InvalidClaimState` | 6015 | `MathOverflow` |
| 6007 | `InvalidAuthority` | 6016 | `Internal` |
| 6008 | `InvalidGrantee` | | |

---

## Program B — `ecosystem_registry`

### Accounts

| Account | PDA seeds | Owner | Mutability | Created by (signer) | Rent payer | Close |
|---|---|---|---|---|---|---|
| `EcosystemConfig` | `["config"]` | `ecosystem_registry` | `admin`; `pause_authority` | program upgrade authority | upgrade authority | Never |
| `Relationship` | `["relationship", mint]` (one per mint) | `ecosystem_registry` | `status`, `authorization`, `set_by`, `set_by_role`, `version`, `updated_slot`; `human`/`mint`/`creator` immutable | coin creator + attestor (mint keypair or registrar) | coin creator | Never. `Revoked` is a status; closing would let the mint be re-registered to another human |
| `Collaboration` | `["collaboration", collab_id]` | `ecosystem_registry` | `status`, `approved_by`, `revoked_by`, `version`, `updated_slot` | human A's authority or live `Collaboration` delegate | proposer | Never. `Revoked` is terminal |

Read-only foreign accounts: `human_registry::HumanProfile` and `human_registry::Authorization`
(owner, discriminator and PDA derivation checked on every use).

### Instructions → authority

| Instruction | Required signer(s) | Blocked while paused | Notes |
|---|---|---|---|
| `initialize_config(admin, moderation_authority, registrar, pause_authority)` | program upgrade authority | – | once |
| `update_config(...)` | `admin` | no | |
| `set_paused(paused)` | `pause_authority` | – | |
| `register_coin_association(status)` | `creator` + `attestor` (the **mint keypair** or the `registrar`) | yes | `CommunityAssociated` freely; `Authorized` needs a live `TokenAssociation` authorization for `creator` + mint; `OfficialPartnership`/`Revoked` never |
| `update_relationship_status(new_status)` | to official: human's current authority (+ live authorization). Downgrade / revoke: human authority or `moderation_authority`. Lift revocation → `CommunityAssociated`: `moderation_authority` only | only upgrades to official | |
| `revoke_relationship()` | human authority or `moderation_authority` | **no** | |
| `sync_relationship()` | anyone | no | addition to the spec's list: revokes an official relationship whose recorded authorization is no longer live |
| `register_collaboration(collab_id, terms_hash)` | human A's authority or live `Collaboration` delegate | yes | A ≠ B, B unarchived |
| `approve_collaboration()` | human B's authority or live `Collaboration` delegate | yes | A must still be verified |
| `revoke_collaboration()` | either party (authority / delegate) or `moderation_authority` | **no** | terminal |

### Relationship state machine (`kintra_core::relationship`)

| From → To | Human authority | Moderator | Anyone (crank) |
|---|---|---|---|
| Community → Authorized / Official | yes, **with live authorization** | no | no |
| Authorized ↔ Official | yes, **with live authorization** | no | no |
| Authorized / Official → Community | yes | yes | no |
| Community → Revoked | yes | yes | no |
| Authorized / Official → Revoked | yes | yes | only if the authorization is **not** live |
| Revoked → Community | no | yes (appeal) | no |
| Revoked → Authorized / Official | no | no | no |
| X → X | rejected (`NoStateChange`) | | |

Off-chain statuses `AUTHORIZATION_PENDING` and `EXPIRED` (spec 09 §1) are not stored on-chain.

### Invariants

1. An official status (`Authorized`, `OfficialPartnership`) is only *entered* with a live, scoped
   authorization: owner program = `human_registry`, PDA re-derived, `authorization.human ==
   relationship.human`, grantee = coin creator, scope = `TokenAssociation`, mint scope matches,
   not expired, not revoked, `issued_version == profile.version`, profile verified + unarchived.
2. After registration only the human's own authority can move a relationship to an official
   status. Moderator and registrar cannot.
3. Unofficial `CommunityAssociated` registration stays open to any creator (spec 04 §2.B). **UIs
   must disclose it as unofficial** — the chain cannot enforce disclosure.
4. The stored status records the last transition; it is **not a live oracle**. An authorization
   may expire or be revoked later. Until someone runs `sync_relationship`, consumers (API,
   indexer, UI) must re-check authorization liveness before showing an official badge.
5. A collaboration is `Active` only after both humans consented.

### Events

`ConfigInitialized`, `ConfigUpdated`, `PauseChanged`, `RelationshipChanged` (registration has
`previous = None`), `CollaborationChanged`.

### Error codes (`EcosystemError`)

| Code | Name | Code | Name |
|---|---|---|---|
| 6000 | `Unauthorized` | 6012 | `AuthorizationScopeMismatch` |
| 6001 | `NotUpgradeAuthority` | 6013 | `AuthorizationMintMismatch` |
| 6002 | `InvalidProgramData` | 6014 | `AuthorizationRevoked` |
| 6003 | `Paused` | 6015 | `AuthorizationExpired` |
| 6004 | `InvalidConfigKey` | 6016 | `AuthorizationVersionStale` |
| 6005 | `InvalidAttestor` | 6017 | `AuthorizationAccountMismatch` |
| 6006 | `HumanMismatch` | 6018 | `AuthorizationStillLive` |
| 6007 | `HumanArchived` | 6019 | `NoStateChange` |
| 6008 | `HumanNotVerified` | 6020 | `InvalidTransition` |
| 6009 | `AuthorizationRequired` | 6021 | `SameHuman` |
| 6010 | `AuthorizationHumanMismatch` | 6022 | `MathOverflow` |
| 6011 | `AuthorizationGranteeMismatch` | 6023 | `Internal` |

---

## Program C — `reward_router`

### Accounts

| Account | PDA seeds | Owner | Mutability | Created by (signer) | Rent payer | Close |
|---|---|---|---|---|---|---|
| `RouterConfig` | `["config"]` | `reward_router` | `admin`; `emergency_authority` (pause flag only) | program upgrade authority | upgrade authority | Never |
| `Distribution` | `["distribution", market, fee_mint]` | `reward_router` | recipients via timelocked propose/apply by `update_authority`; totals in `record_fee`/`claim`; authorities by `admin`; pause flag by `emergency_authority` | config `admin` | admin | Never (vault may always hold unclaimed balances) |
| Vault (SPL token account) | `["vault", distribution]` | SPL Token program; token authority = the `Distribution` PDA; mint = `fee_mint` | balance changes only in `record_fee` (in) and `claim`/`claim_human` (out) | config `admin` (with the distribution) | admin | Never |
| `ClaimRecord` | `["claim", distribution, recipient_key]` | `reward_router` | `accrued` grows in `record_fee`; `claimed` grows in claims; `claimed <= accrued` | anyone (`open_claim`) | caller of `open_claim` | Never. Closing would reset `claimed` |

`Distribution` fields: `market`, `fee_mint`, `vault`, `update_authority`, `fee_authority`,
`version`, `effective_slot`, `recipients: Vec<Recipient>` (max 8; `{ key, role, bps }`),
`dust_index`, `timelock_slots`, `pending: Option<PendingUpdate>`, `paused`, `total_recorded`,
`total_claimed`, `fee_seq`, `bump`, `vault_bump`.

Recipient roles mirror `RewardRole` in `packages/shared`: `Creator`, `Human`, `Protocol`. For a
`Human` recipient, `key` is the human's `HumanProfile` address and the share is claimed with
`claim_human` by the profile's current verified authority (the on-chain analogue of the
simulator's per-human vault / `rewards.claim_human`). The router does not check at configuration
time that a `Human` key really is a `HumanProfile`; the admin must.

### Instructions → authority

| Instruction | Required signer(s) | Blocked while paused | Notes |
|---|---|---|---|
| `initialize_config(admin, emergency_authority, min_timelock_slots)` | program upgrade authority | – | once |
| `update_config(...)` | `admin` | no | |
| `pause()` / `resume()` | `emergency_authority` | – | global flag |
| `pause_distribution()` / `resume_distribution()` | `emergency_authority` | – | one distribution |
| `initialize_distribution(recipients, dust_index, timelock_slots, update_authority, fee_authority)` | `admin` | yes (global) | shares must sum to exactly 10 000 |
| `set_distribution_authorities(update_authority, fee_authority)` | `admin` | no | |
| `open_claim(recipient)` | anyone (payer) | no | empty ledger; confers nothing |
| `record_fee(amount, source_ref)` | distribution `fee_authority` | **yes** | remaining accounts: one writable `ClaimRecord` per recipient, in order |
| `propose_update_distribution(recipients, dust_index)` | `update_authority` | **yes** | replaces any pending proposal, restarts timelock |
| `cancel_update_distribution()` | `update_authority` | no | |
| `apply_update_distribution()` | `update_authority` | **yes** | only once `slot >= earliest_apply_slot` |
| `claim(amount: Option<u64>)` | the recipient wallet | **no — claims stay open** | `None` = everything claimable |
| `claim_human(amount: Option<u64>)` | the `HumanProfile`'s current authority (verified, unarchived) | **no — claims stay open** | |

### Fee split (identical to `splitFee` in `packages/shared/src/math.ts`)

```
share_i  = floor(fee * bps_i / 10_000)          for every recipient
dust     = fee - Σ share_i                        (0 <= dust < number of recipients)
share_d += dust                                   d = first PROTOCOL recipient (dust_index)
```

`Σ share_i == fee` exactly. Shares not summing to exactly 10 000 bps are rejected at
`initialize_distribution`, at `propose_update_distribution`, at `apply_update_distribution`, and
again inside every split.

### Invariants

1. Shares sum to exactly 10 000 bps; 1–8 recipients; distinct non-default keys; no zero share.
2. Rounding dust has one deterministic destination (the first `Protocol` recipient).
3. `claimed <= accrued` per recipient; a claim pays at most `accrued − claimed`; a repeated claim
   with no new accrual fails with `NothingToClaim`.
4. `vault balance >= total_recorded − total_claimed`, checked before every payout; a deposit must
   raise the vault balance by exactly the recorded amount (`UnexpectedVaultDelta` otherwise).
5. **Accrued-but-unclaimed balances survive a distribution update.** Accrual is stored per
   recipient key in `ClaimRecord`, not per version, and updates never touch `ClaimRecord`s:
   everything accrued under version N stays claimable in full by the version-N recipients; only
   fees recorded after `apply` follow version N+1.
6. Recipient changes are timelocked (`timelock_slots >= config.min_timelock_slots`, immutable per
   distribution) and announced by a `DistributionUpdateProposed` event.

### Pause policy (explicit choice)

`pause` blocks **inflows and configuration changes** (`initialize_distribution`, `record_fee`,
propose/apply). **`claim` and `claim_human` stay open while paused.**

Why: a claim only moves an amount already accrued to a recipient fixed at accrual time. Keeping
claims open means the emergency key can never freeze user funds, which also makes that key far
less valuable to compromise. The trade-off: pausing cannot stop payouts if an accrual bug has
already inflated a ledger. The solvency check limits the worst case to the vault of the affected
(market, mint) distribution. If the security review prefers "pause freezes claims too", it is a
two-line change in `pay_out`; this must be decided before audit, not inferred.

### Tokens

Classic SPL Token program only. `Program<'info, Token>`, `Account<'info, Mint>` and
`Account<'info, TokenAccount>` reject Token-2022 accounts by owner, which excludes transfer-fee,
transfer-hook and permanent-delegate extensions. Every token account is constrained on token
program, mint and authority. (`anchor-spl`'s `token_2022` cargo feature is enabled only because
Anchor's `init` codegen references it.)

A fee mint with a **freeze authority** can still freeze the vault. Mint properties must be
checked operationally before a distribution is created.

### Duplicate / replay protection

* Claims: the ledger (`claimed` only grows, bounded by `accrued`) makes a duplicate claim a
  no-value `NothingToClaim` failure.
* Fee records: `source_ref` is an audit reference, not a uniqueness key. Replaying `record_fee`
  cannot create value because each call must move `amount` real tokens into the vault. The
  off-chain collector must still deduplicate so the same collected fee is not deposited twice
  from its own funds. `fee_seq` numbers every accrual.

### Events

`ConfigInitialized`, `ConfigUpdated`, `PauseChanged`, `DistributionInitialized`,
`DistributionAuthoritiesChanged`, `ClaimOpened`, `FeeRecorded` (one per call), `FeeAccrued` (one
per recipient per call, including zero amounts), `DistributionUpdateProposed`,
`DistributionUpdateCancelled`, `DistributionUpdated`, `RewardClaimed`. Together they form the
append-only ledger of spec 11 §3.

### Error codes (`RouterError`)

| Code | Name | Code | Name |
|---|---|---|---|
| 6000 | `Unauthorized` | 6015 | `InvalidMint` |
| 6001 | `NotUpgradeAuthority` | 6016 | `InvalidVault` |
| 6002 | `InvalidProgramData` | 6017 | `ClaimRecordCountMismatch` |
| 6003 | `Paused` | 6018 | `InvalidClaimRecord` |
| 6004 | `InvalidConfigKey` | 6019 | `ClaimRecordNotWritable` |
| 6005 | `NoStateChange` | 6020 | `UnexpectedVaultDelta` |
| 6006 | `NoRecipients` | 6021 | `NothingToClaim` |
| 6007 | `TooManyRecipients` | 6022 | `ClaimExceedsAccrued` |
| 6008 | `ZeroShare` | 6023 | `AccountingInvariantViolated` |
| 6009 | `SharesDoNotSumToDenominator` | 6024 | `NoPendingUpdate` |
| 6010 | `DuplicateRecipient` | 6025 | `TimelockNotElapsed` |
| 6011 | `InvalidRecipient` | 6026 | `HumanArchived` |
| 6012 | `InvalidDustRecipient` | 6027 | `HumanNotVerified` |
| 6013 | `TimelockTooShort` | 6028 | `MathOverflow` |
| 6014 | `ZeroAmount` | 6029 | `Internal` |

Error numbers follow declaration order in each `errors.rs` and have not been confirmed against a
generated IDL.

---

## Composition with Meteora DBC

> **UNVALIDATED.** Nothing below has been checked against the real Meteora DBC / DAMM programs,
> SDK or the existing FEAT fee path. Spec 11 §1 requires mapping the actual fee path (source,
> asset, collection authority, recipient accounts, claim mechanism, graduated-pool behaviour,
> rounding, existing payout worker, historical reconciliation) **before** this router is adopted.
> Treat this section as a design intent to confirm or replace.

Intended flow:

1. **Launch.** The creator's launch transaction creates the DBC pool (Meteora program) and, in the
   same transaction, calls `ecosystem_registry::register_coin_association`. The mint keypair
   already signs DBC pool creation, so it doubles as `attestor`. *Assumption to confirm: the base
   mint is a transaction signer in the DBC pool-creation instruction that will be used.*
2. **Distribution setup.** The router `admin` creates one `Distribution` per (pool, fee mint) and
   opens the recipients' `ClaimRecord`s.
3. **Fee collection → `record_fee`.** A collector holding the pool's DBC fee-claim rights claims
   trading fees from DBC into its own token account, then calls `record_fee(amount, source_ref)`
   as `fee_authority`, ideally in the same transaction, with `source_ref` = a hash identifying
   the DBC claim. The router pulls exactly `amount` into the vault and accrues it.
4. **Claims.** Recipients call `claim` / `claim_human`.

Open questions that decide whether this design is even right:

* Which account receives DBC creator / partner trading fees, in which mint(s), and who may claim
  them? If fees arrive in both base and quote tokens, two distributions per pool are needed.
* Can the fee claimer be a PDA of this program (trust-minimized CPI collection) instead of an
  off-chain `fee_authority` key? As written, **`fee_authority` is trusted to forward everything
  it collects**; the router cannot detect fees claimed from DBC and never deposited.
* After graduation to DAMM the pool address and fee mechanics change (spec 11 §1: "do not assume
  the same fee distribution applies before and after graduation"). The design expects a separate
  `Distribution` for the graduated pool; unconfirmed.
* The `market` key is stored as an opaque address and never validated against a DBC pool layout.
* DBC already supports its own creator/partner fee split. Whether a custom router is needed at
  all should be decided after the fee-path audit.

The simulator's fee split presets (`FEE_SPLITS` in `constants.ts`) are **localnet defaults, not
approved economics** (spec README caveat 6). No share values are hard-coded in these programs.

## Deferred: Program D (community allocation & vesting)

Not implemented, by instruction. Spec 11 §5: "Only implement after legal review and audited
escrow design." Consequently these spec 04 §5 tests have no subject yet and are **not** covered:
"Allocation cannot over-withdraw" and "Vesting cliff and schedule boundaries correct". The
feature flag `communityAllocation` in `packages/shared` is `false`.

## Spec 04 §5 required tests — coverage

| Required test | Pure logic (`kintra-core`, run) | On-chain (`tests/*.ts`, **not run**) |
|---|---|---|
| Unauthorized authority update rejected | `authorization::tests::unauthorized_authority_update_rejected`, prop `only_current_authority_modifies_authorization_state` | planned |
| Unauthorized official association rejected | `relationship::tests::unauthorized_official_association_rejected`, prop `relationship_state_machine_invariants`, `authorization_liveness_is_exact` | planned |
| Revoked association cannot be used | `revoked_authorization_unusable`, `expired_authorization_unusable`, `stale_version_unusable`, `revoked_cannot_be_used`, prop `revoked_or_expired_authorization_never_live` | planned |
| Invalid mint/program rejected | n/a (Anchor account constraints) | planned only — **untested** |
| Fee shares not summing to denominator rejected | `shares_not_summing_to_denominator_rejected` (unit + prop), `off_by_one_shares_rejected` | planned |
| Rounding dust handled deterministically | `matches_typescript_split_fee_examples`, props `split_is_floor_plus_deterministic_dust`, `dust_only_affects_dust_recipient`, `split_conserves_fee` | planned |
| Duplicate claim rejected | `duplicate_claim_rejected` (unit + prop) | planned |
| Claim above accrued balance rejected | `claim_above_accrued_rejected`, prop `claim_never_exceeds_accrued`, `router_model_conserves_value` | planned |
| Allocation cannot over-withdraw | deferred (Program D) | deferred |
| Vesting cliff and schedule boundaries | deferred (Program D) | deferred |
| Pause behavior tested | n/a (handler-level) | planned only — **untested** |
| Upgrade/migration compatibility tested | n/a | planned only — **untested** |

## Running

```bash
cd programs
cargo test -p kintra-core      # unit + property tests (no Solana toolchain needed)
cargo check --workspace        # host type-check of the Anchor crates
# Requires Solana CLI + Anchor CLI 1.2.x (not yet done by anyone):
# anchor build && anchor test
```

Tip on Windows/OneDrive: set `CARGO_TARGET_DIR` to a folder outside OneDrive.

## Known limitations and open risks

* Never built for SBF: stack-frame limits (several contexts hold multiple unboxed accounts),
  compute usage of `record_fee` with 8 recipients, and binary size are unknown.
* `fee_authority` is a trusted off-chain key (see Meteora section).
* `register_coin_association` relies on the mint keypair or a trusted `registrar` to prove
  creatorship; the mint account itself is not inspected.
* A stale official label persists on-chain until someone calls `sync_relationship`.
* `claim_human` requires a verified, unarchived profile: a human's accrued share is locked while
  the profile is unclaimed, disputed or archived. Spec 09 §4 says the treatment of entitlements
  after revocation must be defined contractually, "not inferred from a UI toggle" — this default
  needs a product/legal decision.
* Revoking a relationship or authorization does **not** change any fee distribution; that takes
  a timelocked `propose/apply` by `update_authority`. Same open decision as above.
* `set_authority` requires both old and new authority to sign; a lost authority key can only be
  recovered by the verification authority through `update_claim_state`.
* Admin / verification / moderation / emergency keys are single keys in the code; they are meant
  to be multisigs, which is a deployment decision.
* No account can be closed, so rent is never recovered.

## Deployment gates

From spec 04 §6 and the spec README caveats. **None of these is met.** Do not deploy to mainnet,
and do not enable mainnet trading, until every box is checked by a named owner.

- [ ] Real program IDs generated and pinned (current IDs are placeholders); IDL versions pinned
- [ ] `anchor build` succeeds for the SBF target; IDLs generated and reviewed
- [ ] Integration tests in `tests/` implemented and passing against a validator
- [ ] Fuzz / property tests extended to the instruction level
- [ ] Meteora DBC / DAMM fee path mapped and the router integration confirmed (spec 11 §1)
- [ ] Deployed bytecode verified against source; upgrade authority verified
- [ ] Independent security audit completed and findings resolved
- [ ] Reproducible (verifiable) build
- [ ] Testnet / devnet soak period completed
- [ ] Emergency runbook written (pause authority, incident response, evidence preservation)
- [ ] Multisig / timelock policy for upgrade authority, admin, verification, moderation and
      emergency authorities
- [ ] Public documentation of authorities and program addresses
- [ ] Fee economics approved (no simulator default is an approved parameter)
- [ ] Legal review (identity/publicity rights, reward entitlements; Program D stays deferred)
- [ ] Pause policy for claims confirmed by security review
