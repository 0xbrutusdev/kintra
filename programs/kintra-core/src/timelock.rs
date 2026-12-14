//! Slot arithmetic for timelocked updates.

use crate::CoreError;

/// First slot at which an update proposed at `proposed_slot` may be applied.
pub fn earliest_apply_slot(proposed_slot: u64, timelock_slots: u64) -> Result<u64, CoreError> {
    proposed_slot.checked_add(timelock_slots).ok_or(CoreError::MathOverflow)
}

/// Succeeds once `current_slot >= earliest_apply_slot`.
pub fn check_elapsed(current_slot: u64, earliest_apply_slot: u64) -> Result<(), CoreError> {
    if current_slot < earliest_apply_slot {
        return Err(CoreError::TimelockNotElapsed);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boundaries() {
        let at = earliest_apply_slot(100, 50).unwrap();
        assert_eq!(at, 150);
        assert_eq!(check_elapsed(149, at), Err(CoreError::TimelockNotElapsed));
        assert_eq!(check_elapsed(150, at), Ok(()));
        assert_eq!(check_elapsed(151, at), Ok(()));
        assert_eq!(earliest_apply_slot(u64::MAX, 1), Err(CoreError::MathOverflow));
        assert_eq!(earliest_apply_slot(7, 0).unwrap(), 7);
    }
}
