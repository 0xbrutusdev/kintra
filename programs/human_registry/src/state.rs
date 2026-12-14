//! Account and enum definitions for the Human Registry.
//!
//! Upgrade / migration strategy (all accounts): every account starts with Anchor's 8-byte
//! discriminator and is allocated at its exact `INIT_SPACE`. Fields are append-only; a layout
//! change requires a new account type plus an explicit migration instruction — never an in-place
//! reinterpretation of existing bytes.

use anchor_lang::prelude::*;
use kintra_core::authorization as core;

/// PDA seed of [`RegistryConfig`].
pub const CONFIG_SEED: &[u8] = b"config";
/// PDA seed prefix of [`HumanProfile`].
pub const HUMAN_SEED: &[u8] = b"human";
/// PDA seed prefix of [`Authorization`].
pub const AUTHORIZATION_SEED: &[u8] = b"authorization";

/// Identity claim state (spec 09 §1). Identity verification is NOT endorsement of any token.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum ClaimState {
    Unclaimed,
    ClaimRequested,
    ReviewPending,
    IdentityVerified,
    Disputed,
    Rejected,
}

impl From<ClaimState> for core::ClaimState {
    fn from(s: ClaimState) -> Self {
        match s {
            ClaimState::Unclaimed => core::ClaimState::Unclaimed,
            ClaimState::ClaimRequested => core::ClaimState::ClaimRequested,
            ClaimState::ReviewPending => core::ClaimState::ReviewPending,
            ClaimState::IdentityVerified => core::ClaimState::IdentityVerified,
            ClaimState::Disputed => core::ClaimState::Disputed,
            ClaimState::Rejected => core::ClaimState::Rejected,
        }
    }
}

/// What an authorization allows (spec 09 §3).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum AuthorizationScope {
    ProfileManagement,
    TokenAssociation,
    RewardRecipient,
    Collaboration,
}

impl From<AuthorizationScope> for core::Scope {
    fn from(s: AuthorizationScope) -> Self {
        match s {
            AuthorizationScope::ProfileManagement => core::Scope::ProfileManagement,
            AuthorizationScope::TokenAssociation => core::Scope::TokenAssociation,
            AuthorizationScope::RewardRecipient => core::Scope::RewardRecipient,
            AuthorizationScope::Collaboration => core::Scope::Collaboration,
        }
    }
}

/// Who revoked an authorization.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum RevokedBy {
    Authority,
    Grantee,
    VerificationAuthority,
}

/// Global registry configuration (singleton).
///
/// * **Owner program:** `human_registry`.
/// * **PDA seeds:** `["config"]`, canonical bump stored in `bump`.
/// * **Mutability:** mutable by `admin` (`update_config`) and `pause_authority` (`set_paused`).
/// * **Signers:** created by the program's upgrade authority (checked against the
///   BPF-upgradeable-loader `ProgramData` account, so initialization cannot be front-run).
/// * **Rent payer:** the upgrade authority that calls `initialize_config`.
/// * **Close behaviour:** never closed.
#[account]
#[derive(InitSpace)]
pub struct RegistryConfig {
    /// May rotate all three authorities. Intended to be a multisig.
    pub admin: Pubkey,
    /// Platform verification authority: creates profiles, records claim decisions, revokes for abuse.
    pub verification_authority: Pubkey,
    /// Emergency pause authority.
    pub pause_authority: Pubkey,
    /// When true, privilege-*granting* instructions are blocked; revocation stays open.
    pub paused: bool,
    pub bump: u8,
}

/// One human's on-chain identity record. Holds hashes and state only — never identity documents
/// or any personal data (spec 09 §6).
///
/// * **Owner program:** `human_registry`.
/// * **PDA seeds:** `["human", human_key_hash]` where `human_key_hash = sha256(humanKey)`
///   (the off-chain slug); canonical bump stored in `bump`.
/// * **Mutability:** mutable. `authority` is changed only by the current authority
///   (`set_authority`) or the verification authority (`update_claim_state`); every such change
///   bumps `version`.
/// * **Signers:** created by the verification authority.
/// * **Rent payer:** the verification authority.
/// * **Close behaviour:** never closed. `archive_human` sets `archived = true` permanently;
///   closing would let the PDA be re-initialized and resurrect stale references.
#[account]
#[derive(InitSpace)]
pub struct HumanProfile {
    /// sha256 of the off-chain human key; also the PDA seed.
    pub human_key_hash: [u8; 32],
    /// Hash of the off-chain profile metadata.
    pub metadata_hash: [u8; 32],
    /// Hash / reference of the authorization policy this profile is governed by.
    pub policy_ref: [u8; 32],
    /// Wallet allowed to act for the human. `None` until verified.
    pub authority: Option<Pubkey>,
    pub claim_state: ClaimState,
    /// Revocation nonce. Bumped on every authority / claim-state change and on archive;
    /// authorizations issued under an older version are dead.
    pub version: u64,
    /// Optional market association: the human's own token mint.
    pub mint: Option<Pubkey>,
    pub archived: bool,
    /// Number of authorizations ever granted (audit counter).
    pub authorization_count: u64,
    pub created_slot: u64,
    pub updated_slot: u64,
    pub bump: u8,
}

impl HumanProfile {
    /// Projection used by the pure checks in `kintra-core`.
    pub fn view(&self, key: &Pubkey) -> core::HumanView {
        core::HumanView {
            key: key.to_bytes(),
            claim_state: self.claim_state.into(),
            authority: self.authority.map(|a| a.to_bytes()),
            version: self.version,
            archived: self.archived,
        }
    }
}

/// A scoped, expiring, revocable grant from a human's authority to a grantee.
///
/// * **Owner program:** `human_registry`.
/// * **PDA seeds:** `["authorization", human_profile, authorization_id]`; canonical bump stored
///   in `bump`.
/// * **Mutability:** immutable except for the one-way `revoked` / `revoked_at` / `revoked_by`
///   fields.
/// * **Signers:** created by the human's current authority.
/// * **Rent payer:** the human's authority.
/// * **Close behaviour:** never closed, so the audit history stays on-chain and an
///   `authorization_id` can never be reused.
#[account]
#[derive(InitSpace)]
pub struct Authorization {
    /// The `HumanProfile` this grant belongs to.
    pub human: Pubkey,
    /// Caller-chosen identifier (hash of the off-chain authorization id).
    pub authorization_id: [u8; 32],
    /// The authority that granted it.
    pub grantor: Pubkey,
    pub grantee: Pubkey,
    pub scope: AuthorizationScope,
    /// `Some` narrows the grant to one token mint.
    pub mint: Option<Pubkey>,
    /// Unix seconds; the grant is dead at and after this time. `None` = no expiry.
    pub expires_at: Option<i64>,
    pub revoked: bool,
    /// Unix seconds of revocation, 0 while live.
    pub revoked_at: i64,
    pub revoked_by: Option<Pubkey>,
    pub revoked_by_role: Option<RevokedBy>,
    /// `HumanProfile::version` when the grant was issued.
    pub issued_version: u64,
    /// Hash of the off-chain evidence / audit record.
    pub evidence_hash: [u8; 32],
    pub created_slot: u64,
    pub created_at: i64,
    pub bump: u8,
}

impl Authorization {
    /// Projection used by the pure checks in `kintra-core`.
    pub fn view(&self) -> core::AuthorizationView {
        core::AuthorizationView {
            human: self.human.to_bytes(),
            grantee: self.grantee.to_bytes(),
            scope: self.scope.into(),
            mint: self.mint.map(|m| m.to_bytes()),
            expires_at: self.expires_at,
            revoked: self.revoked,
            issued_version: self.issued_version,
        }
    }
}
