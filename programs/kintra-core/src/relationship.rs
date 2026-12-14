//! Human <-> token relationship state machine (spec 04 §2.B, spec 09 §1).
//!
//! On-chain statuses are a subset of the off-chain taxonomy: `AUTHORIZATION_PENDING` and
//! `EXPIRED` exist only in the backend / UI. An on-chain relationship whose authorization has
//! expired or been revoked is moved to `Revoked` by the permissionless staleness crank
//! ([`Actor::Anyone`]); until then consumers MUST re-check authorization liveness themselves.
//!
//! ```text
//!   register (creator)                    register (creator + live authorization)
//!          |                                           |
//!          v            human + live auth              v         human + live auth
//!   CommunityAssociated ------------------------> Authorized <--------------------> OfficialPartnership
//!          ^   |        <------------------------      |                                   |
//!          |   |           human / moderator           |                                   |
//!          |   |                                       |                                   |
//!          |   +------ human / moderator --------------+---- human / moderator / stale ----+
//!          |                                           |
//!          |                                           v
//!          +-------------- moderator (appeal) ----- Revoked
//! ```
//!
//! Invariant: `Authorized` and `OfficialPartnership` are only ever *entered* with a live, scoped
//! authorization, and only the human's authority can move a relationship *to* an official status
//! after registration. Identity verification alone never produces an official status.

use crate::CoreError;

/// On-chain relationship status. Mirrors the `ecosystem.set_relationship` status enum.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RelationshipStatus {
    /// Unofficial community association. Must be disclosed as such in every UI.
    CommunityAssociated,
    /// The human authorized this association.
    Authorized,
    /// The human declared an official partnership.
    OfficialPartnership,
    /// The association was revoked.
    Revoked,
}

impl RelationshipStatus {
    /// True for the statuses that claim the human's consent.
    pub fn is_official(&self) -> bool {
        matches!(self, RelationshipStatus::Authorized | RelationshipStatus::OfficialPartnership)
    }
}

/// Who is asking for a transition.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Actor {
    /// The current authority of the associated (verified, unarchived) human profile.
    HumanAuthority,
    /// The platform moderation authority (abuse response, appeals).
    Moderator,
    /// Anyone, via the staleness crank. Can only revoke an official status whose authorization
    /// is no longer live.
    Anyone,
}

/// `register_coin_association`: a creator may register a coin as `CommunityAssociated` freely,
/// or as `Authorized` when holding a live `TokenAssociation` authorization for it.
/// `OfficialPartnership` can never be self-declared by a creator, and nothing starts `Revoked`.
pub fn check_initial_status(status: RelationshipStatus, has_live_authorization: bool) -> Result<(), CoreError> {
    match status {
        RelationshipStatus::CommunityAssociated => Ok(()),
        RelationshipStatus::Authorized if has_live_authorization => Ok(()),
        RelationshipStatus::Authorized => Err(CoreError::AuthorizationRequired),
        RelationshipStatus::OfficialPartnership | RelationshipStatus::Revoked => Err(CoreError::InvalidTransition),
    }
}

/// Validates a status change.
///
/// `has_live_authorization` must be the result of
/// [`crate::authorization::check_authorization_live`] for the coin creator, the
/// `TokenAssociation` scope and this mint.
pub fn check_transition(
    from: RelationshipStatus,
    to: RelationshipStatus,
    actor: Actor,
    has_live_authorization: bool,
) -> Result<(), CoreError> {
    use RelationshipStatus::*;

    if from == to {
        return Err(CoreError::NoStateChange);
    }

    match (from, to) {
        // A revocation can only be lifted by the moderator (appeal outcome), and only back to
        // the unofficial status. Re-authorizing afterwards is a separate, human-signed step.
        (Revoked, CommunityAssociated) => match actor {
            Actor::Moderator => Ok(()),
            Actor::HumanAuthority | Actor::Anyone => Err(CoreError::Unauthorized),
        },
        (Revoked, _) => Err(CoreError::InvalidTransition),

        // Entering an official status: human authority + live authorization.
        (_, Authorized | OfficialPartnership) => {
            if actor != Actor::HumanAuthority {
                return Err(CoreError::Unauthorized);
            }
            if !has_live_authorization {
                return Err(CoreError::AuthorizationRequired);
            }
            Ok(())
        }

        // Downgrade to an unofficial association.
        (_, CommunityAssociated) => match actor {
            Actor::HumanAuthority | Actor::Moderator => Ok(()),
            Actor::Anyone => Err(CoreError::Unauthorized),
        },

        // Revocation.
        (_, Revoked) => match actor {
            Actor::HumanAuthority | Actor::Moderator => Ok(()),
            Actor::Anyone => {
                if !from.is_official() {
                    return Err(CoreError::Unauthorized);
                }
                if has_live_authorization {
                    return Err(CoreError::AuthorizationStillLive);
                }
                Ok(())
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Actor::*;
    use RelationshipStatus::*;

    const ALL: [RelationshipStatus; 4] = [CommunityAssociated, Authorized, OfficialPartnership, Revoked];
    const ACTORS: [Actor; 3] = [HumanAuthority, Moderator, Anyone];

    #[test]
    fn initial_status_rules() {
        assert_eq!(check_initial_status(CommunityAssociated, false), Ok(()));
        assert_eq!(check_initial_status(CommunityAssociated, true), Ok(()));
        assert_eq!(check_initial_status(Authorized, true), Ok(()));
        assert_eq!(check_initial_status(Authorized, false), Err(CoreError::AuthorizationRequired));
        assert_eq!(check_initial_status(OfficialPartnership, true), Err(CoreError::InvalidTransition));
        assert_eq!(check_initial_status(Revoked, true), Err(CoreError::InvalidTransition));
    }

    #[test]
    fn unauthorized_official_association_rejected() {
        for from in [CommunityAssociated, Authorized, OfficialPartnership] {
            for to in [Authorized, OfficialPartnership] {
                if from == to {
                    continue;
                }
                // without a live authorization nobody can do it
                for actor in ACTORS {
                    assert!(check_transition(from, to, actor, false).is_err(), "{from:?}->{to:?} by {actor:?}");
                }
                // with one, only the human authority can
                assert_eq!(check_transition(from, to, HumanAuthority, true), Ok(()));
                assert_eq!(check_transition(from, to, Moderator, true), Err(CoreError::Unauthorized));
                assert_eq!(check_transition(from, to, Anyone, true), Err(CoreError::Unauthorized));
                assert_eq!(check_transition(from, to, HumanAuthority, false), Err(CoreError::AuthorizationRequired));
            }
        }
    }

    #[test]
    fn revoked_cannot_be_used() {
        // Revoked never goes straight back to an official status, whoever asks.
        for actor in ACTORS {
            for live in [false, true] {
                assert_eq!(check_transition(Revoked, Authorized, actor, live), Err(CoreError::InvalidTransition));
                assert_eq!(check_transition(Revoked, OfficialPartnership, actor, live), Err(CoreError::InvalidTransition));
            }
        }
        // Only the moderator can lift a revocation, back to the unofficial status.
        assert_eq!(check_transition(Revoked, CommunityAssociated, Moderator, false), Ok(()));
        assert_eq!(check_transition(Revoked, CommunityAssociated, HumanAuthority, true), Err(CoreError::Unauthorized));
        assert_eq!(check_transition(Revoked, CommunityAssociated, Anyone, false), Err(CoreError::Unauthorized));
    }

    #[test]
    fn revocation_and_downgrade_rules() {
        for from in [CommunityAssociated, Authorized, OfficialPartnership] {
            for live in [false, true] {
                assert_eq!(check_transition(from, Revoked, HumanAuthority, live), Ok(()));
                assert_eq!(check_transition(from, Revoked, Moderator, live), Ok(()));
            }
        }
        for from in [Authorized, OfficialPartnership] {
            assert_eq!(check_transition(from, CommunityAssociated, HumanAuthority, false), Ok(()));
            assert_eq!(check_transition(from, CommunityAssociated, Moderator, false), Ok(()));
            assert_eq!(check_transition(from, CommunityAssociated, Anyone, false), Err(CoreError::Unauthorized));
        }
    }

    #[test]
    fn staleness_crank_rules() {
        assert_eq!(check_transition(Authorized, Revoked, Anyone, false), Ok(()));
        assert_eq!(check_transition(OfficialPartnership, Revoked, Anyone, false), Ok(()));
        assert_eq!(check_transition(Authorized, Revoked, Anyone, true), Err(CoreError::AuthorizationStillLive));
        assert_eq!(check_transition(OfficialPartnership, Revoked, Anyone, true), Err(CoreError::AuthorizationStillLive));
        // an unofficial association makes no claim, so there is nothing for the crank to revoke
        assert_eq!(check_transition(CommunityAssociated, Revoked, Anyone, false), Err(CoreError::Unauthorized));
    }

    #[test]
    fn no_op_rejected() {
        for s in ALL {
            for actor in ACTORS {
                assert_eq!(check_transition(s, s, actor, true), Err(CoreError::NoStateChange));
            }
        }
    }
}
