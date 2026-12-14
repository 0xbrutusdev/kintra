//! Events. Together they form the append-only accounting ledger of spec 11 §3: every accrual
//! and every claim is emitted with recipient, mint, raw amount, distribution version and a
//! sequence number, so an indexer can reconcile `vault balance == Σ accrued − Σ claimed`.

use crate::state::{Recipient, RecipientRole};
use anchor_lang::prelude::*;

#[event]
pub struct ConfigInitialized {
    pub admin: Pubkey,
    pub emergency_authority: Pubkey,
    pub min_timelock_slots: u64,
}

#[event]
pub struct ConfigUpdated {
    pub admin: Pubkey,
    pub emergency_authority: Pubkey,
    pub min_timelock_slots: u64,
}

/// `distribution == None` means the global pause flag changed.
#[event]
pub struct PauseChanged {
    pub distribution: Option<Pubkey>,
    pub paused: bool,
    pub by: Pubkey,
}

#[event]
pub struct DistributionInitialized {
    pub distribution: Pubkey,
    pub market: Pubkey,
    pub fee_mint: Pubkey,
    pub vault: Pubkey,
    pub update_authority: Pubkey,
    pub fee_authority: Pubkey,
    pub version: u64,
    pub effective_slot: u64,
    pub recipients: Vec<Recipient>,
    pub dust_index: u8,
    pub timelock_slots: u64,
}

#[event]
pub struct DistributionAuthoritiesChanged {
    pub distribution: Pubkey,
    pub update_authority: Pubkey,
    pub fee_authority: Pubkey,
}

#[event]
pub struct ClaimOpened {
    pub distribution: Pubkey,
    pub recipient: Pubkey,
    pub claim_record: Pubkey,
    pub payer: Pubkey,
}

/// One per `record_fee` call.
#[event]
pub struct FeeRecorded {
    pub distribution: Pubkey,
    pub market: Pubkey,
    pub fee_mint: Pubkey,
    /// Raw units deposited into the vault.
    pub amount: u64,
    pub version: u64,
    pub fee_seq: u64,
    /// Caller-supplied reference to the source of the fee (e.g. hash of the DBC claim signature).
    pub source_ref: [u8; 32],
    /// Rounding dust included in the dust recipient's accrual.
    pub dust: u64,
    pub dust_recipient: Pubkey,
    pub fee_authority: Pubkey,
}

/// One per recipient per `record_fee` call (including zero amounts, so the ledger is complete).
#[event]
pub struct FeeAccrued {
    pub distribution: Pubkey,
    pub market: Pubkey,
    pub recipient: Pubkey,
    pub role: RecipientRole,
    pub fee_mint: Pubkey,
    pub amount: u64,
    /// Recipient's cumulative accrued total after this accrual.
    pub accrued_total: u64,
    pub version: u64,
    pub fee_seq: u64,
}

#[event]
pub struct DistributionUpdateProposed {
    pub distribution: Pubkey,
    pub current_version: u64,
    pub recipients: Vec<Recipient>,
    pub dust_index: u8,
    pub proposed_slot: u64,
    pub earliest_apply_slot: u64,
    pub by: Pubkey,
}

#[event]
pub struct DistributionUpdateCancelled {
    pub distribution: Pubkey,
    pub current_version: u64,
    pub by: Pubkey,
}

#[event]
pub struct DistributionUpdated {
    pub distribution: Pubkey,
    pub previous_version: u64,
    pub version: u64,
    pub effective_slot: u64,
    pub recipients: Vec<Recipient>,
    pub dust_index: u8,
    pub by: Pubkey,
}

#[event]
pub struct RewardClaimed {
    pub distribution: Pubkey,
    pub market: Pubkey,
    /// Wallet, or `HumanProfile` address for a human claim.
    pub recipient: Pubkey,
    /// The signer that claimed (equals `recipient` for wallet claims).
    pub claimant: Pubkey,
    pub destination: Pubkey,
    pub fee_mint: Pubkey,
    pub amount: u64,
    /// Recipient's cumulative claimed total after this claim.
    pub claimed_total: u64,
    pub accrued_total: u64,
}
