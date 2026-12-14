//! Per-recipient claim ledger: `accrued` and `claimed` are cumulative raw token units.
//!
//! Invariants:
//! * `claimed <= accrued` at all times;
//! * a claim pays at most `accrued - claimed`;
//! * claiming twice without a new accrual fails with [`CoreError::NothingToClaim`];
//! * accrual never decreases `accrued` and never touches `claimed`, so a later change of the
//!   distribution cannot take away an accrued-but-unclaimed balance.

use crate::CoreError;

/// Cumulative ledger for one (distribution, recipient) pair.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ClaimLedger {
    /// Total ever accrued to the recipient, raw units.
    pub accrued: u64,
    /// Total ever paid out to the recipient, raw units.
    pub claimed: u64,
}

impl ClaimLedger {
    /// Amount that can be claimed right now.
    pub fn claimable(&self) -> Result<u64, CoreError> {
        self.accrued
            .checked_sub(self.claimed)
            .ok_or(CoreError::AccountingInvariantViolated)
    }

    /// Adds `amount` to the accrued total. A zero amount is a no-op (a share can floor to zero).
    pub fn accrue(&self, amount: u64) -> Result<ClaimLedger, CoreError> {
        // Refuse to operate on a ledger that already violates its invariant.
        self.claimable()?;
        let accrued = self.accrued.checked_add(amount).ok_or(CoreError::MathOverflow)?;
        Ok(ClaimLedger { accrued, claimed: self.claimed })
    }

    /// Claims `requested` units, or everything claimable when `requested` is `None`.
    /// Returns the updated ledger and the amount to pay out (always `> 0`).
    pub fn claim(&self, requested: Option<u64>) -> Result<(ClaimLedger, u64), CoreError> {
        let claimable = self.claimable()?;
        let amount = match requested {
            None => claimable,
            Some(0) => return Err(CoreError::ZeroAmount),
            Some(r) => r,
        };
        if amount > claimable {
            return Err(CoreError::ClaimExceedsAccrued);
        }
        if amount == 0 {
            return Err(CoreError::NothingToClaim);
        }
        let claimed = self.claimed.checked_add(amount).ok_or(CoreError::MathOverflow)?;
        Ok((ClaimLedger { accrued: self.accrued, claimed }, amount))
    }
}

/// Outstanding liability of a vault: everything recorded minus everything paid.
pub fn outstanding(total_recorded: u64, total_claimed: u64) -> Result<u64, CoreError> {
    total_recorded
        .checked_sub(total_claimed)
        .ok_or(CoreError::AccountingInvariantViolated)
}

/// The vault must always hold at least what is still owed to recipients.
pub fn check_solvency(vault_balance: u64, total_recorded: u64, total_claimed: u64) -> Result<(), CoreError> {
    if vault_balance < outstanding(total_recorded, total_claimed)? {
        return Err(CoreError::AccountingInvariantViolated);
    }
    Ok(())
}

/// A deposit must increase the vault by exactly the recorded amount (rejects fee-on-transfer
/// tokens and any other discrepancy between "recorded" and "received").
pub fn check_exact_deposit(balance_before: u64, balance_after: u64, amount: u64) -> Result<(), CoreError> {
    let expected = balance_before.checked_add(amount).ok_or(CoreError::MathOverflow)?;
    if balance_after != expected {
        return Err(CoreError::AccountingInvariantViolated);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accrue_then_claim_all() {
        let l = ClaimLedger::default().accrue(100).unwrap();
        assert_eq!(l.claimable().unwrap(), 100);
        let (l, paid) = l.claim(None).unwrap();
        assert_eq!(paid, 100);
        assert_eq!(l, ClaimLedger { accrued: 100, claimed: 100 });
        assert_eq!(l.claimable().unwrap(), 0);
    }

    #[test]
    fn duplicate_claim_rejected() {
        let l = ClaimLedger::default().accrue(100).unwrap();
        let (l, _) = l.claim(None).unwrap();
        assert_eq!(l.claim(None), Err(CoreError::NothingToClaim));
        assert_eq!(l.claim(Some(1)), Err(CoreError::ClaimExceedsAccrued));
        // a new accrual re-opens exactly the new amount
        let l = l.accrue(5).unwrap();
        let (l, paid) = l.claim(None).unwrap();
        assert_eq!(paid, 5);
        assert_eq!(l.claim(None), Err(CoreError::NothingToClaim));
    }

    #[test]
    fn claim_above_accrued_rejected() {
        let l = ClaimLedger::default().accrue(100).unwrap();
        assert_eq!(l.claim(Some(101)), Err(CoreError::ClaimExceedsAccrued));
        assert_eq!(l.claim(Some(u64::MAX)), Err(CoreError::ClaimExceedsAccrued));
        let (l, paid) = l.claim(Some(60)).unwrap();
        assert_eq!(paid, 60);
        assert_eq!(l.claim(Some(41)), Err(CoreError::ClaimExceedsAccrued));
        let (l, paid) = l.claim(Some(40)).unwrap();
        assert_eq!(paid, 40);
        assert_eq!(l.claimable().unwrap(), 0);
    }

    #[test]
    fn empty_and_zero_claims_rejected() {
        assert_eq!(ClaimLedger::default().claim(None), Err(CoreError::NothingToClaim));
        assert_eq!(ClaimLedger::default().accrue(10).unwrap().claim(Some(0)), Err(CoreError::ZeroAmount));
    }

    #[test]
    fn corrupted_ledger_is_refused() {
        let bad = ClaimLedger { accrued: 1, claimed: 2 };
        assert_eq!(bad.claimable(), Err(CoreError::AccountingInvariantViolated));
        assert_eq!(bad.claim(None), Err(CoreError::AccountingInvariantViolated));
        assert_eq!(bad.accrue(10), Err(CoreError::AccountingInvariantViolated));
    }

    #[test]
    fn accrual_overflow_is_checked() {
        let l = ClaimLedger { accrued: u64::MAX, claimed: 0 };
        assert_eq!(l.accrue(1), Err(CoreError::MathOverflow));
        assert_eq!(l.accrue(0).unwrap(), l);
    }

    #[test]
    fn solvency_and_deposit_checks() {
        assert_eq!(check_solvency(50, 100, 50), Ok(()));
        assert_eq!(check_solvency(49, 100, 50), Err(CoreError::AccountingInvariantViolated));
        assert_eq!(check_solvency(0, 50, 100), Err(CoreError::AccountingInvariantViolated));
        assert_eq!(check_exact_deposit(10, 110, 100), Ok(()));
        assert_eq!(check_exact_deposit(10, 109, 100), Err(CoreError::AccountingInvariantViolated));
        assert_eq!(check_exact_deposit(u64::MAX, 0, 1), Err(CoreError::MathOverflow));
    }
}
