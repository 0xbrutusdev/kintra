//! Events. Every state change emits exactly one event so the indexer can rebuild the registry
//! from the transaction log (spec 09 §2 "all changes are audit logged").

use crate::state::{AuthorizationScope, ClaimState, RevokedBy};
use anchor_lang::prelude::*;

#[event]
pub struct ConfigInitialized {
    pub admin: Pubkey,
    pub verification_authority: Pubkey,
    pub pause_authority: Pubkey,
}

#[event]
pub struct ConfigUpdated {
    pub admin: Pubkey,
    pub verification_authority: Pubkey,
    pub pause_authority: Pubkey,
}

#[event]
pub struct PauseChanged {
    pub paused: bool,
    pub by: Pubkey,
}

#[event]
pub struct HumanInitialized {
    pub human: Pubkey,
    pub human_key_hash: [u8; 32],
    pub metadata_hash: [u8; 32],
    pub policy_ref: [u8; 32],
}

#[event]
pub struct AuthorityChanged {
    pub human: Pubkey,
    pub previous_authority: Option<Pubkey>,
    pub new_authority: Option<Pubkey>,
    pub version: u64,
}

#[event]
pub struct ClaimStateChanged {
    pub human: Pubkey,
    pub previous_state: ClaimState,
    pub claim_state: ClaimState,
    pub previous_authority: Option<Pubkey>,
    pub authority: Option<Pubkey>,
    pub policy_ref: [u8; 32],
    pub version: u64,
}

#[event]
pub struct MarketAssociated {
    pub human: Pubkey,
    pub mint: Pubkey,
}

#[event]
pub struct AuthorizationGranted {
    pub human: Pubkey,
    pub authorization: Pubkey,
    pub authorization_id: [u8; 32],
    pub grantor: Pubkey,
    pub grantee: Pubkey,
    pub scope: AuthorizationScope,
    pub mint: Option<Pubkey>,
    pub expires_at: Option<i64>,
    pub issued_version: u64,
    pub evidence_hash: [u8; 32],
}

#[event]
pub struct AuthorizationRevoked {
    pub human: Pubkey,
    pub authorization: Pubkey,
    pub authorization_id: [u8; 32],
    pub revoked_by: Pubkey,
    pub revoked_by_role: RevokedBy,
    pub revoked_at: i64,
}

#[event]
pub struct HumanArchived {
    pub human: Pubkey,
    pub by: Pubkey,
    pub version: u64,
}
