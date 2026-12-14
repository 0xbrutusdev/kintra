//! Fee distribution: share validation and the split itself.
//!
//! Mirrors `splitFee` in `packages/shared/src/math.ts`:
//!
//! * every share is `floor(fee * bps / 10_000)`;
//! * the remainder ("dust") is added to the PROTOCOL recipient — when several PROTOCOL
//!   recipients exist, the first one in list order (the same entry `Array.find` selects);
//! * shares must sum to **exactly** 10_000 bps, otherwise the split is rejected;
//! * invariant: the returned amounts sum to exactly `fee`.
//!
//! Units: `fee` and every returned amount are raw integer token units (no decimals applied);
//! `bps` is basis points of the fee (1 bps = 0.01%).

use crate::{CoreError, Key, ZERO_KEY};

/// Share denominator: 10_000 basis points == 100% of the fee.
pub const BPS_DENOMINATOR: u16 = 10_000;

/// Maximum number of recipients in one distribution (bounds on-chain account size and compute).
pub const MAX_RECIPIENTS: usize = 8;

/// Why a recipient receives a share. Mirrors `RewardRole` in `packages/shared/src/constants.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Role {
    /// The coin creator.
    Creator,
    /// The associated human. The recipient key is the human's `HumanProfile` address; only the
    /// profile's current verified authority can claim.
    Human,
    /// The protocol treasury. Receives rounding dust.
    Protocol,
}

/// The role that receives rounding dust (`DUST_ROLE` in the TypeScript constants).
pub const DUST_ROLE: Role = Role::Protocol;

/// One entry of a distribution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShareSpec {
    /// Recipient key (wallet, or `HumanProfile` address for [`Role::Human`]).
    pub key: Key,
    /// Recipient role.
    pub role: Role,
    /// Share of the fee in basis points.
    pub bps: u16,
}

/// Sum of shares, widened so it can never overflow.
fn sum_bps(bps: &[u16]) -> Result<u32, CoreError> {
    bps.iter()
        .try_fold(0u32, |acc, b| acc.checked_add(u32::from(*b)))
        .ok_or(CoreError::MathOverflow)
}

/// Validates the numeric part of a distribution: length, non-zero shares, exact sum.
pub fn validate_bps(bps: &[u16]) -> Result<(), CoreError> {
    if bps.is_empty() {
        return Err(CoreError::NoRecipients);
    }
    if bps.len() > MAX_RECIPIENTS {
        return Err(CoreError::TooManyRecipients);
    }
    if bps.iter().any(|b| *b == 0) {
        return Err(CoreError::ZeroShare);
    }
    if sum_bps(bps)? != u32::from(BPS_DENOMINATOR) {
        return Err(CoreError::SharesDoNotSumToDenominator);
    }
    Ok(())
}

/// Index of the recipient that must receive dust: the first [`DUST_ROLE`] entry.
pub fn expected_dust_index(shares: &[ShareSpec]) -> Option<usize> {
    shares.iter().position(|s| s.role == DUST_ROLE)
}

/// Validates a full distribution configuration.
///
/// Rejects: empty or oversized lists, zero shares, shares not summing to exactly
/// [`BPS_DENOMINATOR`], zero keys, duplicate keys, and a `dust_index` that is not the first
/// PROTOCOL recipient.
pub fn validate_distribution(shares: &[ShareSpec], dust_index: usize) -> Result<(), CoreError> {
    if shares.is_empty() {
        return Err(CoreError::NoRecipients);
    }
    if shares.len() > MAX_RECIPIENTS {
        return Err(CoreError::TooManyRecipients);
    }
    let mut bps = [0u16; MAX_RECIPIENTS];
    for (slot, share) in bps.iter_mut().zip(shares.iter()) {
        *slot = share.bps;
    }
    validate_bps(&bps[..shares.len()])?;

    for (i, share) in shares.iter().enumerate() {
        if share.key == ZERO_KEY {
            return Err(CoreError::InvalidRecipient);
        }
        if shares[..i].iter().any(|prev| prev.key == share.key) {
            return Err(CoreError::DuplicateRecipient);
        }
    }

    match expected_dust_index(shares) {
        Some(expected) if expected == dust_index => Ok(()),
        _ => Err(CoreError::InvalidDustRecipient),
    }
}

/// Result of splitting one fee. Fixed-size so no allocation is needed on-chain.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeeSplit {
    amounts: [u64; MAX_RECIPIENTS],
    len: usize,
    dust: u64,
    dust_index: usize,
}

impl FeeSplit {
    /// Amount per recipient, in the same order as the input shares. The dust recipient's entry
    /// already includes the dust.
    pub fn amounts(&self) -> &[u64] {
        &self.amounts[..self.len]
    }

    /// The rounding dust that was added to the dust recipient (always `< number of recipients`).
    pub fn dust(&self) -> u64 {
        self.dust
    }

    /// Index of the recipient that received the dust.
    pub fn dust_index(&self) -> usize {
        self.dust_index
    }

    /// Sum of all amounts; equals the fee that was split.
    pub fn total(&self) -> Result<u64, CoreError> {
        self.amounts()
            .iter()
            .try_fold(0u64, |acc, a| acc.checked_add(*a))
            .ok_or(CoreError::MathOverflow)
    }
}

/// Splits `fee` between recipients with shares `bps`, sending rounding dust to `dust_index`.
///
/// Re-validates the shares on every call (defence in depth: a corrupted or migrated account can
/// never produce a split that creates or destroys value).
pub fn split_fee(fee: u64, bps: &[u16], dust_index: usize) -> Result<FeeSplit, CoreError> {
    validate_bps(bps)?;
    if dust_index >= bps.len() {
        return Err(CoreError::InvalidDustRecipient);
    }

    let mut amounts = [0u64; MAX_RECIPIENTS];
    let mut distributed: u64 = 0;
    for (slot, share) in amounts.iter_mut().zip(bps.iter()) {
        // fee <= u64::MAX and share <= 10_000, so the product fits in u128 and the quotient
        // fits in u64 (it is <= fee). Both are still checked.
        let product = u128::from(fee)
            .checked_mul(u128::from(*share))
            .ok_or(CoreError::MathOverflow)?;
        let part = product
            .checked_div(u128::from(BPS_DENOMINATOR))
            .ok_or(CoreError::MathOverflow)?;
        let part = u64::try_from(part).map_err(|_| CoreError::MathOverflow)?;
        *slot = part;
        distributed = distributed.checked_add(part).ok_or(CoreError::MathOverflow)?;
    }

    let dust = fee.checked_sub(distributed).ok_or(CoreError::MathOverflow)?;
    amounts[dust_index] = amounts[dust_index]
        .checked_add(dust)
        .ok_or(CoreError::MathOverflow)?;

    Ok(FeeSplit { amounts, len: bps.len(), dust, dust_index })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(n: u8) -> Key {
        [n; 32]
    }

    fn share(n: u8, role: Role, bps: u16) -> ShareSpec {
        ShareSpec { key: key(n), role, bps }
    }

    /// `FEE_SPLITS.COMMUNITY_BONDING` from the TypeScript constants.
    const COMMUNITY_BONDING: [u16; 3] = [4_000, 3_000, 3_000];

    #[test]
    fn matches_typescript_split_fee_examples() {
        // splitFee(1n, COMMUNITY_BONDING) => [0, 0, 1] (all dust to PROTOCOL at index 2)
        let s = split_fee(1, &COMMUNITY_BONDING, 2).unwrap();
        assert_eq!(s.amounts(), &[0, 0, 1]);
        assert_eq!(s.dust(), 1);

        // splitFee(999n, ...) => floor(399.6)=399, floor(299.7)=299, 299 + dust 2
        let s = split_fee(999, &COMMUNITY_BONDING, 2).unwrap();
        assert_eq!(s.amounts(), &[399, 299, 301]);
        assert_eq!(s.dust(), 2);
        assert_eq!(s.total().unwrap(), 999);

        // exact division leaves no dust
        let s = split_fee(10_000, &COMMUNITY_BONDING, 2).unwrap();
        assert_eq!(s.amounts(), &[4_000, 3_000, 3_000]);
        assert_eq!(s.dust(), 0);

        // HUMAN_BONDING 50/50 with an odd fee
        let s = split_fee(7, &[5_000, 5_000], 1).unwrap();
        assert_eq!(s.amounts(), &[3, 4]);
    }

    #[test]
    fn zero_fee_splits_to_zeroes() {
        let s = split_fee(0, &COMMUNITY_BONDING, 2).unwrap();
        assert_eq!(s.amounts(), &[0, 0, 0]);
        assert_eq!(s.dust(), 0);
    }

    #[test]
    fn max_fee_does_not_overflow() {
        let s = split_fee(u64::MAX, &COMMUNITY_BONDING, 2).unwrap();
        assert_eq!(s.total().unwrap(), u64::MAX);
        let s = split_fee(u64::MAX, &[10_000], 0).unwrap();
        assert_eq!(s.amounts(), &[u64::MAX]);
    }

    #[test]
    fn shares_not_summing_to_denominator_rejected() {
        assert_eq!(split_fee(100, &[4_000, 3_000, 2_999], 2), Err(CoreError::SharesDoNotSumToDenominator));
        assert_eq!(split_fee(100, &[4_000, 3_000, 3_001], 2), Err(CoreError::SharesDoNotSumToDenominator));
        assert_eq!(split_fee(100, &[10_001], 0), Err(CoreError::SharesDoNotSumToDenominator));
        assert_eq!(split_fee(100, &[u16::MAX; 8], 0), Err(CoreError::SharesDoNotSumToDenominator));
        assert_eq!(validate_bps(&[9_999]), Err(CoreError::SharesDoNotSumToDenominator));
    }

    #[test]
    fn structural_errors_rejected() {
        assert_eq!(split_fee(100, &[], 0), Err(CoreError::NoRecipients));
        assert_eq!(split_fee(100, &[1_250; 9], 0), Err(CoreError::TooManyRecipients));
        assert_eq!(split_fee(100, &[10_000, 0], 0), Err(CoreError::ZeroShare));
        assert_eq!(split_fee(100, &[5_000, 5_000], 2), Err(CoreError::InvalidDustRecipient));
        assert!(split_fee(100, &[1_250; 8], 7).is_ok());
    }

    #[test]
    fn dust_is_deterministic_and_bounded() {
        let a = split_fee(123_456_789, &[3_333, 3_333, 3_334], 1).unwrap();
        let b = split_fee(123_456_789, &[3_333, 3_333, 3_334], 1).unwrap();
        assert_eq!(a, b);
        assert!(a.dust() < 3);
        assert_eq!(a.dust_index(), 1);
    }

    #[test]
    fn validate_distribution_accepts_reference_splits() {
        let shares = [share(1, Role::Creator, 4_000), share(2, Role::Human, 3_000), share(3, Role::Protocol, 3_000)];
        assert_eq!(validate_distribution(&shares, 2), Ok(()));
        let shares = [share(2, Role::Human, 5_000), share(3, Role::Protocol, 5_000)];
        assert_eq!(validate_distribution(&shares, 1), Ok(()));
    }

    #[test]
    fn validate_distribution_rejects_bad_configs() {
        assert_eq!(validate_distribution(&[], 0), Err(CoreError::NoRecipients));

        let nine = [share(1, Role::Protocol, 1_000); 9];
        assert_eq!(validate_distribution(&nine, 0), Err(CoreError::TooManyRecipients));

        let short = [share(1, Role::Creator, 4_000), share(3, Role::Protocol, 5_999)];
        assert_eq!(validate_distribution(&short, 1), Err(CoreError::SharesDoNotSumToDenominator));

        let dup = [share(1, Role::Creator, 5_000), share(1, Role::Protocol, 5_000)];
        assert_eq!(validate_distribution(&dup, 1), Err(CoreError::DuplicateRecipient));

        let zero = [ShareSpec { key: ZERO_KEY, role: Role::Creator, bps: 5_000 }, share(1, Role::Protocol, 5_000)];
        assert_eq!(validate_distribution(&zero, 1), Err(CoreError::InvalidRecipient));

        let zero_share = [share(1, Role::Creator, 0), share(2, Role::Protocol, 10_000)];
        assert_eq!(validate_distribution(&zero_share, 1), Err(CoreError::ZeroShare));
    }

    #[test]
    fn dust_recipient_must_be_first_protocol_entry() {
        let shares = [share(1, Role::Creator, 4_000), share(2, Role::Protocol, 3_000), share(3, Role::Protocol, 3_000)];
        assert_eq!(validate_distribution(&shares, 1), Ok(()));
        assert_eq!(validate_distribution(&shares, 2), Err(CoreError::InvalidDustRecipient));
        assert_eq!(validate_distribution(&shares, 0), Err(CoreError::InvalidDustRecipient));
        assert_eq!(validate_distribution(&shares, 3), Err(CoreError::InvalidDustRecipient));

        let no_protocol = [share(1, Role::Creator, 5_000), share(2, Role::Human, 5_000)];
        assert_eq!(validate_distribution(&no_protocol, 0), Err(CoreError::InvalidDustRecipient));
    }
}
