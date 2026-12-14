//! Identity claim states, scoped authorizations and authority checks (spec 09).
//!
//! Two things are deliberately kept apart:
//!
//! * **Identity verification** ([`ClaimState`]) — the platform checked that a wallet is
//!   controlled by the human. It says nothing about any token.
//! * **Authorization** ([`AuthorizationView`]) — the verified human explicitly allowed a specific
//!   grantee to do a specific thing, optionally for one mint, until an expiry.
//!
//! Verification is never treated as endorsement: no function in this module lets a claim state
//! alone satisfy an authorization requirement.

use crate::{CoreError, Key, ZERO_KEY};

/// Identity claim state of a human profile (spec 09 §1). Mirrors `zIdentityStatus`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClaimState {
    /// Nobody has claimed the profile.
    Unclaimed,
    /// A wallet asked to claim the profile.
    ClaimRequested,
    /// The claim is being reviewed.
    ReviewPending,
    /// The platform verified that `authority` is controlled by the human.
    IdentityVerified,
    /// The claim is disputed; the authority is frozen until resolved.
    Disputed,
    /// The claim was rejected.
    Rejected,
}

/// What an authorization allows (spec 09 §3). Mirrors `zAuthorizationScope`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Scope {
    /// Manage the profile on the human's behalf.
    ProfileManagement,
    /// Associate a token with the human as authorized / official.
    TokenAssociation,
    /// Act as the human's reward recipient.
    RewardRecipient,
    /// Propose / approve collaborations on the human's behalf.
    Collaboration,
}

/// The parts of a `HumanProfile` account the checks need.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HumanView {
    /// Address of the profile account.
    pub key: Key,
    /// Current identity claim state.
    pub claim_state: ClaimState,
    /// Wallet allowed to act for the human; `None` until verified.
    pub authority: Option<Key>,
    /// Revocation nonce: bumped on every authority or claim-state change.
    pub version: u64,
    /// Archived profiles can no longer authorize anything.
    pub archived: bool,
}

impl HumanView {
    /// True when the profile is verified, has an authority and is not archived — the only
    /// condition under which the authority may act.
    pub fn is_active(&self) -> bool {
        !self.archived && self.claim_state == ClaimState::IdentityVerified && self.authority.is_some()
    }

    /// Succeeds when `signer` is the current authority of an active profile.
    pub fn check_authority(&self, signer: &Key) -> Result<(), CoreError> {
        if self.archived {
            return Err(CoreError::HumanArchived);
        }
        if self.claim_state != ClaimState::IdentityVerified {
            return Err(CoreError::HumanNotVerified);
        }
        match self.authority {
            Some(authority) if authority == *signer && authority != ZERO_KEY => Ok(()),
            _ => Err(CoreError::Unauthorized),
        }
    }
}

/// The parts of an `Authorization` account the checks need.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthorizationView {
    /// Profile the authorization belongs to.
    pub human: Key,
    /// Wallet the authorization was granted to.
    pub grantee: Key,
    /// What it allows.
    pub scope: Scope,
    /// `Some(mint)` narrows the grant to one token; `None` covers any token.
    pub mint: Option<Key>,
    /// Unix seconds after which the grant is dead; `None` for no expiry.
    pub expires_at: Option<i64>,
    /// Set once by `revoke_association`; never cleared.
    pub revoked: bool,
    /// `HumanView::version` at the time the grant was issued.
    pub issued_version: u64,
}

/// What the caller wants to use an authorization for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthorizationRequest {
    /// Wallet that must be the grantee.
    pub grantee: Key,
    /// Required scope.
    pub scope: Scope,
    /// Mint the action concerns, if any.
    pub mint: Option<Key>,
    /// Current unix time in seconds.
    pub now: i64,
}

/// Mirrors `isAuthorizationLive` in `packages/shared/src/chain.ts`: not revoked, and either no
/// expiry or `expires_at > now` (an authorization is dead *at* its expiry second).
pub fn is_time_live(revoked: bool, expires_at: Option<i64>, now: i64) -> bool {
    !revoked && expires_at.map_or(true, |e| e > now)
}

/// Full liveness check used before anything is labelled official or delegated.
///
/// All of the following must hold:
/// 1. the profile is not archived, is `IdentityVerified` and has an authority;
/// 2. the authorization belongs to this profile;
/// 3. it was issued under the profile's **current** version (so it dies when the authority or
///    claim state changes);
/// 4. it is not revoked and not expired;
/// 5. grantee and scope match the request;
/// 6. if the grant is mint-narrowed, the request is for exactly that mint.
pub fn check_authorization_live(
    human: &HumanView,
    auth: &AuthorizationView,
    req: &AuthorizationRequest,
) -> Result<(), CoreError> {
    if human.archived {
        return Err(CoreError::HumanArchived);
    }
    if human.claim_state != ClaimState::IdentityVerified || human.authority.is_none() {
        return Err(CoreError::HumanNotVerified);
    }
    if auth.human != human.key {
        return Err(CoreError::AuthorizationHumanMismatch);
    }
    if auth.issued_version != human.version {
        return Err(CoreError::AuthorizationVersionStale);
    }
    if auth.revoked {
        return Err(CoreError::AuthorizationRevoked);
    }
    if !is_time_live(auth.revoked, auth.expires_at, req.now) {
        return Err(CoreError::AuthorizationExpired);
    }
    if auth.grantee != req.grantee || auth.grantee == ZERO_KEY {
        return Err(CoreError::AuthorizationGranteeMismatch);
    }
    if auth.scope != req.scope {
        return Err(CoreError::AuthorizationScopeMismatch);
    }
    if let Some(narrowed) = auth.mint {
        if req.mint != Some(narrowed) {
            return Err(CoreError::AuthorizationMintMismatch);
        }
    }
    Ok(())
}

/// `set_authority`: only the current authority of an active profile may hand over to a new,
/// different, non-zero authority.
pub fn check_set_authority(human: &HumanView, signer: &Key, new_authority: &Key) -> Result<(), CoreError> {
    human.check_authority(signer)?;
    if *new_authority == ZERO_KEY || Some(*new_authority) == human.authority {
        return Err(CoreError::InvalidAuthority);
    }
    Ok(())
}

/// `update_claim_state`: the (state, authority) pair must be consistent.
///
/// * `IdentityVerified` requires an authority.
/// * `Unclaimed` and `Rejected` must not carry an authority.
/// * The intermediate states may record the candidate / frozen authority, but
///   [`HumanView::check_authority`] refuses to let it act.
/// * Archived profiles cannot be updated.
pub fn check_claim_state_update(
    archived: bool,
    new_state: ClaimState,
    new_authority: Option<&Key>,
) -> Result<(), CoreError> {
    if archived {
        return Err(CoreError::HumanArchived);
    }
    if let Some(a) = new_authority {
        if *a == ZERO_KEY {
            return Err(CoreError::InvalidAuthority);
        }
    }
    match (new_state, new_authority) {
        (ClaimState::IdentityVerified, None) => Err(CoreError::InvalidClaimState),
        (ClaimState::Unclaimed, Some(_)) | (ClaimState::Rejected, Some(_)) => Err(CoreError::InvalidClaimState),
        _ => Ok(()),
    }
}

/// Next value of the revocation nonce.
pub fn next_version(version: u64) -> Result<u64, CoreError> {
    version.checked_add(1).ok_or(CoreError::MathOverflow)
}

/// `authorize_association`: only the current authority of an active profile may grant, the
/// grantee must be a real key, and an expiry (if any) must be in the future.
pub fn check_can_authorize(
    human: &HumanView,
    signer: &Key,
    grantee: &Key,
    expires_at: Option<i64>,
    now: i64,
) -> Result<(), CoreError> {
    human.check_authority(signer)?;
    if *grantee == ZERO_KEY {
        return Err(CoreError::InvalidGrantee);
    }
    if let Some(e) = expires_at {
        if e <= now {
            return Err(CoreError::InvalidExpiry);
        }
    }
    Ok(())
}

/// Who revoked an authorization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Revoker {
    /// The human's current authority.
    Authority,
    /// The grantee renounced the grant.
    Grantee,
    /// The platform verification authority (abuse response).
    VerificationAuthority,
}

/// `revoke_association`: the human's current authority, the grantee (renounce) or the
/// verification authority (abuse response) may revoke. Revocation is one-way.
///
/// `human` must be the profile the authorization belongs to. The authority is only recognised
/// while the profile is active (verified, unarchived); the grantee and the verification
/// authority can always revoke, so reducing privileges is possible in every profile state.
pub fn check_can_revoke(
    human: &HumanView,
    auth: &AuthorizationView,
    signer: &Key,
    verification_authority: &Key,
) -> Result<Revoker, CoreError> {
    if *signer == ZERO_KEY {
        return Err(CoreError::Unauthorized);
    }
    if auth.human != human.key {
        return Err(CoreError::AuthorizationHumanMismatch);
    }
    let revoker = if human.check_authority(signer).is_ok() {
        Revoker::Authority
    } else if auth.grantee == *signer {
        Revoker::Grantee
    } else if verification_authority == signer {
        Revoker::VerificationAuthority
    } else {
        return Err(CoreError::Unauthorized);
    };
    if auth.revoked {
        return Err(CoreError::AlreadyRevoked);
    }
    Ok(revoker)
}

/// `archive_human`: the human's current authority (opt-out) or the verification authority.
pub fn check_can_archive(
    human: &HumanView,
    signer: &Key,
    verification_authority: &Key,
) -> Result<(), CoreError> {
    if human.archived {
        return Err(CoreError::HumanArchived);
    }
    if *signer == ZERO_KEY {
        return Err(CoreError::Unauthorized);
    }
    if signer == verification_authority || human.check_authority(signer).is_ok() {
        return Ok(());
    }
    Err(CoreError::Unauthorized)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HUMAN: Key = [1; 32];
    const AUTHORITY: Key = [2; 32];
    const GRANTEE: Key = [3; 32];
    const MINT: Key = [4; 32];
    const OTHER: Key = [9; 32];
    const VERIFIER: Key = [7; 32];
    const NOW: i64 = 1_800_000_000;

    fn human() -> HumanView {
        HumanView { key: HUMAN, claim_state: ClaimState::IdentityVerified, authority: Some(AUTHORITY), version: 3, archived: false }
    }

    fn auth() -> AuthorizationView {
        AuthorizationView {
            human: HUMAN,
            grantee: GRANTEE,
            scope: Scope::TokenAssociation,
            mint: None,
            expires_at: Some(NOW + 60),
            revoked: false,
            issued_version: 3,
        }
    }

    fn req() -> AuthorizationRequest {
        AuthorizationRequest { grantee: GRANTEE, scope: Scope::TokenAssociation, mint: Some(MINT), now: NOW }
    }

    #[test]
    fn live_authorization_accepted() {
        assert_eq!(check_authorization_live(&human(), &auth(), &req()), Ok(()));
        // no expiry
        let a = AuthorizationView { expires_at: None, ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Ok(()));
        // narrowed to the requested mint
        let a = AuthorizationView { mint: Some(MINT), ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Ok(()));
    }

    #[test]
    fn revoked_authorization_unusable() {
        let a = AuthorizationView { revoked: true, ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Err(CoreError::AuthorizationRevoked));
        // even without an expiry
        let a = AuthorizationView { revoked: true, expires_at: None, ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Err(CoreError::AuthorizationRevoked));
    }

    #[test]
    fn expired_authorization_unusable() {
        let a = AuthorizationView { expires_at: Some(NOW), ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Err(CoreError::AuthorizationExpired));
        let a = AuthorizationView { expires_at: Some(NOW - 1), ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Err(CoreError::AuthorizationExpired));
        let a = AuthorizationView { expires_at: Some(NOW + 1), ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Ok(()));
        assert!(!is_time_live(false, Some(NOW), NOW));
        assert!(is_time_live(false, Some(NOW + 1), NOW));
        assert!(is_time_live(false, None, i64::MAX));
        assert!(!is_time_live(true, None, 0));
    }

    #[test]
    fn stale_version_unusable() {
        // authority rotated / claim state changed => version bumped => old grants die
        let h = HumanView { version: 4, ..human() };
        assert_eq!(check_authorization_live(&h, &auth(), &req()), Err(CoreError::AuthorizationVersionStale));
        let a = AuthorizationView { issued_version: 4, ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Err(CoreError::AuthorizationVersionStale));
    }

    #[test]
    fn mismatches_rejected() {
        let r = AuthorizationRequest { grantee: OTHER, ..req() };
        assert_eq!(check_authorization_live(&human(), &auth(), &r), Err(CoreError::AuthorizationGranteeMismatch));

        let r = AuthorizationRequest { scope: Scope::Collaboration, ..req() };
        assert_eq!(check_authorization_live(&human(), &auth(), &r), Err(CoreError::AuthorizationScopeMismatch));

        let a = AuthorizationView { mint: Some(OTHER), ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Err(CoreError::AuthorizationMintMismatch));

        // mint-narrowed grant cannot be used for a mint-less action
        let a = AuthorizationView { mint: Some(MINT), ..auth() };
        let r = AuthorizationRequest { mint: None, ..req() };
        assert_eq!(check_authorization_live(&human(), &a, &r), Err(CoreError::AuthorizationMintMismatch));

        let a = AuthorizationView { human: OTHER, ..auth() };
        assert_eq!(check_authorization_live(&human(), &a, &req()), Err(CoreError::AuthorizationHumanMismatch));
    }

    #[test]
    fn unverified_or_archived_human_cannot_back_an_authorization() {
        for state in [ClaimState::Unclaimed, ClaimState::ClaimRequested, ClaimState::ReviewPending, ClaimState::Disputed, ClaimState::Rejected] {
            let h = HumanView { claim_state: state, ..human() };
            assert_eq!(check_authorization_live(&h, &auth(), &req()), Err(CoreError::HumanNotVerified));
            assert!(!h.is_active());
        }
        let h = HumanView { authority: None, ..human() };
        assert_eq!(check_authorization_live(&h, &auth(), &req()), Err(CoreError::HumanNotVerified));
        let h = HumanView { archived: true, ..human() };
        assert_eq!(check_authorization_live(&h, &auth(), &req()), Err(CoreError::HumanArchived));
        assert!(human().is_active());
    }

    #[test]
    fn unauthorized_authority_update_rejected() {
        assert_eq!(check_set_authority(&human(), &AUTHORITY, &OTHER), Ok(()));
        assert_eq!(check_set_authority(&human(), &OTHER, &OTHER), Err(CoreError::Unauthorized));
        assert_eq!(check_set_authority(&human(), &GRANTEE, &GRANTEE), Err(CoreError::Unauthorized));
        assert_eq!(check_set_authority(&human(), &VERIFIER, &OTHER), Err(CoreError::Unauthorized));
        assert_eq!(check_set_authority(&human(), &ZERO_KEY, &OTHER), Err(CoreError::Unauthorized));
        assert_eq!(check_set_authority(&human(), &AUTHORITY, &ZERO_KEY), Err(CoreError::InvalidAuthority));
        assert_eq!(check_set_authority(&human(), &AUTHORITY, &AUTHORITY), Err(CoreError::InvalidAuthority));

        let h = HumanView { claim_state: ClaimState::Disputed, ..human() };
        assert_eq!(check_set_authority(&h, &AUTHORITY, &OTHER), Err(CoreError::HumanNotVerified));
        let h = HumanView { archived: true, ..human() };
        assert_eq!(check_set_authority(&h, &AUTHORITY, &OTHER), Err(CoreError::HumanArchived));
        let h = HumanView { authority: None, ..human() };
        assert_eq!(check_set_authority(&h, &ZERO_KEY, &OTHER), Err(CoreError::Unauthorized));
    }

    #[test]
    fn claim_state_consistency() {
        use ClaimState::*;
        assert_eq!(check_claim_state_update(false, IdentityVerified, Some(&AUTHORITY)), Ok(()));
        assert_eq!(check_claim_state_update(false, IdentityVerified, None), Err(CoreError::InvalidClaimState));
        assert_eq!(check_claim_state_update(false, Unclaimed, None), Ok(()));
        assert_eq!(check_claim_state_update(false, Unclaimed, Some(&AUTHORITY)), Err(CoreError::InvalidClaimState));
        assert_eq!(check_claim_state_update(false, Rejected, Some(&AUTHORITY)), Err(CoreError::InvalidClaimState));
        assert_eq!(check_claim_state_update(false, Disputed, Some(&AUTHORITY)), Ok(()));
        assert_eq!(check_claim_state_update(false, ReviewPending, None), Ok(()));
        assert_eq!(check_claim_state_update(false, Disputed, Some(&ZERO_KEY)), Err(CoreError::InvalidAuthority));
        assert_eq!(check_claim_state_update(true, Unclaimed, None), Err(CoreError::HumanArchived));
        assert_eq!(next_version(3), Ok(4));
        assert_eq!(next_version(u64::MAX), Err(CoreError::MathOverflow));
    }

    #[test]
    fn only_active_authority_can_authorize() {
        assert_eq!(check_can_authorize(&human(), &AUTHORITY, &GRANTEE, Some(NOW + 1), NOW), Ok(()));
        assert_eq!(check_can_authorize(&human(), &AUTHORITY, &GRANTEE, None, NOW), Ok(()));
        assert_eq!(check_can_authorize(&human(), &OTHER, &GRANTEE, None, NOW), Err(CoreError::Unauthorized));
        assert_eq!(check_can_authorize(&human(), &VERIFIER, &GRANTEE, None, NOW), Err(CoreError::Unauthorized));
        assert_eq!(check_can_authorize(&human(), &AUTHORITY, &ZERO_KEY, None, NOW), Err(CoreError::InvalidGrantee));
        assert_eq!(check_can_authorize(&human(), &AUTHORITY, &GRANTEE, Some(NOW), NOW), Err(CoreError::InvalidExpiry));
        let h = HumanView { claim_state: ClaimState::ReviewPending, ..human() };
        assert_eq!(check_can_authorize(&h, &AUTHORITY, &GRANTEE, None, NOW), Err(CoreError::HumanNotVerified));
    }

    #[test]
    fn revocation_rules() {
        let a = auth();
        let h = human();
        assert_eq!(check_can_revoke(&h, &a, &AUTHORITY, &VERIFIER), Ok(Revoker::Authority));
        assert_eq!(check_can_revoke(&h, &a, &GRANTEE, &VERIFIER), Ok(Revoker::Grantee));
        assert_eq!(check_can_revoke(&h, &a, &VERIFIER, &VERIFIER), Ok(Revoker::VerificationAuthority));
        assert_eq!(check_can_revoke(&h, &a, &OTHER, &VERIFIER), Err(CoreError::Unauthorized));
        assert_eq!(check_can_revoke(&h, &a, &ZERO_KEY, &VERIFIER), Err(CoreError::Unauthorized));

        // the profile is disputed / lost its authority: grantee and verifier can still revoke,
        // the frozen authority cannot act
        let frozen = HumanView { claim_state: ClaimState::Disputed, ..human() };
        assert_eq!(check_can_revoke(&frozen, &a, &GRANTEE, &VERIFIER), Ok(Revoker::Grantee));
        assert_eq!(check_can_revoke(&frozen, &a, &VERIFIER, &VERIFIER), Ok(Revoker::VerificationAuthority));
        assert_eq!(check_can_revoke(&frozen, &a, &AUTHORITY, &VERIFIER), Err(CoreError::Unauthorized));
        let archived = HumanView { archived: true, ..human() };
        assert_eq!(check_can_revoke(&archived, &a, &GRANTEE, &VERIFIER), Ok(Revoker::Grantee));

        // wrong profile for this authorization
        let other_human = HumanView { key: OTHER, ..human() };
        assert_eq!(check_can_revoke(&other_human, &a, &AUTHORITY, &VERIFIER), Err(CoreError::AuthorizationHumanMismatch));

        // one-way
        let revoked = AuthorizationView { revoked: true, ..a };
        assert_eq!(check_can_revoke(&h, &revoked, &AUTHORITY, &VERIFIER), Err(CoreError::AlreadyRevoked));
        assert_eq!(check_can_revoke(&h, &revoked, &GRANTEE, &VERIFIER), Err(CoreError::AlreadyRevoked));
    }

    #[test]
    fn archive_rules() {
        assert_eq!(check_can_archive(&human(), &AUTHORITY, &VERIFIER), Ok(()));
        assert_eq!(check_can_archive(&human(), &VERIFIER, &VERIFIER), Ok(()));
        assert_eq!(check_can_archive(&human(), &OTHER, &VERIFIER), Err(CoreError::Unauthorized));
        assert_eq!(check_can_archive(&human(), &GRANTEE, &VERIFIER), Err(CoreError::Unauthorized));
        let h = HumanView { archived: true, ..human() };
        assert_eq!(check_can_archive(&h, &VERIFIER, &VERIFIER), Err(CoreError::HumanArchived));
        // an unverified profile's recorded authority cannot archive
        let h = HumanView { claim_state: ClaimState::Disputed, ..human() };
        assert_eq!(check_can_archive(&h, &AUTHORITY, &VERIFIER), Err(CoreError::Unauthorized));
    }
}
