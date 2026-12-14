//! # KINTRA Reward Router (Program C, spec 04 §2.C, spec 11)
//!
//! **UNAUDITED. UNDEPLOYED. The program ID below is a placeholder.** See `programs/README.md`.
//!
//! Holds trade fees that were collected elsewhere (see "Meteora DBC" in the README — that
//! integration is UNVALIDATED) and makes them claimable by a fixed, versioned set of recipients.
//!
//! Invariants:
//! * Recipient shares sum to exactly 10_000 bps (checked at init, at propose, and again on
//!   every split).
//! * Each share is `floor(fee * bps / 10_000)`; the rounding dust goes to the first PROTOCOL
//!   recipient. Σ accruals of one `record_fee` == the amount deposited.
//! * `claimed <= accrued` for every recipient; a claim pays at most `accrued − claimed`; a
//!   repeated claim fails with `NothingToClaim`.
//! * `vault balance >= total_recorded − total_claimed` (checked before every payout); a deposit
//!   must increase the vault by exactly the recorded amount.
//! * Changing the recipient list is timelocked and never alters an existing `ClaimRecord`:
//!   balances accrued under an old version stay claimable in full by the old recipients.
//!
//! Pause policy (deliberate choice): `pause` blocks **inflows and configuration changes**
//! (`initialize_distribution`, `record_fee`, propose / apply of updates). **Claims stay open.**
//! Rationale: a claim only moves an amount that was already accrued to a recipient fixed at
//! accrual time, so keeping claims open means the emergency key can never freeze user funds and
//! is not worth stealing. The cost: pausing cannot stop payouts if an accrual bug has already
//! inflated a ledger; the solvency check bounds the damage to the vault of that one
//! (market, mint) distribution.
//!
//! Tokens: classic SPL Token program only (`anchor_spl::token::Token`). Token-2022 mints are
//! rejected by the account types, which rules out transfer-fee / transfer-hook / permanent-
//! delegate extensions. Every token account is checked for token program, mint and authority.
//!
//! CPI / re-entrancy: the only CPI targets are the System Program (account creation) and the SPL
//! Token program (`transfer_checked`), both pinned by `Program<'info, _>` types. Neither calls
//! back into this program. In `claim` all ledger updates happen before the transfer.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};
use human_registry::state::{HumanProfile, HUMAN_SEED};
use kintra_core::claims::{self, ClaimLedger};
use kintra_core::fees::{self, ShareSpec};
use kintra_core::timelock;

pub mod errors;
pub mod events;
pub mod state;

use errors::{core_err, RouterError};
use events::*;
use state::*;

// PLACEHOLDER — not deployed. Replace with the real program ID before any deployment.
declare_id!("G9vQa6tN29RqdbLYCCxsT9WXnoXfA4TR7iQSUV5Efs4S");

#[program]
pub mod reward_router {
    use super::*;

    /// One-time setup. Signer must be the program's upgrade authority.
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        admin: Pubkey,
        emergency_authority: Pubkey,
        min_timelock_slots: u64,
    ) -> Result<()> {
        require_keys(&[admin, emergency_authority])?;
        let config = &mut ctx.accounts.config;
        config.admin = admin;
        config.emergency_authority = emergency_authority;
        config.min_timelock_slots = min_timelock_slots;
        config.paused = false;
        config.bump = ctx.bumps.config;
        emit!(ConfigInitialized { admin, emergency_authority, min_timelock_slots });
        Ok(())
    }

    /// Rotates the admin / emergency authority and the minimum timelock. Admin only.
    /// The minimum applies to distributions created afterwards.
    pub fn update_config(
        ctx: Context<UpdateConfig>,
        admin: Pubkey,
        emergency_authority: Pubkey,
        min_timelock_slots: u64,
    ) -> Result<()> {
        require_keys(&[admin, emergency_authority])?;
        let config = &mut ctx.accounts.config;
        config.admin = admin;
        config.emergency_authority = emergency_authority;
        config.min_timelock_slots = min_timelock_slots;
        emit!(ConfigUpdated { admin, emergency_authority, min_timelock_slots });
        Ok(())
    }

    /// Global emergency pause. Emergency authority only. Claims stay open (see module docs).
    pub fn pause(ctx: Context<SetGlobalPause>) -> Result<()> {
        set_global_pause(ctx, true)
    }

    /// Lifts the global pause. Emergency authority only.
    pub fn resume(ctx: Context<SetGlobalPause>) -> Result<()> {
        set_global_pause(ctx, false)
    }

    /// Pauses one distribution. Emergency authority only. Claims stay open.
    pub fn pause_distribution(ctx: Context<SetDistributionPause>) -> Result<()> {
        set_distribution_pause(ctx, true)
    }

    /// Resumes one distribution. Emergency authority only.
    pub fn resume_distribution(ctx: Context<SetDistributionPause>) -> Result<()> {
        set_distribution_pause(ctx, false)
    }

    /// Creates the distribution and its vault for (market, fee_mint). Admin only.
    ///
    /// `recipients` must have 1..=8 entries with distinct non-default keys, non-zero shares
    /// summing to exactly 10_000 bps, and `dust_index` must point at the first PROTOCOL entry.
    pub fn initialize_distribution(
        ctx: Context<InitializeDistribution>,
        recipients: Vec<Recipient>,
        dust_index: u8,
        timelock_slots: u64,
        update_authority: Pubkey,
        fee_authority: Pubkey,
    ) -> Result<()> {
        require!(!ctx.accounts.config.paused, RouterError::Paused);
        require_keys(&[update_authority, fee_authority])?;
        require!(timelock_slots >= ctx.accounts.config.min_timelock_slots, RouterError::TimelockTooShort);
        validate_recipients(&recipients, dust_index)?;

        let slot = Clock::get()?.slot;
        let distribution_key = ctx.accounts.distribution.key();
        let d = &mut ctx.accounts.distribution;
        d.market = ctx.accounts.market.key();
        d.fee_mint = ctx.accounts.fee_mint.key();
        d.vault = ctx.accounts.vault.key();
        d.update_authority = update_authority;
        d.fee_authority = fee_authority;
        d.version = 1;
        d.effective_slot = slot;
        d.recipients = recipients.clone();
        d.dust_index = dust_index;
        d.timelock_slots = timelock_slots;
        d.pending = None;
        d.paused = false;
        d.total_recorded = 0;
        d.total_claimed = 0;
        d.fee_seq = 0;
        d.bump = ctx.bumps.distribution;
        d.vault_bump = ctx.bumps.vault;

        emit!(DistributionInitialized {
            distribution: distribution_key,
            market: d.market,
            fee_mint: d.fee_mint,
            vault: d.vault,
            update_authority,
            fee_authority,
            version: 1,
            effective_slot: slot,
            recipients,
            dust_index,
            timelock_slots,
        });
        Ok(())
    }

    /// Rotates a distribution's update / fee authorities. Admin only. Does not touch recipients.
    pub fn set_distribution_authorities(
        ctx: Context<SetDistributionAuthorities>,
        update_authority: Pubkey,
        fee_authority: Pubkey,
    ) -> Result<()> {
        require_keys(&[update_authority, fee_authority])?;
        let distribution_key = ctx.accounts.distribution.key();
        let d = &mut ctx.accounts.distribution;
        d.update_authority = update_authority;
        d.fee_authority = fee_authority;
        emit!(DistributionAuthoritiesChanged { distribution: distribution_key, update_authority, fee_authority });
        Ok(())
    }

    /// Opens the (empty) claim ledger for `recipient` in a distribution. Permissionless: the
    /// record confers no rights by itself. Every current recipient needs one before
    /// `record_fee` can run.
    pub fn open_claim(ctx: Context<OpenClaim>, recipient: Pubkey) -> Result<()> {
        require_keys(&[recipient])?;
        let record_key = ctx.accounts.claim_record.key();
        let record = &mut ctx.accounts.claim_record;
        record.distribution = ctx.accounts.distribution.key();
        record.recipient = recipient;
        record.accrued = 0;
        record.claimed = 0;
        record.last_accrual_version = 0;
        record.bump = ctx.bumps.claim_record;
        emit!(ClaimOpened {
            distribution: record.distribution,
            recipient,
            claim_record: record_key,
            payer: ctx.accounts.payer.key(),
        });
        Ok(())
    }

    /// Deposits `amount` fee tokens into the vault and accrues them to the current recipients.
    /// `fee_authority` only. Blocked while paused.
    ///
    /// `remaining_accounts`: exactly one writable `ClaimRecord` per recipient, in recipient
    /// order. Each is checked for owner program, discriminator, PDA derivation, distribution and
    /// recipient.
    ///
    /// Replay: `source_ref` is an audit reference only. Replaying a call cannot create value,
    /// because every call must move `amount` real tokens into the vault (verified by balance
    /// delta); `fee_seq` gives each accrual a unique on-chain sequence number.
    pub fn record_fee<'info>(
        ctx: Context<'info, RecordFee<'info>>,
        amount: u64,
        source_ref: [u8; 32],
    ) -> Result<()> {
        require!(!ctx.accounts.config.paused && !ctx.accounts.distribution.paused, RouterError::Paused);
        require!(amount > 0, RouterError::ZeroAmount);

        let distribution_key = ctx.accounts.distribution.key();
        let recipients = ctx.accounts.distribution.recipients.clone();
        let dust_index = usize::from(ctx.accounts.distribution.dust_index);
        require!(ctx.remaining_accounts.len() == recipients.len(), RouterError::ClaimRecordCountMismatch);

        // Compute the split first: a corrupted configuration fails before any token moves.
        let mut bps = [0u16; MAX_RECIPIENTS];
        require!(recipients.len() <= MAX_RECIPIENTS, RouterError::TooManyRecipients);
        for (slot, r) in bps.iter_mut().zip(recipients.iter()) {
            *slot = r.bps;
        }
        let split = fees::split_fee(amount, &bps[..recipients.len()], dust_index).map_err(core_err)?;
        require!(split.total().map_err(core_err)? == amount, RouterError::AccountingInvariantViolated);

        // Move the tokens and verify the vault received exactly `amount`.
        let balance_before = ctx.accounts.vault.amount;
        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.source.to_account_info(),
                    mint: ctx.accounts.fee_mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.fee_authority.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.fee_mint.decimals,
        )?;
        ctx.accounts.vault.reload()?;
        claims::check_exact_deposit(balance_before, ctx.accounts.vault.amount, amount)
            .map_err(|_| error!(RouterError::UnexpectedVaultDelta))?;

        let d = &mut ctx.accounts.distribution;
        d.total_recorded = d.total_recorded.checked_add(amount).ok_or(RouterError::MathOverflow)?;
        d.fee_seq = d.fee_seq.checked_add(1).ok_or(RouterError::MathOverflow)?;
        claims::check_solvency(ctx.accounts.vault.amount, d.total_recorded, d.total_claimed).map_err(core_err)?;
        let (version, fee_seq, market, fee_mint) = (d.version, d.fee_seq, d.market, d.fee_mint);

        for ((recipient, share), info) in recipients.iter().zip(split.amounts()).zip(ctx.remaining_accounts.iter()) {
            require!(info.is_writable, RouterError::ClaimRecordNotWritable);
            // Owner-program and discriminator checks happen inside `Account::try_from`.
            let mut record: Account<'info, ClaimRecord> = Account::try_from(info)?;
            let expected = Pubkey::create_program_address(
                &[CLAIM_SEED, distribution_key.as_ref(), recipient.key.as_ref(), &[record.bump]],
                &crate::ID,
            )
            .map_err(|_| error!(RouterError::InvalidClaimRecord))?;
            require_keys_eq!(expected, info.key(), RouterError::InvalidClaimRecord);
            require!(
                record.distribution == distribution_key && record.recipient == recipient.key,
                RouterError::InvalidClaimRecord
            );

            let ledger = ClaimLedger { accrued: record.accrued, claimed: record.claimed }
                .accrue(*share)
                .map_err(core_err)?;
            record.accrued = ledger.accrued;
            record.last_accrual_version = version;
            record.exit(&crate::ID)?;

            emit!(FeeAccrued {
                distribution: distribution_key,
                market,
                recipient: recipient.key,
                role: recipient.role,
                fee_mint,
                amount: *share,
                accrued_total: ledger.accrued,
                version,
                fee_seq,
            });
        }

        let dust_recipient = recipients.get(split.dust_index()).map(|r| r.key).ok_or(RouterError::InvalidDustRecipient)?;
        emit!(FeeRecorded {
            distribution: distribution_key,
            market,
            fee_mint,
            amount,
            version,
            fee_seq,
            source_ref,
            dust: split.dust(),
            dust_recipient,
            fee_authority: ctx.accounts.fee_authority.key(),
        });
        Ok(())
    }

    /// Proposes a new recipient list. `update_authority` only; blocked while paused. Replaces
    /// any earlier pending proposal and restarts the timelock.
    pub fn propose_update_distribution(
        ctx: Context<UpdateDistribution>,
        recipients: Vec<Recipient>,
        dust_index: u8,
    ) -> Result<()> {
        require!(!ctx.accounts.config.paused && !ctx.accounts.distribution.paused, RouterError::Paused);
        validate_recipients(&recipients, dust_index)?;
        let slot = Clock::get()?.slot;
        let distribution_key = ctx.accounts.distribution.key();
        let d = &mut ctx.accounts.distribution;
        let earliest_apply_slot = timelock::earliest_apply_slot(slot, d.timelock_slots).map_err(core_err)?;
        d.pending = Some(PendingUpdate {
            recipients: recipients.clone(),
            dust_index,
            proposed_slot: slot,
            earliest_apply_slot,
        });
        emit!(DistributionUpdateProposed {
            distribution: distribution_key,
            current_version: d.version,
            recipients,
            dust_index,
            proposed_slot: slot,
            earliest_apply_slot,
            by: ctx.accounts.update_authority.key(),
        });
        Ok(())
    }

    /// Withdraws the pending proposal. `update_authority` only; allowed while paused.
    pub fn cancel_update_distribution(ctx: Context<UpdateDistribution>) -> Result<()> {
        let distribution_key = ctx.accounts.distribution.key();
        let d = &mut ctx.accounts.distribution;
        require!(d.pending.is_some(), RouterError::NoPendingUpdate);
        d.pending = None;
        emit!(DistributionUpdateCancelled {
            distribution: distribution_key,
            current_version: d.version,
            by: ctx.accounts.update_authority.key(),
        });
        Ok(())
    }

    /// Applies the pending proposal once the timelock has elapsed. `update_authority` only;
    /// blocked while paused. Only *future* `record_fee` calls use the new list; existing
    /// `ClaimRecord`s are not touched, so balances accrued under the old version are preserved.
    pub fn apply_update_distribution(ctx: Context<UpdateDistribution>) -> Result<()> {
        require!(!ctx.accounts.config.paused && !ctx.accounts.distribution.paused, RouterError::Paused);
        let slot = Clock::get()?.slot;
        let distribution_key = ctx.accounts.distribution.key();
        let d = &mut ctx.accounts.distribution;
        let pending = d.pending.take().ok_or(RouterError::NoPendingUpdate)?;
        timelock::check_elapsed(slot, pending.earliest_apply_slot).map_err(core_err)?;
        // Re-validate at apply time (defence in depth).
        validate_recipients(&pending.recipients, pending.dust_index)?;

        let previous_version = d.version;
        d.version = d.version.checked_add(1).ok_or(RouterError::MathOverflow)?;
        d.effective_slot = slot;
        d.recipients = pending.recipients.clone();
        d.dust_index = pending.dust_index;
        emit!(DistributionUpdated {
            distribution: distribution_key,
            previous_version,
            version: d.version,
            effective_slot: slot,
            recipients: pending.recipients,
            dust_index: pending.dust_index,
            by: ctx.accounts.update_authority.key(),
        });
        Ok(())
    }

    /// Wallet claim: pays `amount` (or everything claimable when `None`) to a token account
    /// owned by the recipient. NOT blocked by pause.
    pub fn claim(ctx: Context<ClaimRewards>, amount: Option<u64>) -> Result<()> {
        let claimant = ctx.accounts.recipient.key();
        pay_out(
            &mut ctx.accounts.distribution,
            &mut ctx.accounts.claim_record,
            &ctx.accounts.fee_mint,
            &ctx.accounts.vault,
            &ctx.accounts.destination,
            &ctx.accounts.token_program,
            claimant,
            amount,
        )
    }

    /// Human claim: the recipient key is a `HumanProfile`; the signer must be that profile's
    /// current authority and the profile must be identity-verified and unarchived. Pays to a
    /// token account owned by the authority. NOT blocked by pause.
    pub fn claim_human(ctx: Context<ClaimHumanRewards>, amount: Option<u64>) -> Result<()> {
        let claimant = ctx.accounts.authority.key();
        let human_key = ctx.accounts.human_profile.key();
        ctx.accounts
            .human_profile
            .view(&human_key)
            .check_authority(&claimant.to_bytes())
            .map_err(core_err)?;
        pay_out(
            &mut ctx.accounts.distribution,
            &mut ctx.accounts.claim_record,
            &ctx.accounts.fee_mint,
            &ctx.accounts.vault,
            &ctx.accounts.destination,
            &ctx.accounts.token_program,
            claimant,
            amount,
        )
    }
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

fn require_keys(keys: &[Pubkey]) -> Result<()> {
    let zero = Pubkey::default();
    require!(keys.iter().all(|k| *k != zero), RouterError::InvalidConfigKey);
    Ok(())
}

fn validate_recipients(recipients: &[Recipient], dust_index: u8) -> Result<()> {
    require!(!recipients.is_empty(), RouterError::NoRecipients);
    require!(recipients.len() <= MAX_RECIPIENTS, RouterError::TooManyRecipients);
    let specs: Vec<ShareSpec> = recipients.iter().map(ShareSpec::from).collect();
    fees::validate_distribution(&specs, usize::from(dust_index)).map_err(core_err)
}

fn set_global_pause(ctx: Context<SetGlobalPause>, paused: bool) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(config.paused != paused, RouterError::NoStateChange);
    config.paused = paused;
    emit!(PauseChanged { distribution: None, paused, by: ctx.accounts.emergency_authority.key() });
    Ok(())
}

fn set_distribution_pause(ctx: Context<SetDistributionPause>, paused: bool) -> Result<()> {
    let distribution_key = ctx.accounts.distribution.key();
    let d = &mut ctx.accounts.distribution;
    require!(d.paused != paused, RouterError::NoStateChange);
    d.paused = paused;
    emit!(PauseChanged {
        distribution: Some(distribution_key),
        paused,
        by: ctx.accounts.emergency_authority.key(),
    });
    Ok(())
}

/// Shared payout path of `claim` and `claim_human`. All account relationships (PDAs, mint,
/// vault, destination owner, token program) are enforced by the account contexts; this function
/// enforces the accounting.
#[allow(clippy::too_many_arguments)]
fn pay_out<'info>(
    distribution: &mut Account<'info, Distribution>,
    record: &mut Account<'info, ClaimRecord>,
    fee_mint: &Account<'info, Mint>,
    vault: &Account<'info, TokenAccount>,
    destination: &Account<'info, TokenAccount>,
    token_program: &Program<'info, Token>,
    claimant: Pubkey,
    requested: Option<u64>,
) -> Result<()> {
    // Checks.
    let (ledger, amount) = ClaimLedger { accrued: record.accrued, claimed: record.claimed }
        .claim(requested)
        .map_err(core_err)?;
    claims::check_solvency(vault.amount, distribution.total_recorded, distribution.total_claimed)
        .map_err(core_err)?;
    require!(amount <= vault.amount, RouterError::AccountingInvariantViolated);

    // Effects (before the CPI).
    record.claimed = ledger.claimed;
    distribution.total_claimed =
        distribution.total_claimed.checked_add(amount).ok_or(RouterError::MathOverflow)?;
    require!(distribution.total_claimed <= distribution.total_recorded, RouterError::AccountingInvariantViolated);

    // Interaction: the distribution PDA signs as the vault authority.
    let market = distribution.market;
    let mint_key = distribution.fee_mint;
    let bump = [distribution.bump];
    let seeds: &[&[u8]] = &[DISTRIBUTION_SEED, market.as_ref(), mint_key.as_ref(), &bump];
    let signer_seeds = &[seeds];
    token::transfer_checked(
        CpiContext::new_with_signer(
            token_program.key(),
            TransferChecked {
                from: vault.to_account_info(),
                mint: fee_mint.to_account_info(),
                to: destination.to_account_info(),
                authority: distribution.to_account_info(),
            },
            signer_seeds,
        ),
        amount,
        fee_mint.decimals,
    )?;

    emit!(RewardClaimed {
        distribution: distribution.key(),
        market,
        recipient: record.recipient,
        claimant,
        destination: destination.key(),
        fee_mint: mint_key,
        amount,
        claimed_total: ledger.claimed,
        accrued_total: ledger.accrued,
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Account contexts
// ---------------------------------------------------------------------------------------------

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    /// The program's upgrade authority. Signer; pays rent for `config`.
    #[account(mut)]
    pub upgrade_authority: Signer<'info>,
    /// Singleton config PDA `["config"]`. Created here; never closed.
    #[account(
        init,
        payer = upgrade_authority,
        space = 8 + RouterConfig::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump,
    )]
    pub config: Account<'info, RouterConfig>,
    /// This program. Read-only; used to locate `program_data`.
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key()) @ RouterError::InvalidProgramData,
    )]
    pub program: Program<'info, crate::program::RewardRouter>,
    /// This program's `ProgramData` account (owner: BPF upgradeable loader). Read-only.
    #[account(
        constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key()) @ RouterError::NotUpgradeAuthority,
    )]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    /// Current admin. Signer.
    pub admin: Signer<'info>,
    /// Config PDA `["config"]`. Mutable.
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ RouterError::Unauthorized)]
    pub config: Account<'info, RouterConfig>,
}

#[derive(Accounts)]
pub struct SetGlobalPause<'info> {
    /// Emergency authority. Signer.
    pub emergency_authority: Signer<'info>,
    /// Config PDA `["config"]`. Mutable.
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = emergency_authority @ RouterError::Unauthorized)]
    pub config: Account<'info, RouterConfig>,
}

#[derive(Accounts)]
pub struct SetDistributionPause<'info> {
    /// Emergency authority. Signer.
    pub emergency_authority: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = emergency_authority @ RouterError::Unauthorized)]
    pub config: Account<'info, RouterConfig>,
    /// Distribution PDA `["distribution", market, fee_mint]`. Mutable.
    #[account(
        mut,
        seeds = [DISTRIBUTION_SEED, distribution.market.as_ref(), distribution.fee_mint.as_ref()],
        bump = distribution.bump,
    )]
    pub distribution: Box<Account<'info, Distribution>>,
}

#[derive(Accounts)]
pub struct InitializeDistribution<'info> {
    /// Config admin. Signer; pays rent for the distribution and its vault.
    #[account(mut)]
    pub admin: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ RouterError::Unauthorized)]
    pub config: Account<'info, RouterConfig>,
    /// CHECK: Market identifier (e.g. the Meteora DBC pool address). Only the address is used,
    /// as a PDA seed and stored reference; the account is never read. The admin is responsible
    /// for passing the right market (UNVALIDATED against the DBC pool layout).
    pub market: UncheckedAccount<'info>,
    /// The fee mint (owner: SPL Token program, checked by the `Mint` type). Read-only.
    pub fee_mint: Account<'info, Mint>,
    /// Distribution PDA `["distribution", market, fee_mint]`. Created here; never closed.
    #[account(
        init,
        payer = admin,
        space = 8 + Distribution::INIT_SPACE,
        seeds = [DISTRIBUTION_SEED, market.key().as_ref(), fee_mint.key().as_ref()],
        bump,
    )]
    pub distribution: Box<Account<'info, Distribution>>,
    /// Vault token account PDA `["vault", distribution]` (owner: SPL Token program; token
    /// authority: the distribution PDA; mint: `fee_mint`). Created here; never closed.
    #[account(
        init,
        payer = admin,
        seeds = [VAULT_SEED, distribution.key().as_ref()],
        bump,
        token::mint = fee_mint,
        token::authority = distribution,
        token::token_program = token_program,
    )]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetDistributionAuthorities<'info> {
    /// Config admin. Signer.
    pub admin: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ RouterError::Unauthorized)]
    pub config: Account<'info, RouterConfig>,
    /// Distribution PDA `["distribution", market, fee_mint]`. Mutable.
    #[account(
        mut,
        seeds = [DISTRIBUTION_SEED, distribution.market.as_ref(), distribution.fee_mint.as_ref()],
        bump = distribution.bump,
    )]
    pub distribution: Box<Account<'info, Distribution>>,
}

#[derive(Accounts)]
#[instruction(recipient: Pubkey)]
pub struct OpenClaim<'info> {
    /// Anyone. Signer; pays rent for the claim record.
    #[account(mut)]
    pub payer: Signer<'info>,
    /// Distribution PDA `["distribution", market, fee_mint]`. Read-only.
    #[account(
        seeds = [DISTRIBUTION_SEED, distribution.market.as_ref(), distribution.fee_mint.as_ref()],
        bump = distribution.bump,
    )]
    pub distribution: Box<Account<'info, Distribution>>,
    /// Claim record PDA `["claim", distribution, recipient]`. Created here; never closed.
    #[account(
        init,
        payer = payer,
        space = 8 + ClaimRecord::INIT_SPACE,
        seeds = [CLAIM_SEED, distribution.key().as_ref(), recipient.as_ref()],
        bump,
    )]
    pub claim_record: Account<'info, ClaimRecord>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RecordFee<'info> {
    /// The distribution's fee authority. Signer; token authority of `source`.
    pub fee_authority: Signer<'info>,
    /// Config PDA `["config"]`. Read-only (pause flag).
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, RouterConfig>,
    /// Distribution PDA `["distribution", market, fee_mint]`. Mutable.
    #[account(
        mut,
        seeds = [DISTRIBUTION_SEED, distribution.market.as_ref(), distribution.fee_mint.as_ref()],
        bump = distribution.bump,
        has_one = fee_authority @ RouterError::Unauthorized,
        has_one = fee_mint @ RouterError::InvalidMint,
        has_one = vault @ RouterError::InvalidVault,
    )]
    pub distribution: Box<Account<'info, Distribution>>,
    /// The fee mint (owner: SPL Token program). Read-only.
    pub fee_mint: Account<'info, Mint>,
    /// Token account the fee is paid from (mint = `fee_mint`, authority = `fee_authority`). Mutable.
    #[account(
        mut,
        token::mint = fee_mint,
        token::authority = fee_authority,
        token::token_program = token_program,
    )]
    pub source: Account<'info, TokenAccount>,
    /// Vault PDA `["vault", distribution]` (mint = `fee_mint`, authority = distribution). Mutable.
    #[account(
        mut,
        seeds = [VAULT_SEED, distribution.key().as_ref()],
        bump = distribution.vault_bump,
        token::mint = fee_mint,
        token::authority = distribution,
        token::token_program = token_program,
    )]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    // remaining_accounts: one writable `ClaimRecord` per recipient, in recipient order.
}

#[derive(Accounts)]
pub struct UpdateDistribution<'info> {
    /// The distribution's update authority. Signer.
    pub update_authority: Signer<'info>,
    /// Config PDA `["config"]`. Read-only (pause flag).
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, RouterConfig>,
    /// Distribution PDA `["distribution", market, fee_mint]`. Mutable.
    #[account(
        mut,
        seeds = [DISTRIBUTION_SEED, distribution.market.as_ref(), distribution.fee_mint.as_ref()],
        bump = distribution.bump,
        has_one = update_authority @ RouterError::Unauthorized,
    )]
    pub distribution: Box<Account<'info, Distribution>>,
}

#[derive(Accounts)]
pub struct ClaimRewards<'info> {
    /// The recipient wallet. Signer.
    pub recipient: Signer<'info>,
    /// Distribution PDA `["distribution", market, fee_mint]`. Mutable; signs the payout as the
    /// vault authority.
    #[account(
        mut,
        seeds = [DISTRIBUTION_SEED, distribution.market.as_ref(), distribution.fee_mint.as_ref()],
        bump = distribution.bump,
        has_one = fee_mint @ RouterError::InvalidMint,
        has_one = vault @ RouterError::InvalidVault,
    )]
    pub distribution: Box<Account<'info, Distribution>>,
    /// Claim record PDA `["claim", distribution, recipient]`. Mutable.
    #[account(
        mut,
        seeds = [CLAIM_SEED, distribution.key().as_ref(), recipient.key().as_ref()],
        bump = claim_record.bump,
        has_one = distribution @ RouterError::InvalidClaimRecord,
        has_one = recipient @ RouterError::InvalidClaimRecord,
    )]
    pub claim_record: Account<'info, ClaimRecord>,
    /// The fee mint (owner: SPL Token program). Read-only.
    pub fee_mint: Account<'info, Mint>,
    /// Vault PDA `["vault", distribution]`. Mutable.
    #[account(
        mut,
        seeds = [VAULT_SEED, distribution.key().as_ref()],
        bump = distribution.vault_bump,
        token::mint = fee_mint,
        token::authority = distribution,
        token::token_program = token_program,
    )]
    pub vault: Account<'info, TokenAccount>,
    /// Destination token account: mint = `fee_mint`, token authority = `recipient`. Mutable.
    #[account(
        mut,
        token::mint = fee_mint,
        token::authority = recipient,
        token::token_program = token_program,
    )]
    pub destination: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ClaimHumanRewards<'info> {
    /// The human profile's current authority. Signer; checked in the handler against the
    /// profile (must be identity-verified and unarchived).
    pub authority: Signer<'info>,
    /// `human_registry::HumanProfile` (owner program checked by the account type, PDA re-derived
    /// under `human_registry::ID`). Read-only.
    #[account(
        seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()],
        bump = human_profile.bump,
        seeds::program = human_registry::ID,
    )]
    pub human_profile: Account<'info, HumanProfile>,
    /// Distribution PDA `["distribution", market, fee_mint]`. Mutable; signs the payout.
    #[account(
        mut,
        seeds = [DISTRIBUTION_SEED, distribution.market.as_ref(), distribution.fee_mint.as_ref()],
        bump = distribution.bump,
        has_one = fee_mint @ RouterError::InvalidMint,
        has_one = vault @ RouterError::InvalidVault,
    )]
    pub distribution: Box<Account<'info, Distribution>>,
    /// Claim record PDA `["claim", distribution, human_profile]`. Mutable.
    #[account(
        mut,
        seeds = [CLAIM_SEED, distribution.key().as_ref(), human_profile.key().as_ref()],
        bump = claim_record.bump,
        has_one = distribution @ RouterError::InvalidClaimRecord,
        constraint = claim_record.recipient == human_profile.key() @ RouterError::InvalidClaimRecord,
    )]
    pub claim_record: Account<'info, ClaimRecord>,
    /// The fee mint (owner: SPL Token program). Read-only.
    pub fee_mint: Account<'info, Mint>,
    /// Vault PDA `["vault", distribution]`. Mutable.
    #[account(
        mut,
        seeds = [VAULT_SEED, distribution.key().as_ref()],
        bump = distribution.vault_bump,
        token::mint = fee_mint,
        token::authority = distribution,
        token::token_program = token_program,
    )]
    pub vault: Account<'info, TokenAccount>,
    /// Destination token account: mint = `fee_mint`, token authority = `authority`. Mutable.
    #[account(
        mut,
        token::mint = fee_mint,
        token::authority = authority,
        token::token_program = token_program,
    )]
    pub destination: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}
