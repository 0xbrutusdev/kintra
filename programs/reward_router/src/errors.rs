use anchor_lang::prelude::*;
use kintra_core::CoreError;

#[error_code]
pub enum RouterError {
    #[msg("Signer is not authorized for this action")]
    Unauthorized,
    #[msg("Signer is not the program upgrade authority")]
    NotUpgradeAuthority,
    #[msg("Program data account does not belong to this program")]
    InvalidProgramData,
    #[msg("Router or distribution is paused")]
    Paused,
    #[msg("A configured key must not be the default key")]
    InvalidConfigKey,
    #[msg("Nothing would change")]
    NoStateChange,
    #[msg("Distribution has no recipients")]
    NoRecipients,
    #[msg("Distribution has too many recipients")]
    TooManyRecipients,
    #[msg("A recipient has a zero share")]
    ZeroShare,
    #[msg("Recipient shares must sum to exactly 10000 bps")]
    SharesDoNotSumToDenominator,
    #[msg("A recipient appears more than once")]
    DuplicateRecipient,
    #[msg("A recipient key is invalid")]
    InvalidRecipient,
    #[msg("Dust recipient must be the first PROTOCOL recipient")]
    InvalidDustRecipient,
    #[msg("Timelock is below the configured minimum")]
    TimelockTooShort,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Token mint does not match the distribution fee mint")]
    InvalidMint,
    #[msg("Vault account does not match the distribution vault")]
    InvalidVault,
    #[msg("Expected one claim record per recipient, in recipient order")]
    ClaimRecordCountMismatch,
    #[msg("Claim record is not the PDA for this distribution and recipient")]
    InvalidClaimRecord,
    #[msg("Claim record must be writable")]
    ClaimRecordNotWritable,
    #[msg("Vault did not receive exactly the recorded amount")]
    UnexpectedVaultDelta,
    #[msg("Nothing to claim")]
    NothingToClaim,
    #[msg("Claim exceeds accrued minus claimed")]
    ClaimExceedsAccrued,
    #[msg("Accounting invariant violated")]
    AccountingInvariantViolated,
    #[msg("No pending update")]
    NoPendingUpdate,
    #[msg("Timelock has not elapsed")]
    TimelockNotElapsed,
    #[msg("Human profile is archived")]
    HumanArchived,
    #[msg("Human profile is not identity-verified")]
    HumanNotVerified,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Unexpected internal check failure")]
    Internal,
}

/// Maps a pure-logic error onto this program's stable error codes.
pub fn core_err(e: CoreError) -> Error {
    match e {
        CoreError::MathOverflow => RouterError::MathOverflow,
        CoreError::NoRecipients => RouterError::NoRecipients,
        CoreError::TooManyRecipients => RouterError::TooManyRecipients,
        CoreError::ZeroShare => RouterError::ZeroShare,
        CoreError::SharesDoNotSumToDenominator => RouterError::SharesDoNotSumToDenominator,
        CoreError::DuplicateRecipient => RouterError::DuplicateRecipient,
        CoreError::InvalidRecipient => RouterError::InvalidRecipient,
        CoreError::InvalidDustRecipient => RouterError::InvalidDustRecipient,
        CoreError::ZeroAmount => RouterError::ZeroAmount,
        CoreError::NothingToClaim => RouterError::NothingToClaim,
        CoreError::ClaimExceedsAccrued => RouterError::ClaimExceedsAccrued,
        CoreError::AccountingInvariantViolated => RouterError::AccountingInvariantViolated,
        CoreError::TimelockNotElapsed => RouterError::TimelockNotElapsed,
        CoreError::Unauthorized => RouterError::Unauthorized,
        CoreError::HumanArchived => RouterError::HumanArchived,
        CoreError::HumanNotVerified => RouterError::HumanNotVerified,
        _ => RouterError::Internal,
    }
    .into()
}
