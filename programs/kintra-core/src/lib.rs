//! # kintra-core
//!
//! Pure, dependency-free logic shared by the KINTRA Anchor programs
//! (`human_registry`, `ecosystem_registry`, `reward_router`).
//!
//! Everything that decides *whether money moves* or *whether a label may be shown* lives here so
//! it can be unit- and property-tested on the host without a validator:
//!
//! * [`fees`] — recipient-share validation and the fee split (floor per share, deterministic dust).
//! * [`claims`] — accrual and claim bounds (`claimed <= accrued`, no double claim).
//! * [`authorization`] — identity claim states, scoped authorization liveness, authority checks.
//! * [`relationship`] — the human <-> token relationship state machine.
//! * [`collaboration`] — the human <-> human collaboration state machine.
//! * [`timelock`] — slot arithmetic for timelocked distribution updates.
//!
//! The semantics mirror the TypeScript simulated cluster in `packages/shared`
//! (`splitFee`, `isAuthorizationLive`, the `registry.*` / `ecosystem.*` / `rewards.*` instructions).
//!
//! Rules of the crate: no `unsafe`, no `as` casts on amounts, checked arithmetic only, and no
//! panics on any input (every fallible path returns [`CoreError`]).

#![forbid(unsafe_code)]
#![deny(missing_docs)]
#![deny(clippy::arithmetic_side_effects, clippy::cast_possible_truncation, clippy::unwrap_used)]

pub mod authorization;
pub mod claims;
pub mod collaboration;
pub mod error;
pub mod fees;
pub mod relationship;
pub mod timelock;

pub use error::CoreError;

/// A 32-byte account address / public key, kept as raw bytes so this crate has no Solana dependency.
pub type Key = [u8; 32];

/// The all-zero key. Never a valid authority, grantee or recipient.
pub const ZERO_KEY: Key = [0u8; 32];
