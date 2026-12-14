//! Error type shared by all pure checks. Each Anchor program maps these onto its own
//! `#[error_code]` enum so that on-chain error codes stay stable per program.

use core::fmt;

/// Every way a pure KINTRA check can fail.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CoreError {
    // ---- arithmetic ----
    /// A checked arithmetic operation overflowed or underflowed.
    MathOverflow,

    // ---- fee distribution ----
    /// The recipient list is empty.
    NoRecipients,
    /// The recipient list is longer than [`crate::fees::MAX_RECIPIENTS`].
    TooManyRecipients,
    /// A recipient has a zero share.
    ZeroShare,
    /// Recipient shares do not sum to exactly [`crate::fees::BPS_DENOMINATOR`].
    SharesDoNotSumToDenominator,
    /// The same recipient key appears more than once.
    DuplicateRecipient,
    /// A recipient key is the all-zero key.
    InvalidRecipient,
    /// The dust recipient index is out of range, is not a PROTOCOL recipient, or is not the
    /// first PROTOCOL recipient.
    InvalidDustRecipient,
    /// A zero amount was supplied where a positive amount is required.
    ZeroAmount,

    // ---- claims ----
    /// There is nothing left to claim (also the result of a duplicate claim).
    NothingToClaim,
    /// The requested claim exceeds `accrued - claimed`.
    ClaimExceedsAccrued,
    /// Ledger invariant broken: `claimed > accrued`, or the vault holds less than is owed.
    AccountingInvariantViolated,

    // ---- timelock ----
    /// The timelock has not elapsed yet.
    TimelockNotElapsed,

    // ---- identity / authorization ----
    /// The signer is not allowed to perform this action.
    Unauthorized,
    /// The human profile is archived.
    HumanArchived,
    /// The human profile is not in the `IdentityVerified` state.
    HumanNotVerified,
    /// The claim state and the authority field are inconsistent
    /// (e.g. `IdentityVerified` without an authority).
    InvalidClaimState,
    /// The new authority is the zero key or equals the current authority.
    InvalidAuthority,
    /// The grantee is the zero key.
    InvalidGrantee,
    /// The expiry is not in the future.
    InvalidExpiry,
    /// The authorization belongs to a different human profile.
    AuthorizationHumanMismatch,
    /// The authorization was granted to a different grantee.
    AuthorizationGranteeMismatch,
    /// The authorization has a different scope.
    AuthorizationScopeMismatch,
    /// The authorization is narrowed to a different mint (or is mint-narrowed and no mint was requested).
    AuthorizationMintMismatch,
    /// The authorization has been revoked.
    AuthorizationRevoked,
    /// The authorization has expired.
    AuthorizationExpired,
    /// The authorization was issued under an older registry version (the authority or claim
    /// state changed since).
    AuthorizationVersionStale,
    /// The authorization is already revoked.
    AlreadyRevoked,

    // ---- relationship / collaboration state machines ----
    /// The requested status equals the current status.
    NoStateChange,
    /// The requested transition is not part of the state machine.
    InvalidTransition,
    /// An official status was requested without a live authorization.
    AuthorizationRequired,
    /// The authorization is still live, so the permissionless staleness crank may not act.
    AuthorizationStillLive,
    /// A collaboration needs two distinct humans.
    SameHuman,
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(self, f)
    }
}

impl std::error::Error for CoreError {}
