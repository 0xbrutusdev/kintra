//! Account and enum definitions for the Ecosystem Registry.
//!
//! Upgrade / migration strategy (all accounts): Anchor 8-byte discriminator, exact `INIT_SPACE`
//! allocation, append-only fields; layout changes require a new account type and an explicit
//! migration instruction.

use anchor_lang::prelude::*;
use kintra_core::collaboration as core_collab;
use kintra_core::relationship as core_rel;

/// PDA seed of [`EcosystemConfig`].
pub const CONFIG_SEED: &[u8] = b"config";
/// PDA seed prefix of [`Relationship`].
pub const RELATIONSHIP_SEED: &[u8] = b"relationship";
/// PDA seed prefix of [`Collaboration`].
pub const COLLABORATION_SEED: &[u8] = b"collaboration";

/// On-chain relationship status. `AUTHORIZATION_PENDING` and `EXPIRED` are off-chain only.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum RelationshipStatus {
    /// Unofficial. UIs MUST disclose that the human has not endorsed the token.
    CommunityAssociated,
    Authorized,
    OfficialPartnership,
    Revoked,
}

impl From<RelationshipStatus> for core_rel::RelationshipStatus {
    fn from(s: RelationshipStatus) -> Self {
        match s {
            RelationshipStatus::CommunityAssociated => core_rel::RelationshipStatus::CommunityAssociated,
            RelationshipStatus::Authorized => core_rel::RelationshipStatus::Authorized,
            RelationshipStatus::OfficialPartnership => core_rel::RelationshipStatus::OfficialPartnership,
            RelationshipStatus::Revoked => core_rel::RelationshipStatus::Revoked,
        }
    }
}

/// In which capacity the signer changed a relationship.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum ActorRole {
    Creator,
    HumanAuthority,
    Moderator,
    /// Permissionless staleness crank.
    Anyone,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum CollaborationStatus {
    Proposed,
    Active,
    Revoked,
}

impl From<CollaborationStatus> for core_collab::CollaborationStatus {
    fn from(s: CollaborationStatus) -> Self {
        match s {
            CollaborationStatus::Proposed => core_collab::CollaborationStatus::Proposed,
            CollaborationStatus::Active => core_collab::CollaborationStatus::Active,
            CollaborationStatus::Revoked => core_collab::CollaborationStatus::Revoked,
        }
    }
}

/// Global configuration (singleton).
///
/// * **Owner program:** `ecosystem_registry`.
/// * **PDA seeds:** `["config"]`, canonical bump stored in `bump`.
/// * **Mutability:** mutable by `admin` (`update_config`) and `pause_authority` (`set_paused`).
/// * **Signers:** created by the program's upgrade authority (checked against `ProgramData`).
/// * **Rent payer:** the upgrade authority.
/// * **Close behaviour:** never closed.
#[account]
#[derive(InitSpace)]
pub struct EcosystemConfig {
    /// May rotate the authorities below. Intended to be a multisig.
    pub admin: Pubkey,
    /// Abuse response / appeals: may downgrade or revoke relationships and collaborations and
    /// lift a revocation back to `CommunityAssociated`. Can never grant an official status.
    pub moderation_authority: Pubkey,
    /// May attest that `creator` is the creator of `mint` when the mint keypair itself cannot
    /// sign the registration. Can never grant an official status.
    pub registrar: Pubkey,
    /// Emergency pause authority.
    pub pause_authority: Pubkey,
    /// When true, new registrations, upgrades to an official status and new / approved
    /// collaborations are blocked. Downgrades and revocations stay open.
    pub paused: bool,
    pub bump: u8,
}

/// The relationship between one token mint and one human profile.
///
/// * **Owner program:** `ecosystem_registry`.
/// * **PDA seeds:** `["relationship", mint]` — one relationship per mint; canonical bump in `bump`.
/// * **Mutability:** `status`, `authorization`, `set_by`, `set_by_role`, `version`,
///   `updated_slot` are mutable through the state machine in `kintra_core::relationship`.
///   `human`, `mint` and `creator` are immutable.
/// * **Signers:** created by the coin creator, co-signed by the mint keypair or the registrar.
/// * **Rent payer:** the coin creator.
/// * **Close behaviour:** never closed; `Revoked` is a status, not a deletion (historical
///   records stay auditable and the PDA cannot be re-registered to a different human).
#[account]
#[derive(InitSpace)]
pub struct Relationship {
    /// `human_registry::HumanProfile` address.
    pub human: Pubkey,
    pub mint: Pubkey,
    /// The coin creator; an official status requires an authorization whose grantee is this key.
    pub creator: Pubkey,
    pub status: RelationshipStatus,
    /// The `human_registry::Authorization` backing an official status. `None` otherwise.
    pub authorization: Option<Pubkey>,
    /// Signer of the last status change.
    pub set_by: Pubkey,
    pub set_by_role: ActorRole,
    /// Incremented on every status change.
    pub version: u64,
    pub created_slot: u64,
    pub updated_slot: u64,
    pub bump: u8,
}

/// A collaboration between two human profiles; `Active` only after both consented.
///
/// * **Owner program:** `ecosystem_registry`.
/// * **PDA seeds:** `["collaboration", collab_id]`; canonical bump in `bump`.
/// * **Mutability:** `status`, `approved_by`, `revoked_by`, `version`, `updated_slot` are
///   mutable through `kintra_core::collaboration`; everything else is immutable.
/// * **Signers:** created by human A's authority or its live `Collaboration` delegate.
/// * **Rent payer:** the proposer.
/// * **Close behaviour:** never closed; `Revoked` is terminal.
#[account]
#[derive(InitSpace)]
pub struct Collaboration {
    /// Caller-chosen identifier (hash of the off-chain collaboration id).
    pub collab_id: [u8; 32],
    /// Proposing human's profile.
    pub human_a: Pubkey,
    /// Counterparty human's profile.
    pub human_b: Pubkey,
    /// Hash of the off-chain terms.
    pub terms_hash: [u8; 32],
    pub status: CollaborationStatus,
    pub proposed_by: Pubkey,
    pub approved_by: Option<Pubkey>,
    pub revoked_by: Option<Pubkey>,
    pub version: u64,
    pub created_slot: u64,
    pub updated_slot: u64,
    pub bump: u8,
}
