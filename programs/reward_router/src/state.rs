//! Account and type definitions for the Reward Router.
//!
//! Units: every amount is a raw integer token unit of the distribution's `fee_mint` (no decimal
//! scaling is ever applied on-chain). Shares are basis points of the fee, denominator 10_000.
//!
//! Upgrade / migration strategy (all accounts): Anchor 8-byte discriminator, exact `INIT_SPACE`
//! allocation, append-only fields; layout changes require a new account type and an explicit
//! migration instruction.

use anchor_lang::prelude::*;
use kintra_core::fees::{self, ShareSpec};

/// PDA seed of [`RouterConfig`].
pub const CONFIG_SEED: &[u8] = b"config";
/// PDA seed prefix of [`Distribution`].
pub const DISTRIBUTION_SEED: &[u8] = b"distribution";
/// PDA seed prefix of a distribution's vault token account.
pub const VAULT_SEED: &[u8] = b"vault";
/// PDA seed prefix of [`ClaimRecord`].
pub const CLAIM_SEED: &[u8] = b"claim";

/// Maximum recipients per distribution. Must equal `kintra_core::fees::MAX_RECIPIENTS`.
pub const MAX_RECIPIENTS: usize = 8;
const _: () = assert!(MAX_RECIPIENTS == fees::MAX_RECIPIENTS);

/// Why a recipient receives a share. Mirrors `RewardRole` in `packages/shared`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum RecipientRole {
    /// The coin creator. `key` is a wallet; claimed with `claim`.
    Creator,
    /// The associated human. `key` is the human's `human_registry::HumanProfile` address;
    /// claimed with `claim_human` by the profile's current verified authority.
    Human,
    /// The protocol treasury. `key` is a wallet; claimed with `claim`. Receives rounding dust.
    Protocol,
}

impl From<RecipientRole> for fees::Role {
    fn from(r: RecipientRole) -> Self {
        match r {
            RecipientRole::Creator => fees::Role::Creator,
            RecipientRole::Human => fees::Role::Human,
            RecipientRole::Protocol => fees::Role::Protocol,
        }
    }
}

/// One entry of a distribution.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub struct Recipient {
    /// Wallet, or `HumanProfile` address for [`RecipientRole::Human`].
    pub key: Pubkey,
    pub role: RecipientRole,
    /// Share of each fee in basis points.
    pub bps: u16,
}

impl From<&Recipient> for ShareSpec {
    fn from(r: &Recipient) -> Self {
        ShareSpec { key: r.key.to_bytes(), role: r.role.into(), bps: r.bps }
    }
}

/// A proposed, timelocked replacement of the recipient list.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Debug, InitSpace)]
pub struct PendingUpdate {
    #[max_len(MAX_RECIPIENTS)]
    pub recipients: Vec<Recipient>,
    pub dust_index: u8,
    pub proposed_slot: u64,
    /// First slot at which `apply_update_distribution` succeeds.
    pub earliest_apply_slot: u64,
}

/// Global configuration (singleton).
///
/// * **Owner program:** `reward_router`.
/// * **PDA seeds:** `["config"]`, canonical bump stored in `bump`.
/// * **Mutability:** mutable by `admin` (`update_config`) and `emergency_authority`
///   (`pause` / `resume`).
/// * **Signers:** created by the program's upgrade authority (checked against `ProgramData`).
/// * **Rent payer:** the upgrade authority.
/// * **Close behaviour:** never closed.
#[account]
#[derive(InitSpace)]
pub struct RouterConfig {
    /// Creates distributions and rotates authorities. Intended to be a multisig.
    pub admin: Pubkey,
    /// May pause / resume the router or a single distribution. Cannot move funds.
    pub emergency_authority: Pubkey,
    /// Lower bound for a distribution's `timelock_slots`.
    pub min_timelock_slots: u64,
    /// Global pause: blocks `initialize_distribution`, `record_fee`, and distribution updates.
    /// Claims stay open.
    pub paused: bool,
    pub bump: u8,
}

/// The fee distribution of one market for one fee mint.
///
/// * **Owner program:** `reward_router`.
/// * **PDA seeds:** `["distribution", market, fee_mint]`; canonical bump stored in `bump`.
///   A market that pays fees in two mints (or under a different post-graduation schedule on a
///   different pool address) gets one distribution per (market, fee_mint).
/// * **Mutability:** mutable. Recipients change only through the timelocked propose / apply
///   flow by `update_authority`. Totals change in `record_fee` / `claim`.
/// * **Signers:** created by the config `admin`. This PDA is also the token authority of the
///   vault and signs claim payouts.
/// * **Rent payer:** the admin (also pays for the vault token account).
/// * **Close behaviour:** never closed (the vault may always hold unclaimed balances).
#[account]
#[derive(InitSpace)]
pub struct Distribution {
    /// Market identifier (e.g. the Meteora DBC pool address). Address only; never deserialized.
    pub market: Pubkey,
    /// The only mint this distribution accepts and pays.
    pub fee_mint: Pubkey,
    /// The vault token account (PDA `["vault", distribution]`, authority = this account).
    pub vault: Pubkey,
    /// May propose / apply / cancel recipient updates.
    pub update_authority: Pubkey,
    /// The only signer allowed to call `record_fee` (the fee-collection worker or adapter).
    pub fee_authority: Pubkey,
    /// Starts at 1; incremented by every applied update.
    pub version: u64,
    /// Slot at which the current version took effect.
    pub effective_slot: u64,
    #[max_len(MAX_RECIPIENTS)]
    pub recipients: Vec<Recipient>,
    /// Index into `recipients` that receives rounding dust (the first PROTOCOL recipient).
    pub dust_index: u8,
    /// Delay between proposing and applying an update, in slots. Immutable.
    pub timelock_slots: u64,
    pub pending: Option<PendingUpdate>,
    /// Per-distribution pause (same semantics as the global pause).
    pub paused: bool,
    /// Total ever deposited through `record_fee`, raw units.
    pub total_recorded: u64,
    /// Total ever paid out through `claim` / `claim_human`, raw units.
    pub total_claimed: u64,
    /// Number of `record_fee` calls; the accrual sequence number in events.
    pub fee_seq: u64,
    pub bump: u8,
    pub vault_bump: u8,
}

/// Cumulative accrual ledger of one recipient key in one distribution.
///
/// Because accrual is keyed by recipient (not by distribution version), replacing the recipient
/// list never touches balances accrued under an older version: they stay claimable in full.
///
/// * **Owner program:** `reward_router`.
/// * **PDA seeds:** `["claim", distribution, recipient_key]`; canonical bump stored in `bump`.
/// * **Mutability:** `accrued` only grows (in `record_fee`); `claimed` only grows (in `claim` /
///   `claim_human`) and never exceeds `accrued`.
/// * **Signers:** opened permissionlessly by `open_claim` (it holds no authority of its own).
/// * **Rent payer:** whoever calls `open_claim`.
/// * **Close behaviour:** never closed. Closing would reset `claimed` and so must not exist.
#[account]
#[derive(InitSpace)]
pub struct ClaimRecord {
    pub distribution: Pubkey,
    /// Wallet, or `HumanProfile` address for a HUMAN-role recipient.
    pub recipient: Pubkey,
    /// Total ever accrued, raw units of the distribution's fee mint.
    pub accrued: u64,
    /// Total ever paid out, raw units.
    pub claimed: u64,
    /// Distribution version of the most recent accrual (0 = never accrued).
    pub last_accrual_version: u64,
    pub bump: u8,
}
