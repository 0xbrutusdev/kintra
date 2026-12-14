//! # KINTRA Human Registry (Program A, spec 04 §2.A)
//!
//! **UNAUDITED. UNDEPLOYED. The program ID below is a placeholder.** See `programs/README.md`.
//!
//! Stores, per human: a profile hash, the current authority wallet, the identity claim state, an
//! authorization-policy reference, a revocation nonce (`version`) and an optional market (mint)
//! association; plus scoped, expiring, revocable `Authorization` grants.
//!
//! Invariants:
//! * Only the profile's **current** authority may grant authorizations or hand over authority.
//!   The verification authority can set the claim state / authority (that is the identity
//!   decision) and can revoke for abuse, but can never *grant* an authorization.
//! * Every authority or claim-state change bumps `version`; an authorization is only usable
//!   while `issued_version == profile.version`.
//! * Identity verification is never endorsement: this program records *who controls a profile*.
//!   Whether a token is authorized is a separate `Authorization` + `ecosystem_registry` record.
//!
//! CPI / re-entrancy: the only CPI this program makes is to the System Program for account
//! creation (via Anchor `init`). It holds no funds.

use anchor_lang::prelude::*;
use kintra_core::authorization as core;

pub mod errors;
pub mod events;
pub mod state;

use errors::{core_err, RegistryError};
use events::*;
use state::*;

// PLACEHOLDER — not deployed. Replace with the real program ID before any deployment.
declare_id!("CYNZWLjYuG9wELXApn9RJTVCohPnrmiaf1RjrstxPrVj");

#[program]
pub mod human_registry {
    use super::*;

    /// One-time setup. Signer must be the program's upgrade authority.
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        admin: Pubkey,
        verification_authority: Pubkey,
        pause_authority: Pubkey,
    ) -> Result<()> {
        require_config_keys(&admin, &verification_authority, &pause_authority)?;
        let config = &mut ctx.accounts.config;
        config.admin = admin;
        config.verification_authority = verification_authority;
        config.pause_authority = pause_authority;
        config.paused = false;
        config.bump = ctx.bumps.config;
        emit!(ConfigInitialized { admin, verification_authority, pause_authority });
        Ok(())
    }

    /// Rotates the admin / verification / pause authorities. Admin only.
    pub fn update_config(
        ctx: Context<UpdateConfig>,
        admin: Pubkey,
        verification_authority: Pubkey,
        pause_authority: Pubkey,
    ) -> Result<()> {
        require_config_keys(&admin, &verification_authority, &pause_authority)?;
        let config = &mut ctx.accounts.config;
        config.admin = admin;
        config.verification_authority = verification_authority;
        config.pause_authority = pause_authority;
        emit!(ConfigUpdated { admin, verification_authority, pause_authority });
        Ok(())
    }

    /// Emergency pause / resume. Pause authority only.
    ///
    /// While paused: `initialize_human`, `set_authority`, `set_market_association` and
    /// `authorize_association` are blocked. `update_claim_state`, `revoke_association` and
    /// `archive_human` stay open — reducing privileges must always be possible.
    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(config.paused != paused, RegistryError::NoStateChange);
        config.paused = paused;
        emit!(PauseChanged { paused, by: ctx.accounts.pause_authority.key() });
        Ok(())
    }

    /// Creates an `Unclaimed` profile. Verification authority only.
    pub fn initialize_human(
        ctx: Context<InitializeHuman>,
        human_key_hash: [u8; 32],
        metadata_hash: [u8; 32],
        policy_ref: [u8; 32],
    ) -> Result<()> {
        let slot = Clock::get()?.slot;
        let human = &mut ctx.accounts.human_profile;
        human.human_key_hash = human_key_hash;
        human.metadata_hash = metadata_hash;
        human.policy_ref = policy_ref;
        human.authority = None;
        human.claim_state = ClaimState::Unclaimed;
        human.version = 0;
        human.mint = None;
        human.archived = false;
        human.authorization_count = 0;
        human.created_slot = slot;
        human.updated_slot = slot;
        human.bump = ctx.bumps.human_profile;
        emit!(HumanInitialized { human: human.key(), human_key_hash, metadata_hash, policy_ref });
        Ok(())
    }

    /// Hands the profile over to a new authority. Both the current and the new authority must
    /// sign (prevents handing over to a mistyped key). Bumps `version`, which invalidates every
    /// authorization issued by the previous authority.
    pub fn set_authority(ctx: Context<SetAuthority>) -> Result<()> {
        let human_key = ctx.accounts.human_profile.key();
        let signer = ctx.accounts.authority.key();
        let new_authority = ctx.accounts.new_authority.key();
        let human = &mut ctx.accounts.human_profile;

        core::check_set_authority(&human.view(&human_key), &signer.to_bytes(), &new_authority.to_bytes())
            .map_err(core_err)?;

        let previous_authority = human.authority;
        human.authority = Some(new_authority);
        human.version = core::next_version(human.version).map_err(core_err)?;
        human.updated_slot = Clock::get()?.slot;
        emit!(AuthorityChanged {
            human: human_key,
            previous_authority,
            new_authority: human.authority,
            version: human.version,
        });
        Ok(())
    }

    /// Records an identity decision. Verification authority only. Always bumps `version`, so
    /// authorizations issued before the change become unusable.
    pub fn update_claim_state(
        ctx: Context<UpdateClaimState>,
        claim_state: ClaimState,
        authority: Option<Pubkey>,
        policy_ref: [u8; 32],
    ) -> Result<()> {
        let human_key = ctx.accounts.human_profile.key();
        let human = &mut ctx.accounts.human_profile;
        let authority_bytes = authority.map(|a| a.to_bytes());
        core::check_claim_state_update(human.archived, claim_state.into(), authority_bytes.as_ref())
            .map_err(core_err)?;

        let previous_state = human.claim_state;
        let previous_authority = human.authority;
        human.claim_state = claim_state;
        human.authority = authority;
        human.policy_ref = policy_ref;
        human.version = core::next_version(human.version).map_err(core_err)?;
        human.updated_slot = Clock::get()?.slot;
        emit!(ClaimStateChanged {
            human: human_key,
            previous_state,
            claim_state,
            previous_authority,
            authority,
            policy_ref,
            version: human.version,
        });
        Ok(())
    }

    /// Records the human's own token mint. Verification authority only; can be set once.
    /// The mint is a reference only — this program never reads or moves tokens.
    pub fn set_market_association(ctx: Context<SetMarketAssociation>, mint: Pubkey) -> Result<()> {
        let human_key = ctx.accounts.human_profile.key();
        let human = &mut ctx.accounts.human_profile;
        require!(!human.archived, RegistryError::HumanArchived);
        require!(human.mint.is_none(), RegistryError::MarketAlreadyAssociated);
        require_keys_neq!(mint, Pubkey::default(), RegistryError::InvalidConfigKey);
        human.mint = Some(mint);
        human.updated_slot = Clock::get()?.slot;
        emit!(MarketAssociated { human: human_key, mint });
        Ok(())
    }

    /// Grants a scoped authorization. Current authority of a verified, unarchived profile only.
    pub fn authorize_association(
        ctx: Context<AuthorizeAssociation>,
        authorization_id: [u8; 32],
        grantee: Pubkey,
        scope: AuthorizationScope,
        mint: Option<Pubkey>,
        expires_at: Option<i64>,
        evidence_hash: [u8; 32],
    ) -> Result<()> {
        let clock = Clock::get()?;
        let human_key = ctx.accounts.human_profile.key();
        let signer = ctx.accounts.authority.key();
        let human = &mut ctx.accounts.human_profile;

        core::check_can_authorize(
            &human.view(&human_key),
            &signer.to_bytes(),
            &grantee.to_bytes(),
            expires_at,
            clock.unix_timestamp,
        )
        .map_err(core_err)?;
        if let Some(m) = mint {
            require_keys_neq!(m, Pubkey::default(), RegistryError::InvalidConfigKey);
        }

        human.authorization_count =
            human.authorization_count.checked_add(1).ok_or(RegistryError::MathOverflow)?;
        human.updated_slot = clock.slot;

        let auth = &mut ctx.accounts.authorization;
        auth.human = human_key;
        auth.authorization_id = authorization_id;
        auth.grantor = signer;
        auth.grantee = grantee;
        auth.scope = scope;
        auth.mint = mint;
        auth.expires_at = expires_at;
        auth.revoked = false;
        auth.revoked_at = 0;
        auth.revoked_by = None;
        auth.revoked_by_role = None;
        auth.issued_version = human.version;
        auth.evidence_hash = evidence_hash;
        auth.created_slot = clock.slot;
        auth.created_at = clock.unix_timestamp;
        auth.bump = ctx.bumps.authorization;

        emit!(AuthorizationGranted {
            human: human_key,
            authorization: auth.key(),
            authorization_id,
            grantor: signer,
            grantee,
            scope,
            mint,
            expires_at,
            issued_version: auth.issued_version,
            evidence_hash,
        });
        Ok(())
    }

    /// Revokes an authorization. Allowed signers: the human's current authority, the grantee
    /// (renounce), or the verification authority (abuse response). One-way; works while paused.
    pub fn revoke_association(ctx: Context<RevokeAssociation>) -> Result<()> {
        let human_key = ctx.accounts.human_profile.key();
        let signer = ctx.accounts.signer.key();
        let revoker = core::check_can_revoke(
            &ctx.accounts.human_profile.view(&human_key),
            &ctx.accounts.authorization.view(),
            &signer.to_bytes(),
            &ctx.accounts.config.verification_authority.to_bytes(),
        )
        .map_err(core_err)?;
        let role = match revoker {
            core::Revoker::Authority => RevokedBy::Authority,
            core::Revoker::Grantee => RevokedBy::Grantee,
            core::Revoker::VerificationAuthority => RevokedBy::VerificationAuthority,
        };

        let now = Clock::get()?.unix_timestamp;
        let auth = &mut ctx.accounts.authorization;
        auth.revoked = true;
        auth.revoked_at = now;
        auth.revoked_by = Some(signer);
        auth.revoked_by_role = Some(role);
        emit!(AuthorizationRevoked {
            human: human_key,
            authorization: auth.key(),
            authorization_id: auth.authorization_id,
            revoked_by: signer,
            revoked_by_role: role,
            revoked_at: now,
        });
        Ok(())
    }

    /// Permanently archives a profile (spec: `close_or_archive`). Allowed signers: the human's
    /// current authority (opt-out) or the verification authority. The account is NOT closed.
    /// Bumps `version`, so every outstanding authorization dies.
    pub fn archive_human(ctx: Context<ArchiveHuman>) -> Result<()> {
        let human_key = ctx.accounts.human_profile.key();
        let signer = ctx.accounts.signer.key();
        let human = &mut ctx.accounts.human_profile;
        core::check_can_archive(
            &human.view(&human_key),
            &signer.to_bytes(),
            &ctx.accounts.config.verification_authority.to_bytes(),
        )
        .map_err(core_err)?;
        human.archived = true;
        human.version = core::next_version(human.version).map_err(core_err)?;
        human.updated_slot = Clock::get()?.slot;
        emit!(HumanArchived { human: human_key, by: signer, version: human.version });
        Ok(())
    }
}

fn require_config_keys(admin: &Pubkey, verification_authority: &Pubkey, pause_authority: &Pubkey) -> Result<()> {
    let zero = Pubkey::default();
    require!(
        *admin != zero && *verification_authority != zero && *pause_authority != zero,
        RegistryError::InvalidConfigKey
    );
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
        space = 8 + RegistryConfig::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump,
    )]
    pub config: Account<'info, RegistryConfig>,
    /// This program (owner: BPF upgradeable loader). Read-only; used to locate `program_data`.
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key()) @ RegistryError::InvalidProgramData,
    )]
    pub program: Program<'info, crate::program::HumanRegistry>,
    /// This program's `ProgramData` account (owner: BPF upgradeable loader). Read-only.
    #[account(
        constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key()) @ RegistryError::NotUpgradeAuthority,
    )]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    /// Current admin. Signer.
    pub admin: Signer<'info>,
    /// Config PDA `["config"]`. Mutable.
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ RegistryError::Unauthorized)]
    pub config: Account<'info, RegistryConfig>,
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    /// Pause authority. Signer.
    pub pause_authority: Signer<'info>,
    /// Config PDA `["config"]`. Mutable.
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = pause_authority @ RegistryError::Unauthorized)]
    pub config: Account<'info, RegistryConfig>,
}

#[derive(Accounts)]
#[instruction(human_key_hash: [u8; 32])]
pub struct InitializeHuman<'info> {
    /// Verification authority. Signer; pays rent for the profile.
    #[account(mut)]
    pub verification_authority: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = verification_authority @ RegistryError::Unauthorized,
        constraint = !config.paused @ RegistryError::Paused,
    )]
    pub config: Account<'info, RegistryConfig>,
    /// Profile PDA `["human", human_key_hash]`. Created here; never closed.
    #[account(
        init,
        payer = verification_authority,
        space = 8 + HumanProfile::INIT_SPACE,
        seeds = [HUMAN_SEED, human_key_hash.as_ref()],
        bump,
    )]
    pub human_profile: Account<'info, HumanProfile>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetAuthority<'info> {
    /// Current authority of the profile. Signer (checked against `human_profile.authority`
    /// in the handler through `kintra_core::authorization::check_set_authority`).
    pub authority: Signer<'info>,
    /// The new authority. Must also sign.
    pub new_authority: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = !config.paused @ RegistryError::Paused)]
    pub config: Account<'info, RegistryConfig>,
    /// Profile PDA `["human", human_key_hash]`. Mutable.
    #[account(mut, seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()], bump = human_profile.bump)]
    pub human_profile: Account<'info, HumanProfile>,
}

#[derive(Accounts)]
pub struct UpdateClaimState<'info> {
    /// Verification authority. Signer.
    pub verification_authority: Signer<'info>,
    /// Config PDA `["config"]`. Read-only. Not gated by pause (abuse response must stay possible).
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = verification_authority @ RegistryError::Unauthorized)]
    pub config: Account<'info, RegistryConfig>,
    /// Profile PDA `["human", human_key_hash]`. Mutable.
    #[account(mut, seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()], bump = human_profile.bump)]
    pub human_profile: Account<'info, HumanProfile>,
}

#[derive(Accounts)]
pub struct SetMarketAssociation<'info> {
    /// Verification authority. Signer.
    pub verification_authority: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = verification_authority @ RegistryError::Unauthorized,
        constraint = !config.paused @ RegistryError::Paused,
    )]
    pub config: Account<'info, RegistryConfig>,
    /// Profile PDA `["human", human_key_hash]`. Mutable.
    #[account(mut, seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()], bump = human_profile.bump)]
    pub human_profile: Account<'info, HumanProfile>,
}

#[derive(Accounts)]
#[instruction(authorization_id: [u8; 32])]
pub struct AuthorizeAssociation<'info> {
    /// Current authority of the profile. Signer; pays rent for the authorization. Checked
    /// against `human_profile.authority` in the handler (`check_can_authorize`).
    #[account(mut)]
    pub authority: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(seeds = [CONFIG_SEED], bump = config.bump, constraint = !config.paused @ RegistryError::Paused)]
    pub config: Account<'info, RegistryConfig>,
    /// Profile PDA `["human", human_key_hash]`. Mutable (audit counter).
    #[account(mut, seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()], bump = human_profile.bump)]
    pub human_profile: Account<'info, HumanProfile>,
    /// Authorization PDA `["authorization", human_profile, authorization_id]`. Created here;
    /// never closed, so an id cannot be reused.
    #[account(
        init,
        payer = authority,
        space = 8 + Authorization::INIT_SPACE,
        seeds = [AUTHORIZATION_SEED, human_profile.key().as_ref(), authorization_id.as_ref()],
        bump,
    )]
    pub authorization: Account<'info, Authorization>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RevokeAssociation<'info> {
    /// Human authority, grantee, or verification authority. Signer; role resolved in the handler.
    pub signer: Signer<'info>,
    /// Config PDA `["config"]`. Read-only. Not gated by pause.
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, RegistryConfig>,
    /// Profile PDA `["human", human_key_hash]`. Read-only.
    #[account(seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()], bump = human_profile.bump)]
    pub human_profile: Account<'info, HumanProfile>,
    /// Authorization PDA `["authorization", human_profile, authorization_id]`. Mutable.
    #[account(
        mut,
        seeds = [AUTHORIZATION_SEED, human_profile.key().as_ref(), authorization.authorization_id.as_ref()],
        bump = authorization.bump,
        constraint = authorization.human == human_profile.key() @ RegistryError::AuthorizationHumanMismatch,
    )]
    pub authorization: Account<'info, Authorization>,
}

#[derive(Accounts)]
pub struct ArchiveHuman<'info> {
    /// Human authority or verification authority. Signer; role resolved in the handler.
    pub signer: Signer<'info>,
    /// Config PDA `["config"]`. Read-only. Not gated by pause.
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, RegistryConfig>,
    /// Profile PDA `["human", human_key_hash]`. Mutable. Archived, not closed.
    #[account(mut, seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()], bump = human_profile.bump)]
    pub human_profile: Account<'info, HumanProfile>,
}
