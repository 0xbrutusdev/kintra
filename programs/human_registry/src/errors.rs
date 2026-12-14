use anchor_lang::prelude::*;
use kintra_core::CoreError;

#[error_code]
pub enum RegistryError {
    #[msg("Signer is not authorized for this action")]
    Unauthorized,
    #[msg("Signer is not the program upgrade authority")]
    NotUpgradeAuthority,
    #[msg("Program data account does not belong to this program")]
    InvalidProgramData,
    #[msg("Registry is paused")]
    Paused,
    #[msg("Human profile is archived")]
    HumanArchived,
    #[msg("Human profile is not identity-verified")]
    HumanNotVerified,
    #[msg("Claim state and authority are inconsistent")]
    InvalidClaimState,
    #[msg("New authority is invalid")]
    InvalidAuthority,
    #[msg("Grantee is invalid")]
    InvalidGrantee,
    #[msg("Expiry must be in the future")]
    InvalidExpiry,
    #[msg("Authorization does not belong to this human profile")]
    AuthorizationHumanMismatch,
    #[msg("Authorization is already revoked")]
    AlreadyRevoked,
    #[msg("Market association is already set")]
    MarketAlreadyAssociated,
    #[msg("A configured key must not be the default key")]
    InvalidConfigKey,
    #[msg("Nothing would change")]
    NoStateChange,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Unexpected internal check failure")]
    Internal,
}

/// Maps a pure-logic error onto this program's stable error codes.
pub fn core_err(e: CoreError) -> Error {
    match e {
        CoreError::Unauthorized => RegistryError::Unauthorized,
        CoreError::HumanArchived => RegistryError::HumanArchived,
        CoreError::HumanNotVerified => RegistryError::HumanNotVerified,
        CoreError::InvalidClaimState => RegistryError::InvalidClaimState,
        CoreError::InvalidAuthority => RegistryError::InvalidAuthority,
        CoreError::InvalidGrantee => RegistryError::InvalidGrantee,
        CoreError::InvalidExpiry => RegistryError::InvalidExpiry,
        CoreError::AuthorizationHumanMismatch => RegistryError::AuthorizationHumanMismatch,
        CoreError::AlreadyRevoked => RegistryError::AlreadyRevoked,
        CoreError::NoStateChange => RegistryError::NoStateChange,
        CoreError::MathOverflow => RegistryError::MathOverflow,
        _ => RegistryError::Internal,
    }
    .into()
}
