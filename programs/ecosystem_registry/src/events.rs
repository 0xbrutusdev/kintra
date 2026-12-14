//! Events. One per state change, carrying previous and new state for the indexer.

use crate::state::{ActorRole, CollaborationStatus, RelationshipStatus};
use anchor_lang::prelude::*;

#[event]
pub struct ConfigInitialized {
    pub admin: Pubkey,
    pub moderation_authority: Pubkey,
    pub registrar: Pubkey,
    pub pause_authority: Pubkey,
}

#[event]
pub struct ConfigUpdated {
    pub admin: Pubkey,
    pub moderation_authority: Pubkey,
    pub registrar: Pubkey,
    pub pause_authority: Pubkey,
}

#[event]
pub struct PauseChanged {
    pub paused: bool,
    pub by: Pubkey,
}

/// Emitted on registration (`previous == None`) and on every status change.
#[event]
pub struct RelationshipChanged {
    pub relationship: Pubkey,
    pub mint: Pubkey,
    pub human: Pubkey,
    pub creator: Pubkey,
    pub previous: Option<RelationshipStatus>,
    pub status: RelationshipStatus,
    pub authorization: Option<Pubkey>,
    pub set_by: Pubkey,
    pub set_by_role: ActorRole,
    pub version: u64,
}

/// Emitted on proposal, approval and revocation.
#[event]
pub struct CollaborationChanged {
    pub collaboration: Pubkey,
    pub collab_id: [u8; 32],
    pub human_a: Pubkey,
    pub human_b: Pubkey,
    pub terms_hash: [u8; 32],
    pub previous: Option<CollaborationStatus>,
    pub status: CollaborationStatus,
    pub by: Pubkey,
    pub version: u64,
}
