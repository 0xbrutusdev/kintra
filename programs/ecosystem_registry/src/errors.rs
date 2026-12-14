use anchor_lang::prelude::*;
use kintra_core::CoreError;

#[error_code]
pub enum EcosystemError {
    #[msg("Signer is not authorized for this action")]
    Unauthorized,
    #[msg("Signer is not the program upgrade authority")]
    NotUpgradeAuthority,
    #[msg("Program data account does not belong to this program")]
    InvalidProgramData,
    #[msg("Registry is paused")]
    Paused,
    #[msg("A configured key must not be the default key")]
    InvalidConfigKey,
    #[msg("Attestor must be the mint keypair or the configured registrar")]
    InvalidAttestor,
    #[msg("Human profile does not match the record")]
    HumanMismatch,
    #[msg("Human profile is archived")]
    HumanArchived,
    #[msg("Human profile is not identity-verified")]
    HumanNotVerified,
    #[msg("An official status requires a live authorization")]
    AuthorizationRequired,
    #[msg("Authorization belongs to a different human profile")]
    AuthorizationHumanMismatch,
    #[msg("Authorization was not granted to the coin creator / signer")]
    AuthorizationGranteeMismatch,
    #[msg("Authorization has the wrong scope")]
    AuthorizationScopeMismatch,
    #[msg("Authorization is narrowed to a different mint")]
    AuthorizationMintMismatch,
    #[msg("Authorization has been revoked")]
    AuthorizationRevoked,
    #[msg("Authorization has expired")]
    AuthorizationExpired,
    #[msg("Authorization was issued under an older registry version")]
    AuthorizationVersionStale,
    #[msg("Authorization account is not the one recorded on the relationship")]
    AuthorizationAccountMismatch,
    #[msg("Authorization is still live")]
    AuthorizationStillLive,
    #[msg("Requested status equals the current status")]
    NoStateChange,
    #[msg("Transition is not allowed by the state machine")]
    InvalidTransition,
    #[msg("A collaboration needs two distinct humans")]
    SameHuman,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Unexpected internal check failure")]
    Internal,
}

/// Maps a pure-logic error onto this program's stable error codes.
pub fn core_err(e: CoreError) -> Error {
    match e {
        CoreError::Unauthorized => EcosystemError::Unauthorized,
        CoreError::HumanArchived => EcosystemError::HumanArchived,
        CoreError::HumanNotVerified => EcosystemError::HumanNotVerified,
        CoreError::AuthorizationRequired => EcosystemError::AuthorizationRequired,
        CoreError::AuthorizationHumanMismatch => EcosystemError::AuthorizationHumanMismatch,
        CoreError::AuthorizationGranteeMismatch => EcosystemError::AuthorizationGranteeMismatch,
        CoreError::AuthorizationScopeMismatch => EcosystemError::AuthorizationScopeMismatch,
        CoreError::AuthorizationMintMismatch => EcosystemError::AuthorizationMintMismatch,
        CoreError::AuthorizationRevoked => EcosystemError::AuthorizationRevoked,
        CoreError::AuthorizationExpired => EcosystemError::AuthorizationExpired,
        CoreError::AuthorizationVersionStale => EcosystemError::AuthorizationVersionStale,
        CoreError::AuthorizationStillLive => EcosystemError::AuthorizationStillLive,
        CoreError::NoStateChange => EcosystemError::NoStateChange,
        CoreError::InvalidTransition => EcosystemError::InvalidTransition,
        CoreError::SameHuman => EcosystemError::SameHuman,
        CoreError::MathOverflow => EcosystemError::MathOverflow,
        _ => EcosystemError::Internal,
    }
    .into()
}
