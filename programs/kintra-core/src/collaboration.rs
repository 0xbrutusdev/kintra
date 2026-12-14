//! Human <-> human collaboration state machine. Mirrors `CollaborationAccount.status`
//! (`PROPOSED | ACTIVE | REVOKED`) in `packages/shared/src/chain.ts`.
//!
//! ```text
//! (none) --propose: party A--> Proposed --approve: party B--> Active
//!                                  |                            |
//!                                  +---- A / B / moderator -----+----> Revoked (terminal)
//! ```
//!
//! A collaboration is only ever `Active` after **both** humans consented: A by proposing, B by
//! approving. Neither the platform nor a single party can produce `Active` alone.

use crate::{CoreError, Key};

/// Collaboration status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CollaborationStatus {
    /// Proposed by party A; not yet consented to by party B.
    Proposed,
    /// Both parties consented.
    Active,
    /// Withdrawn by a party or removed by the moderator. Terminal.
    Revoked,
}

/// Who is acting on a collaboration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CollabActor {
    /// Human A (the proposer) — its authority or a live `Collaboration` delegate.
    PartyA,
    /// Human B (the counterparty) — its authority or a live `Collaboration` delegate.
    PartyB,
    /// The platform moderation authority.
    Moderator,
}

/// A collaboration needs two distinct human profiles.
pub fn check_parties(human_a: &Key, human_b: &Key) -> Result<(), CoreError> {
    if human_a == human_b {
        return Err(CoreError::SameHuman);
    }
    Ok(())
}

/// Validates a collaboration status change.
pub fn check_transition(
    from: CollaborationStatus,
    to: CollaborationStatus,
    actor: CollabActor,
) -> Result<(), CoreError> {
    use CollaborationStatus::*;
    if from == to {
        return Err(CoreError::NoStateChange);
    }
    match (from, to) {
        (Proposed, Active) => match actor {
            CollabActor::PartyB => Ok(()),
            CollabActor::PartyA | CollabActor::Moderator => Err(CoreError::Unauthorized),
        },
        (Proposed | Active, Revoked) => Ok(()),
        _ => Err(CoreError::InvalidTransition),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use CollabActor::*;
    use CollaborationStatus::*;

    #[test]
    fn parties_must_differ() {
        assert_eq!(check_parties(&[1; 32], &[2; 32]), Ok(()));
        assert_eq!(check_parties(&[1; 32], &[1; 32]), Err(CoreError::SameHuman));
    }

    #[test]
    fn only_counterparty_approves() {
        assert_eq!(check_transition(Proposed, Active, PartyB), Ok(()));
        assert_eq!(check_transition(Proposed, Active, PartyA), Err(CoreError::Unauthorized));
        assert_eq!(check_transition(Proposed, Active, Moderator), Err(CoreError::Unauthorized));
    }

    #[test]
    fn anyone_involved_can_revoke() {
        for from in [Proposed, Active] {
            for actor in [PartyA, PartyB, Moderator] {
                assert_eq!(check_transition(from, Revoked, actor), Ok(()));
            }
        }
    }

    #[test]
    fn revoked_is_terminal_and_no_backwards_moves() {
        for actor in [PartyA, PartyB, Moderator] {
            assert_eq!(check_transition(Revoked, Active, actor), Err(CoreError::InvalidTransition));
            assert_eq!(check_transition(Revoked, Proposed, actor), Err(CoreError::InvalidTransition));
            assert_eq!(check_transition(Active, Proposed, actor), Err(CoreError::InvalidTransition));
            assert_eq!(check_transition(Revoked, Revoked, actor), Err(CoreError::NoStateChange));
            assert_eq!(check_transition(Active, Active, actor), Err(CoreError::NoStateChange));
        }
    }
}
