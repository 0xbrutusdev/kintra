//! # KINTRA Ecosystem Registry (Program B, spec 04 §2.B)
//!
//! **UNAUDITED. UNDEPLOYED. The program ID below is a placeholder.** See `programs/README.md`.
//!
//! Minimal on-chain records of (a) which human a token mint is associated with and in what
//! capacity, and (b) collaborations between two humans.
//!
//! Invariants:
//! * A relationship is labelled `Authorized` / `OfficialPartnership` only while entering that
//!   status with a **live, scoped `human_registry::Authorization`** for the coin creator and
//!   this mint (owner program, PDA derivation, grantee, scope, mint scope, expiry, revocation
//!   and registry version are all checked).
//! * After registration only the human's own authority can move a relationship *to* an official
//!   status. The moderator and the registrar can never grant one.
//! * Unofficial `CommunityAssociated` registration stays possible for anyone (spec 04 §2.B);
//!   front ends must disclose it as unofficial.
//! * Identity verification alone never produces an official status.
//!
//! Cross-program reads: `HumanProfile` and `Authorization` are read as typed
//! `Account<'info, _>` values, so Anchor enforces `owner == human_registry::ID` and the account
//! discriminator, and every such account is additionally re-derived as a PDA of
//! `human_registry` (`seeds::program`). This program makes **no CPI** other than System Program
//! account creation, and never accepts a program ID from instruction data or accounts.
//!
//! The on-chain status is a record of the last transition, not a live oracle: an authorization
//! can expire or be revoked afterwards. `sync_relationship` lets anyone push such a relationship
//! to `Revoked`; until that runs, consumers must re-check authorization liveness themselves.

use anchor_lang::prelude::*;
use human_registry::state::{Authorization, HumanProfile, AUTHORIZATION_SEED, HUMAN_SEED};
use kintra_core::authorization::{check_authorization_live, AuthorizationRequest, Scope};
use kintra_core::collaboration::{self as core_collab, CollabActor};
use kintra_core::relationship::{self as core_rel, Actor};
use kintra_core::CoreError;

pub mod errors;
pub mod events;
pub mod state;

use errors::{core_err, EcosystemError};
use events::*;
use state::*;

// PLACEHOLDER — not deployed. Replace with the real program ID before any deployment.
declare_id!("A9pFU1rtaJvpxv53TwLGZeCuDCSpKYKnNbuFvKiUewnK");

#[program]
pub mod ecosystem_registry {
    use super::*;

    /// One-time setup. Signer must be the program's upgrade authority.
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        admin: Pubkey,
        moderation_authority: Pubkey,
        registrar: Pubkey,
        pause_authority: Pubkey,
    ) -> Result<()> {
        require_config_keys(&[admin, moderation_authority, registrar, pause_authority])?;
        let config = &mut ctx.accounts.config;
        config.admin = admin;
        config.moderation_authority = moderation_authority;
        config.registrar = registrar;
        config.pause_authority = pause_authority;
        config.paused = false;
        config.bump = ctx.bumps.config;
        emit!(ConfigInitialized { admin, moderation_authority, registrar, pause_authority });
        Ok(())
    }

    /// Rotates the authorities. Admin only.
    pub fn update_config(
        ctx: Context<UpdateConfig>,
        admin: Pubkey,
        moderation_authority: Pubkey,
        registrar: Pubkey,
        pause_authority: Pubkey,
    ) -> Result<()> {
        require_config_keys(&[admin, moderation_authority, registrar, pause_authority])?;
        let config = &mut ctx.accounts.config;
        config.admin = admin;
        config.moderation_authority = moderation_authority;
        config.registrar = registrar;
        config.pause_authority = pause_authority;
        emit!(ConfigUpdated { admin, moderation_authority, registrar, pause_authority });
        Ok(())
    }

    /// Emergency pause / resume. Pause authority only. Downgrades and revocations stay open
    /// while paused.
    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(config.paused != paused, EcosystemError::NoStateChange);
        config.paused = paused;
        emit!(PauseChanged { paused, by: ctx.accounts.pause_authority.key() });
        Ok(())
    }

    /// Registers the relationship of `mint` to a human profile.
    ///
    /// * `status == CommunityAssociated`: anyone who can prove creatorship (see `attestor`).
    /// * `status == Authorized`: additionally requires a live `TokenAssociation` authorization
    ///   granted to `creator` (optionally narrowed to this mint).
    /// * `OfficialPartnership` / `Revoked` cannot be self-declared.
    ///
    /// Creatorship proof: `attestor` must sign and be either the **mint keypair itself**
    /// (intended to be used in the same transaction that creates the mint / DBC pool, where the
    /// mint keypair signs anyway) or the configured `registrar`. This stops a third party from
    /// squatting the per-mint PDA. UNVALIDATED against the real Meteora DBC launch flow.
    pub fn register_coin_association(
        ctx: Context<RegisterCoinAssociation>,
        status: RelationshipStatus,
    ) -> Result<()> {
        let clock = Clock::get()?;
        let config = &ctx.accounts.config;
        require!(!config.paused, EcosystemError::Paused);

        let mint = ctx.accounts.mint.key();
        let creator = ctx.accounts.creator.key();
        let attestor = ctx.accounts.attestor.key();
        require!(attestor == mint || attestor == config.registrar, EcosystemError::InvalidAttestor);

        let human_key = ctx.accounts.human_profile.key();
        // An archived human opted out: no new associations of any kind.
        require!(!ctx.accounts.human_profile.archived, EcosystemError::HumanArchived);

        let wants_official = core_rel::RelationshipStatus::from(status).is_official();
        let live = if wants_official {
            token_association_live(
                &human_key,
                &ctx.accounts.human_profile,
                ctx.accounts.authorization.as_deref(),
                &creator,
                &mint,
                clock.unix_timestamp,
            )
            .map_err(core_err)?;
            true
        } else {
            false
        };
        core_rel::check_initial_status(status.into(), live).map_err(core_err)?;

        let authorization = if wants_official { ctx.accounts.authorization.as_ref().map(|a| a.key()) } else { None };
        let relationship_key = ctx.accounts.relationship.key();
        let rel = &mut ctx.accounts.relationship;
        rel.human = human_key;
        rel.mint = mint;
        rel.creator = creator;
        rel.status = status;
        rel.authorization = authorization;
        rel.set_by = creator;
        rel.set_by_role = ActorRole::Creator;
        rel.version = 1;
        rel.created_slot = clock.slot;
        rel.updated_slot = clock.slot;
        rel.bump = ctx.bumps.relationship;

        emit!(RelationshipChanged {
            relationship: relationship_key,
            mint,
            human: human_key,
            creator,
            previous: None,
            status,
            authorization,
            set_by: creator,
            set_by_role: ActorRole::Creator,
            version: 1,
        });
        Ok(())
    }

    /// Changes a relationship's status.
    ///
    /// * To `Authorized` / `OfficialPartnership`: the human's current authority only, with a
    ///   live `TokenAssociation` authorization for the coin creator + mint. Blocked while paused.
    /// * To `CommunityAssociated` (downgrade) or `Revoked`: human authority or moderator.
    /// * From `Revoked` to `CommunityAssociated`: moderator only (appeal outcome).
    pub fn update_relationship_status(
        ctx: Context<UpdateRelationship>,
        new_status: RelationshipStatus,
    ) -> Result<()> {
        apply_relationship_change(ctx, new_status)
    }

    /// Revokes a relationship. Human authority or moderator. Works while paused.
    /// Historical transactions stay on-chain; this only changes the current label.
    pub fn revoke_relationship(ctx: Context<UpdateRelationship>) -> Result<()> {
        apply_relationship_change(ctx, RelationshipStatus::Revoked)
    }

    /// Permissionless staleness crank: if a relationship is official but its recorded
    /// authorization is no longer live (revoked, expired, issued under an old registry version,
    /// or the human is no longer verified / is archived), move it to `Revoked`.
    pub fn sync_relationship(ctx: Context<SyncRelationship>) -> Result<()> {
        let clock = Clock::get()?;
        let human_key = ctx.accounts.human_profile.key();
        let cranker = ctx.accounts.cranker.key();
        let rel = &mut ctx.accounts.relationship;

        let live = token_association_live(
            &human_key,
            &ctx.accounts.human_profile,
            Some(&ctx.accounts.authorization),
            &rel.creator,
            &rel.mint,
            clock.unix_timestamp,
        )
        .is_ok();
        core_rel::check_transition(rel.status.into(), core_rel::RelationshipStatus::Revoked, Actor::Anyone, live)
            .map_err(core_err)?;

        let previous = rel.status;
        rel.status = RelationshipStatus::Revoked;
        rel.authorization = None;
        rel.set_by = cranker;
        rel.set_by_role = ActorRole::Anyone;
        rel.version = rel.version.checked_add(1).ok_or(EcosystemError::MathOverflow)?;
        rel.updated_slot = clock.slot;
        emit!(RelationshipChanged {
            relationship: rel.key(),
            mint: rel.mint,
            human: rel.human,
            creator: rel.creator,
            previous: Some(previous),
            status: rel.status,
            authorization: None,
            set_by: cranker,
            set_by_role: ActorRole::Anyone,
            version: rel.version,
        });
        Ok(())
    }

    /// Human A proposes a collaboration with human B. Signer must be A's current authority or
    /// hold a live `Collaboration` authorization from A.
    pub fn register_collaboration(
        ctx: Context<RegisterCollaboration>,
        collab_id: [u8; 32],
        terms_hash: [u8; 32],
    ) -> Result<()> {
        let clock = Clock::get()?;
        require!(!ctx.accounts.config.paused, EcosystemError::Paused);
        let human_a = ctx.accounts.human_a.key();
        let human_b = ctx.accounts.human_b.key();
        let signer = ctx.accounts.proposer.key();
        core_collab::check_parties(&human_a.to_bytes(), &human_b.to_bytes()).map_err(core_err)?;
        require!(!ctx.accounts.human_b.archived, EcosystemError::HumanArchived);
        require!(
            acts_for(&human_a, &ctx.accounts.human_a, &signer, ctx.accounts.authorization.as_deref(), clock.unix_timestamp),
            EcosystemError::Unauthorized
        );

        let collaboration_key = ctx.accounts.collaboration.key();
        let c = &mut ctx.accounts.collaboration;
        c.collab_id = collab_id;
        c.human_a = human_a;
        c.human_b = human_b;
        c.terms_hash = terms_hash;
        c.status = CollaborationStatus::Proposed;
        c.proposed_by = signer;
        c.approved_by = None;
        c.revoked_by = None;
        c.version = 1;
        c.created_slot = clock.slot;
        c.updated_slot = clock.slot;
        c.bump = ctx.bumps.collaboration;
        emit!(CollaborationChanged {
            collaboration: collaboration_key,
            collab_id,
            human_a,
            human_b,
            terms_hash,
            previous: None,
            status: CollaborationStatus::Proposed,
            by: signer,
            version: 1,
        });
        Ok(())
    }

    /// Human B consents. Signer must be B's current authority or hold a live `Collaboration`
    /// authorization from B. Human A must still be verified and unarchived.
    pub fn approve_collaboration(ctx: Context<ActOnCollaboration>) -> Result<()> {
        let clock = Clock::get()?;
        require!(!ctx.accounts.config.paused, EcosystemError::Paused);
        let signer = ctx.accounts.signer.key();
        let human_a = ctx.accounts.human_a.key();
        let human_b = ctx.accounts.human_b.key();
        require!(ctx.accounts.human_a.view(&human_a).is_active(), EcosystemError::HumanNotVerified);
        require!(
            acts_for(&human_b, &ctx.accounts.human_b, &signer, ctx.accounts.authorization.as_deref(), clock.unix_timestamp),
            EcosystemError::Unauthorized
        );

        let c = &mut ctx.accounts.collaboration;
        core_collab::check_transition(c.status.into(), core_collab::CollaborationStatus::Active, CollabActor::PartyB)
            .map_err(core_err)?;
        let previous = c.status;
        c.status = CollaborationStatus::Active;
        c.approved_by = Some(signer);
        c.version = c.version.checked_add(1).ok_or(EcosystemError::MathOverflow)?;
        c.updated_slot = clock.slot;
        emit!(CollaborationChanged {
            collaboration: c.key(),
            collab_id: c.collab_id,
            human_a,
            human_b,
            terms_hash: c.terms_hash,
            previous: Some(previous),
            status: c.status,
            by: signer,
            version: c.version,
        });
        Ok(())
    }

    /// Revokes a proposed or active collaboration. Either party (authority or live
    /// `Collaboration` delegate) or the moderator. Terminal; works while paused.
    pub fn revoke_collaboration(ctx: Context<ActOnCollaboration>) -> Result<()> {
        let clock = Clock::get()?;
        let signer = ctx.accounts.signer.key();
        let human_a = ctx.accounts.human_a.key();
        let human_b = ctx.accounts.human_b.key();
        let auth = ctx.accounts.authorization.as_deref();
        let now = clock.unix_timestamp;

        let actor = if acts_for(&human_a, &ctx.accounts.human_a, &signer, auth, now) {
            CollabActor::PartyA
        } else if acts_for(&human_b, &ctx.accounts.human_b, &signer, auth, now) {
            CollabActor::PartyB
        } else if signer == ctx.accounts.config.moderation_authority {
            CollabActor::Moderator
        } else {
            return err!(EcosystemError::Unauthorized);
        };

        let c = &mut ctx.accounts.collaboration;
        core_collab::check_transition(c.status.into(), core_collab::CollaborationStatus::Revoked, actor)
            .map_err(core_err)?;
        let previous = c.status;
        c.status = CollaborationStatus::Revoked;
        c.revoked_by = Some(signer);
        c.version = c.version.checked_add(1).ok_or(EcosystemError::MathOverflow)?;
        c.updated_slot = clock.slot;
        emit!(CollaborationChanged {
            collaboration: c.key(),
            collab_id: c.collab_id,
            human_a,
            human_b,
            terms_hash: c.terms_hash,
            previous: Some(previous),
            status: c.status,
            by: signer,
            version: c.version,
        });
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

fn require_config_keys(keys: &[Pubkey]) -> Result<()> {
    let zero = Pubkey::default();
    require!(keys.iter().all(|k| *k != zero), EcosystemError::InvalidConfigKey);
    Ok(())
}

/// Is there a live `TokenAssociation` authorization from `human` to `creator` covering `mint`?
/// The accounts passed here have already been owner- and PDA-validated by the account context.
fn token_association_live(
    human_key: &Pubkey,
    human: &HumanProfile,
    authorization: Option<&Authorization>,
    creator: &Pubkey,
    mint: &Pubkey,
    now: i64,
) -> core::result::Result<(), CoreError> {
    let auth = authorization.ok_or(CoreError::AuthorizationRequired)?;
    check_authorization_live(
        &human.view(human_key),
        &auth.view(),
        &AuthorizationRequest {
            grantee: creator.to_bytes(),
            scope: Scope::TokenAssociation,
            mint: Some(mint.to_bytes()),
            now,
        },
    )
}

/// True when `signer` is the human's current authority (verified, unarchived profile) or holds
/// a live, un-narrowed `Collaboration` authorization from that human.
fn acts_for(
    human_key: &Pubkey,
    human: &HumanProfile,
    signer: &Pubkey,
    authorization: Option<&Authorization>,
    now: i64,
) -> bool {
    let view = human.view(human_key);
    if view.check_authority(&signer.to_bytes()).is_ok() {
        return true;
    }
    match authorization {
        Some(auth) => check_authorization_live(
            &view,
            &auth.view(),
            &AuthorizationRequest { grantee: signer.to_bytes(), scope: Scope::Collaboration, mint: None, now },
        )
        .is_ok(),
        None => false,
    }
}

fn apply_relationship_change(ctx: Context<UpdateRelationship>, new_status: RelationshipStatus) -> Result<()> {
    let clock = Clock::get()?;
    let config = &ctx.accounts.config;
    let signer = ctx.accounts.signer.key();
    let human_key = ctx.accounts.human_profile.key();
    let human_view = ctx.accounts.human_profile.view(&human_key);

    // The human authority takes precedence when one key holds both roles.
    let (actor, role) = if human_view.check_authority(&signer.to_bytes()).is_ok() {
        (Actor::HumanAuthority, ActorRole::HumanAuthority)
    } else if signer == config.moderation_authority {
        (Actor::Moderator, ActorRole::Moderator)
    } else {
        return err!(EcosystemError::Unauthorized);
    };

    let rel = &mut ctx.accounts.relationship;
    let to_official = core_rel::RelationshipStatus::from(new_status).is_official();
    let live = if to_official {
        // Granting an official label is a privilege-increasing action: blocked while paused.
        require!(!config.paused, EcosystemError::Paused);
        // Surface the precise reason (revoked / expired / stale / wrong grantee ...) when the
        // human authority asks; other actors are rejected by the state machine below.
        let check = token_association_live(
            &human_key,
            &ctx.accounts.human_profile,
            ctx.accounts.authorization.as_deref(),
            &rel.creator,
            &rel.mint,
            clock.unix_timestamp,
        );
        if actor == Actor::HumanAuthority {
            check.map_err(core_err)?;
            true
        } else {
            check.is_ok()
        }
    } else {
        false
    };
    core_rel::check_transition(rel.status.into(), new_status.into(), actor, live).map_err(core_err)?;

    let previous = rel.status;
    rel.status = new_status;
    rel.authorization = if to_official { ctx.accounts.authorization.as_ref().map(|a| a.key()) } else { None };
    rel.set_by = signer;
    rel.set_by_role = role;
    rel.version = rel.version.checked_add(1).ok_or(EcosystemError::MathOverflow)?;
    rel.updated_slot = clock.slot;
    emit!(RelationshipChanged {
        relationship: rel.key(),
        mint: rel.mint,
        human: rel.human,
        creator: rel.creator,
        previous: Some(previous),
        status: rel.status,
        authorization: rel.authorization,
        set_by: signer,
        set_by_role: role,
        version: rel.version,
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Account contexts
//
// `human_profile` / `human_a` / `human_b` and `authorization` are accounts of the
// `human_registry` program. They are typed `Account<'info, _>` (Anchor checks the owner program
// and discriminator) AND re-derived with `seeds::program = human_registry::ID` using the bump
// stored in the account. They are always read-only here.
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
        space = 8 + EcosystemConfig::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump,
    )]
    pub config: Account<'info, EcosystemConfig>,
    /// This program. Read-only; used to locate `program_data`.
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key()) @ EcosystemError::InvalidProgramData,
    )]
    pub program: Program<'info, crate::program::EcosystemRegistry>,
    /// This program's `ProgramData` account (owner: BPF upgradeable loader). Read-only.
    #[account(
        constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key()) @ EcosystemError::NotUpgradeAuthority,
    )]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    /// Current admin. Signer.
    pub admin: Signer<'info>,
    /// Config PDA `["config"]`. Mutable.
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ EcosystemError::Unauthorized)]
    pub config: Account<'info, EcosystemConfig>,
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    /// Pause authority. Signer.
    pub pause_authority: Signer<'info>,
    /// Config PDA `["config"]`. Mutable.
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = pause_authority @ EcosystemError::Unauthorized)]
    pub config: Account<'info, EcosystemConfig>,
}

#[derive(Accounts)]
pub struct RegisterCoinAssociation<'info> {
    /// The coin creator. Signer; pays rent for the relationship.
    #[account(mut)]
    pub creator: Signer<'info>,
    /// Proof of creatorship: the mint keypair itself, or the configured registrar. Signer.
    /// Checked in the handler.
    pub attestor: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, EcosystemConfig>,
    /// CHECK: Only the address is used (PDA seed + stored reference). It is deliberately not
    /// deserialized: in the intended launch flow the mint is created later in the same
    /// transaction. Creatorship is established by `attestor`, not by this account's data.
    pub mint: UncheckedAccount<'info>,
    /// `human_registry::HumanProfile` (owner + PDA checked). Read-only.
    #[account(
        seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()],
        bump = human_profile.bump,
        seeds::program = human_registry::ID,
    )]
    pub human_profile: Account<'info, HumanProfile>,
    /// Optional `human_registry::Authorization` (owner + PDA checked). Required for `Authorized`.
    /// Read-only. That it belongs to `human_profile` is checked in `check_authorization_live`.
    #[account(
        seeds = [AUTHORIZATION_SEED, authorization.human.as_ref(), authorization.authorization_id.as_ref()],
        bump = authorization.bump,
        seeds::program = human_registry::ID,
    )]
    pub authorization: Option<Account<'info, Authorization>>,
    /// Relationship PDA `["relationship", mint]`. Created here; never closed.
    #[account(
        init,
        payer = creator,
        space = 8 + Relationship::INIT_SPACE,
        seeds = [RELATIONSHIP_SEED, mint.key().as_ref()],
        bump,
    )]
    pub relationship: Account<'info, Relationship>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateRelationship<'info> {
    /// The human's current authority, or the moderation authority. Signer; role resolved in
    /// the handler.
    pub signer: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, EcosystemConfig>,
    /// Relationship PDA `["relationship", mint]`. Mutable.
    #[account(
        mut,
        seeds = [RELATIONSHIP_SEED, relationship.mint.as_ref()],
        bump = relationship.bump,
        constraint = relationship.human == human_profile.key() @ EcosystemError::HumanMismatch,
    )]
    pub relationship: Account<'info, Relationship>,
    /// `human_registry::HumanProfile` recorded on the relationship (owner + PDA checked). Read-only.
    #[account(
        seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()],
        bump = human_profile.bump,
        seeds::program = human_registry::ID,
    )]
    pub human_profile: Account<'info, HumanProfile>,
    /// Optional `human_registry::Authorization` (owner + PDA checked). Required when moving to
    /// an official status. Read-only.
    #[account(
        seeds = [AUTHORIZATION_SEED, authorization.human.as_ref(), authorization.authorization_id.as_ref()],
        bump = authorization.bump,
        seeds::program = human_registry::ID,
    )]
    pub authorization: Option<Account<'info, Authorization>>,
}

#[derive(Accounts)]
pub struct SyncRelationship<'info> {
    /// Anyone. Signer (recorded as `set_by`).
    pub cranker: Signer<'info>,
    /// Relationship PDA `["relationship", mint]`. Mutable.
    #[account(
        mut,
        seeds = [RELATIONSHIP_SEED, relationship.mint.as_ref()],
        bump = relationship.bump,
        constraint = relationship.human == human_profile.key() @ EcosystemError::HumanMismatch,
        constraint = relationship.authorization == Some(authorization.key()) @ EcosystemError::AuthorizationAccountMismatch,
    )]
    pub relationship: Account<'info, Relationship>,
    /// `human_registry::HumanProfile` recorded on the relationship (owner + PDA checked). Read-only.
    #[account(
        seeds = [HUMAN_SEED, human_profile.human_key_hash.as_ref()],
        bump = human_profile.bump,
        seeds::program = human_registry::ID,
    )]
    pub human_profile: Account<'info, HumanProfile>,
    /// The exact `human_registry::Authorization` recorded on the relationship. Read-only.
    #[account(
        seeds = [AUTHORIZATION_SEED, authorization.human.as_ref(), authorization.authorization_id.as_ref()],
        bump = authorization.bump,
        seeds::program = human_registry::ID,
    )]
    pub authorization: Account<'info, Authorization>,
}

#[derive(Accounts)]
#[instruction(collab_id: [u8; 32])]
pub struct RegisterCollaboration<'info> {
    /// Human A's authority or live `Collaboration` delegate. Signer; pays rent.
    #[account(mut)]
    pub proposer: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, EcosystemConfig>,
    /// Proposing human's profile (owner + PDA checked). Read-only.
    #[account(
        seeds = [HUMAN_SEED, human_a.human_key_hash.as_ref()],
        bump = human_a.bump,
        seeds::program = human_registry::ID,
    )]
    pub human_a: Account<'info, HumanProfile>,
    /// Counterparty human's profile (owner + PDA checked). Read-only.
    #[account(
        seeds = [HUMAN_SEED, human_b.human_key_hash.as_ref()],
        bump = human_b.bump,
        seeds::program = human_registry::ID,
    )]
    pub human_b: Account<'info, HumanProfile>,
    /// Optional delegate authorization from human A (owner + PDA checked). Read-only.
    #[account(
        seeds = [AUTHORIZATION_SEED, authorization.human.as_ref(), authorization.authorization_id.as_ref()],
        bump = authorization.bump,
        seeds::program = human_registry::ID,
    )]
    pub authorization: Option<Account<'info, Authorization>>,
    /// Collaboration PDA `["collaboration", collab_id]`. Created here; never closed.
    #[account(
        init,
        payer = proposer,
        space = 8 + Collaboration::INIT_SPACE,
        seeds = [COLLABORATION_SEED, collab_id.as_ref()],
        bump,
    )]
    pub collaboration: Account<'info, Collaboration>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ActOnCollaboration<'info> {
    /// A party's authority / live `Collaboration` delegate, or (revoke only) the moderator.
    /// Signer; role resolved in the handler.
    pub signer: Signer<'info>,
    /// Config PDA `["config"]`. Read-only.
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, EcosystemConfig>,
    /// Collaboration PDA `["collaboration", collab_id]`. Mutable.
    #[account(
        mut,
        seeds = [COLLABORATION_SEED, collaboration.collab_id.as_ref()],
        bump = collaboration.bump,
        constraint = collaboration.human_a == human_a.key() @ EcosystemError::HumanMismatch,
        constraint = collaboration.human_b == human_b.key() @ EcosystemError::HumanMismatch,
    )]
    pub collaboration: Account<'info, Collaboration>,
    /// Human A's profile (owner + PDA checked). Read-only.
    #[account(
        seeds = [HUMAN_SEED, human_a.human_key_hash.as_ref()],
        bump = human_a.bump,
        seeds::program = human_registry::ID,
    )]
    pub human_a: Account<'info, HumanProfile>,
    /// Human B's profile (owner + PDA checked). Read-only.
    #[account(
        seeds = [HUMAN_SEED, human_b.human_key_hash.as_ref()],
        bump = human_b.bump,
        seeds::program = human_registry::ID,
    )]
    pub human_b: Account<'info, HumanProfile>,
    /// Optional delegate authorization from the party the signer acts for. Read-only.
    #[account(
        seeds = [AUTHORIZATION_SEED, authorization.human.as_ref(), authorization.authorization_id.as_ref()],
        bump = authorization.bump,
        seeds::program = human_registry::ID,
    )]
    pub authorization: Option<Account<'info, Authorization>>,
}
