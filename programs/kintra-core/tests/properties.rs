//! Property tests for the accounting and authorization invariants of spec 04 §5.

use kintra_core::authorization::{
    check_authorization_live, check_can_authorize, check_can_revoke, check_set_authority, AuthorizationRequest,
    AuthorizationView, ClaimState, HumanView, Scope,
};
use kintra_core::claims::{check_solvency, ClaimLedger};
use kintra_core::collaboration::{self, CollabActor, CollaborationStatus};
use kintra_core::fees::{split_fee, validate_bps, validate_distribution, Role, ShareSpec, BPS_DENOMINATOR, MAX_RECIPIENTS};
use kintra_core::relationship::{check_initial_status, check_transition, Actor, RelationshipStatus};
use kintra_core::timelock;
use kintra_core::{CoreError, Key};
use proptest::prelude::*;

// ---------- strategies ----------

/// A valid share vector: 1..=8 positive shares summing to exactly 10_000.
fn valid_bps() -> impl Strategy<Value = Vec<u16>> {
    (1usize..=MAX_RECIPIENTS)
        .prop_flat_map(|n| proptest::collection::btree_set(1u16..BPS_DENOMINATOR, n - 1))
        .prop_map(|cuts| {
            let mut out = Vec::with_capacity(cuts.len() + 1);
            let mut prev = 0u16;
            for c in cuts {
                out.push(c - prev);
                prev = c;
            }
            out.push(BPS_DENOMINATOR - prev);
            out
        })
}

fn valid_bps_and_dust() -> impl Strategy<Value = (Vec<u16>, usize)> {
    valid_bps().prop_flat_map(|bps| {
        let n = bps.len();
        (Just(bps), 0..n)
    })
}

fn claim_state() -> impl Strategy<Value = ClaimState> {
    prop_oneof![
        Just(ClaimState::Unclaimed),
        Just(ClaimState::ClaimRequested),
        Just(ClaimState::ReviewPending),
        Just(ClaimState::IdentityVerified),
        Just(ClaimState::Disputed),
        Just(ClaimState::Rejected),
    ]
}

fn scope() -> impl Strategy<Value = Scope> {
    prop_oneof![
        Just(Scope::ProfileManagement),
        Just(Scope::TokenAssociation),
        Just(Scope::RewardRecipient),
        Just(Scope::Collaboration),
    ]
}

/// Keys from a tiny alphabet so that equal keys are actually generated.
fn small_key() -> impl Strategy<Value = Key> {
    (0u8..5).prop_map(|n| [n; 32])
}

fn human_view() -> impl Strategy<Value = HumanView> {
    (small_key(), claim_state(), proptest::option::of(small_key()), 0u64..4, any::<bool>()).prop_map(
        |(key, claim_state, authority, version, archived)| HumanView { key, claim_state, authority, version, archived },
    )
}

fn auth_view() -> impl Strategy<Value = AuthorizationView> {
    (small_key(), small_key(), scope(), proptest::option::of(small_key()), proptest::option::of(-5i64..5), any::<bool>(), 0u64..4)
        .prop_map(|(human, grantee, scope, mint, expires_at, revoked, issued_version)| AuthorizationView {
            human,
            grantee,
            scope,
            mint,
            expires_at,
            revoked,
            issued_version,
        })
}

fn auth_request() -> impl Strategy<Value = AuthorizationRequest> {
    (small_key(), scope(), proptest::option::of(small_key()), -5i64..5)
        .prop_map(|(grantee, scope, mint, now)| AuthorizationRequest { grantee, scope, mint, now })
}

fn rel_status() -> impl Strategy<Value = RelationshipStatus> {
    prop_oneof![
        Just(RelationshipStatus::CommunityAssociated),
        Just(RelationshipStatus::Authorized),
        Just(RelationshipStatus::OfficialPartnership),
        Just(RelationshipStatus::Revoked),
    ]
}

fn rel_actor() -> impl Strategy<Value = Actor> {
    prop_oneof![Just(Actor::HumanAuthority), Just(Actor::Moderator), Just(Actor::Anyone)]
}

fn collab_status() -> impl Strategy<Value = CollaborationStatus> {
    prop_oneof![Just(CollaborationStatus::Proposed), Just(CollaborationStatus::Active), Just(CollaborationStatus::Revoked)]
}

fn collab_actor() -> impl Strategy<Value = CollabActor> {
    prop_oneof![Just(CollabActor::PartyA), Just(CollabActor::PartyB), Just(CollabActor::Moderator)]
}

#[derive(Debug, Clone)]
enum Op {
    Fee(u64),
    Claim { recipient: usize, amount: Option<u64> },
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (0u64..1_000_000_000_000).prop_map(Op::Fee),
        (0usize..MAX_RECIPIENTS, proptest::option::of(0u64..2_000_000_000_000))
            .prop_map(|(recipient, amount)| Op::Claim { recipient, amount }),
    ]
}

// ---------- fee split ----------

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2_000))]

    /// Σ splits == fee, for every fee and every valid configuration.
    #[test]
    fn split_conserves_fee((bps, dust_index) in valid_bps_and_dust(), fee in any::<u64>()) {
        let split = split_fee(fee, &bps, dust_index).unwrap();
        let total: u128 = split.amounts().iter().map(|a| u128::from(*a)).sum();
        prop_assert_eq!(total, u128::from(fee));
        prop_assert_eq!(split.total().unwrap(), fee);
        prop_assert_eq!(split.amounts().len(), bps.len());
    }

    /// Every non-dust recipient gets exactly floor(fee * bps / 10_000); the dust recipient gets
    /// its floor share plus the dust; dust < number of recipients.
    #[test]
    fn split_is_floor_plus_deterministic_dust((bps, dust_index) in valid_bps_and_dust(), fee in any::<u64>()) {
        let split = split_fee(fee, &bps, dust_index).unwrap();
        let mut floor_total: u128 = 0;
        for (i, share) in bps.iter().enumerate() {
            let floor = u128::from(fee) * u128::from(*share) / 10_000;
            floor_total += floor;
            let expected = if i == dust_index { floor + u128::from(split.dust()) } else { floor };
            prop_assert_eq!(u128::from(split.amounts()[i]), expected);
        }
        prop_assert_eq!(u128::from(split.dust()), u128::from(fee) - floor_total);
        prop_assert!(split.dust() < u64::try_from(bps.len()).unwrap());
        prop_assert_eq!(split.dust_index(), dust_index);
        // deterministic: same inputs, same outputs
        prop_assert_eq!(split, split_fee(fee, &bps, dust_index).unwrap());
    }

    /// Dust never goes anywhere but the dust recipient: moving the dust index only moves the dust.
    #[test]
    fn dust_only_affects_dust_recipient((bps, dust_index) in valid_bps_and_dust(), fee in any::<u64>()) {
        let a = split_fee(fee, &bps, dust_index).unwrap();
        let b = split_fee(fee, &bps, 0).unwrap();
        prop_assert_eq!(a.dust(), b.dust());
        for i in 0..bps.len() {
            let da = if i == dust_index { a.amounts()[i] - a.dust() } else { a.amounts()[i] };
            let db = if i == 0 { b.amounts()[i] - b.dust() } else { b.amounts()[i] };
            prop_assert_eq!(da, db);
        }
    }

    /// Any share vector that does not sum to exactly the denominator is rejected.
    #[test]
    fn shares_not_summing_to_denominator_rejected(
        bps in proptest::collection::vec(1u16..=u16::MAX, 1..=MAX_RECIPIENTS),
        fee in any::<u64>(),
    ) {
        let sum: u32 = bps.iter().map(|b| u32::from(*b)).sum();
        prop_assume!(sum != 10_000);
        prop_assert_eq!(validate_bps(&bps), Err(CoreError::SharesDoNotSumToDenominator));
        prop_assert_eq!(split_fee(fee, &bps, 0), Err(CoreError::SharesDoNotSumToDenominator));
        let shares: Vec<ShareSpec> = bps
            .iter()
            .enumerate()
            .map(|(i, b)| ShareSpec { key: [u8::try_from(i + 1).unwrap(); 32], role: Role::Protocol, bps: *b })
            .collect();
        prop_assert_eq!(validate_distribution(&shares, 0), Err(CoreError::SharesDoNotSumToDenominator));
    }

    /// A one-off perturbation of a valid vector is rejected (off-by-one in either direction).
    #[test]
    fn off_by_one_shares_rejected((bps, idx) in valid_bps_and_dust(), up in any::<bool>()) {
        let mut bad = bps.clone();
        if up { bad[idx] += 1 } else { bad[idx] -= 1 }
        prop_assert!(split_fee(1_000, &bad, 0).is_err());
    }

    /// split_fee never panics and never returns amounts for an invalid configuration.
    #[test]
    fn split_never_panics(
        bps in proptest::collection::vec(any::<u16>(), 0..12),
        dust_index in 0usize..16,
        fee in any::<u64>(),
    ) {
        if let Ok(split) = split_fee(fee, &bps, dust_index) {
            prop_assert_eq!(split.total().unwrap(), fee);
            prop_assert!(validate_bps(&bps).is_ok());
            prop_assert!(dust_index < bps.len());
        }
    }

    /// validate_distribution accepts exactly: valid bps, distinct non-zero keys, dust at the
    /// first PROTOCOL entry.
    #[test]
    fn distribution_validation_is_exact(
        bps in valid_bps(),
        roles in proptest::collection::vec(prop_oneof![Just(Role::Creator), Just(Role::Human), Just(Role::Protocol)], MAX_RECIPIENTS),
        keys in proptest::collection::vec(0u8..12, MAX_RECIPIENTS),
        dust_index in 0usize..MAX_RECIPIENTS,
    ) {
        let shares: Vec<ShareSpec> = bps
            .iter()
            .enumerate()
            .map(|(i, b)| ShareSpec { key: [keys[i]; 32], role: roles[i], bps: *b })
            .collect();
        let distinct = (0..shares.len()).all(|i| (0..i).all(|j| shares[i].key != shares[j].key));
        let non_zero = shares.iter().all(|s| s.key != [0u8; 32]);
        let first_protocol = shares.iter().position(|s| s.role == Role::Protocol);
        let expected_ok = distinct && non_zero && first_protocol == Some(dust_index);
        prop_assert_eq!(validate_distribution(&shares, dust_index).is_ok(), expected_ok);
    }
}

// ---------- claims / ledger ----------

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1_000))]

    /// A claim never pays more than accrued - claimed, and claimed never exceeds accrued.
    #[test]
    fn claim_never_exceeds_accrued(accrued in any::<u64>(), claimed in any::<u64>(), requested in proptest::option::of(any::<u64>())) {
        let ledger = ClaimLedger { accrued, claimed };
        match ledger.claim(requested) {
            Ok((next, paid)) => {
                prop_assert!(claimed <= accrued);
                prop_assert!(paid > 0);
                prop_assert!(paid <= accrued - claimed);
                prop_assert_eq!(next.accrued, accrued);
                prop_assert_eq!(next.claimed, claimed + paid);
                prop_assert!(next.claimed <= next.accrued);
                if let Some(r) = requested { prop_assert_eq!(paid, r); }
            }
            Err(e) => {
                if claimed > accrued {
                    prop_assert_eq!(e, CoreError::AccountingInvariantViolated);
                } else {
                    match requested {
                        Some(0) => prop_assert_eq!(e, CoreError::ZeroAmount),
                        Some(r) => { prop_assert!(r > accrued - claimed); prop_assert_eq!(e, CoreError::ClaimExceedsAccrued); }
                        None => { prop_assert_eq!(accrued, claimed); prop_assert_eq!(e, CoreError::NothingToClaim); }
                    }
                }
            }
        }
    }

    /// Claim-all followed by claim-all is always rejected (duplicate claim).
    #[test]
    fn duplicate_claim_rejected(accrued in 1u64.., already in any::<u64>()) {
        let claimed = already % accrued; // strictly less than accrued
        let (after, paid) = ClaimLedger { accrued, claimed }.claim(None).unwrap();
        prop_assert_eq!(paid, accrued - claimed);
        prop_assert_eq!(after.claim(None), Err(CoreError::NothingToClaim));
        prop_assert_eq!(after.claim(Some(1)), Err(CoreError::ClaimExceedsAccrued));
        prop_assert_eq!(after.claim(Some(paid)), Err(CoreError::ClaimExceedsAccrued));
    }

    /// Whole-router model: any interleaving of fee records and claims (valid or not) keeps
    /// vault balance == Σ(accrued - claimed) == total_recorded - total_claimed, and never pays
    /// a recipient more than it accrued.
    #[test]
    fn router_model_conserves_value(
        (bps, dust_index) in valid_bps_and_dust(),
        ops in proptest::collection::vec(op(), 0..60),
    ) {
        let n = bps.len();
        let mut ledgers = vec![ClaimLedger::default(); n];
        let mut paid_out = vec![0u128; n];
        let (mut vault, mut total_recorded, mut total_claimed) = (0u64, 0u64, 0u64);

        for op in ops {
            match op {
                Op::Fee(fee) => {
                    let split = split_fee(fee, &bps, dust_index).unwrap();
                    for (ledger, amount) in ledgers.iter_mut().zip(split.amounts()) {
                        *ledger = ledger.accrue(*amount).unwrap();
                    }
                    vault = vault.checked_add(fee).unwrap();
                    total_recorded = total_recorded.checked_add(fee).unwrap();
                }
                Op::Claim { recipient, amount } => {
                    let i = recipient % n;
                    let before = ledgers[i];
                    match before.claim(amount) {
                        Ok((next, paid)) => {
                            prop_assert!(paid <= before.claimable().unwrap());
                            ledgers[i] = next;
                            vault = vault.checked_sub(paid).unwrap();
                            total_claimed = total_claimed.checked_add(paid).unwrap();
                            paid_out[i] += u128::from(paid);
                        }
                        Err(_) => prop_assert_eq!(ledgers[i], before),
                    }
                }
            }
            let owed: u128 = ledgers.iter().map(|l| u128::from(l.claimable().unwrap())).sum();
            prop_assert_eq!(owed, u128::from(vault));
            prop_assert_eq!(u128::from(total_recorded - total_claimed), owed);
            prop_assert!(check_solvency(vault, total_recorded, total_claimed).is_ok());
            for (ledger, paid) in ledgers.iter().zip(&paid_out) {
                prop_assert_eq!(u128::from(ledger.claimed), *paid);
                prop_assert!(ledger.claimed <= ledger.accrued);
            }
        }
    }

    /// Changing the distribution never changes what was already accrued: balances accrued under
    /// the old version stay claimable in full after the new version starts accruing.
    #[test]
    fn update_preserves_accrued_balances(
        (old_bps, old_dust) in valid_bps_and_dust(),
        (new_bps, new_dust) in valid_bps_and_dust(),
        fees_before in proptest::collection::vec(0u64..1_000_000_000, 0..10),
        fees_after in proptest::collection::vec(0u64..1_000_000_000, 0..10),
    ) {
        // old recipients are ledger slots 0..8, new recipients are slots 8..16 (disjoint wallets)
        let mut ledgers = vec![ClaimLedger::default(); MAX_RECIPIENTS * 2];
        for fee in &fees_before {
            let split = split_fee(*fee, &old_bps, old_dust).unwrap();
            for (i, a) in split.amounts().iter().enumerate() {
                ledgers[i] = ledgers[i].accrue(*a).unwrap();
            }
        }
        let snapshot: Vec<u64> = ledgers[..MAX_RECIPIENTS].iter().map(|l| l.claimable().unwrap()).collect();
        for fee in &fees_after {
            let split = split_fee(*fee, &new_bps, new_dust).unwrap();
            for (i, a) in split.amounts().iter().enumerate() {
                ledgers[MAX_RECIPIENTS + i] = ledgers[MAX_RECIPIENTS + i].accrue(*a).unwrap();
            }
        }
        for (i, expected) in snapshot.iter().enumerate() {
            prop_assert_eq!(ledgers[i].claimable().unwrap(), *expected);
            if *expected > 0 {
                let (_, paid) = ledgers[i].claim(None).unwrap();
                prop_assert_eq!(paid, *expected);
            }
        }
        let total: u128 = ledgers.iter().map(|l| u128::from(l.accrued)).sum();
        let fees: u128 = fees_before.iter().chain(&fees_after).map(|f| u128::from(*f)).sum();
        prop_assert_eq!(total, fees);
    }

    /// Timelock: an update can be applied at exactly `proposed + timelock` and not one slot earlier.
    #[test]
    fn timelock_boundary(proposed in 0u64..u64::MAX / 2, lock in 0u64..u64::MAX / 2, now in any::<u64>()) {
        let earliest = timelock::earliest_apply_slot(proposed, lock).unwrap();
        prop_assert_eq!(timelock::check_elapsed(now, earliest).is_ok(), now >= earliest);
    }
}

// ---------- authorization ----------

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4_000))]

    /// The liveness check accepts exactly the authorizations that satisfy every documented
    /// condition — in particular a revoked, expired or stale-version one is never usable.
    #[test]
    fn authorization_liveness_is_exact(human in human_view(), auth in auth_view(), req in auth_request()) {
        let expected = !human.archived
            && human.claim_state == ClaimState::IdentityVerified
            && human.authority.is_some()
            && auth.human == human.key
            && auth.issued_version == human.version
            && !auth.revoked
            && auth.expires_at.map_or(true, |e| e > req.now)
            && auth.grantee == req.grantee
            && auth.grantee != [0u8; 32]
            && auth.scope == req.scope
            && auth.mint.map_or(true, |m| req.mint == Some(m));
        prop_assert_eq!(check_authorization_live(&human, &auth, &req).is_ok(), expected);
    }

    #[test]
    fn revoked_or_expired_authorization_never_live(human in human_view(), auth in auth_view(), req in auth_request()) {
        let revoked = AuthorizationView { revoked: true, ..auth };
        prop_assert!(check_authorization_live(&human, &revoked, &req).is_err());
        let expired = AuthorizationView { expires_at: Some(req.now), ..auth };
        prop_assert!(check_authorization_live(&human, &expired, &req).is_err());
        let stale = AuthorizationView { issued_version: human.version + 1, ..auth };
        prop_assert!(check_authorization_live(&human, &stale, &req).is_err());
    }

    /// Only the current authority of an active profile can rotate the authority or grant.
    #[test]
    fn only_current_authority_modifies_authorization_state(
        human in human_view(), signer in small_key(), other in small_key(), now in -5i64..5,
    ) {
        let is_authority = human.is_active() && human.authority == Some(signer) && signer != [0u8; 32];
        if !is_authority {
            prop_assert!(check_set_authority(&human, &signer, &other).is_err());
            prop_assert!(check_can_authorize(&human, &signer, &other, None, now).is_err());
        } else {
            prop_assert_eq!(check_can_authorize(&human, &signer, &other, None, now).is_ok(), other != [0u8; 32]);
            prop_assert_eq!(check_set_authority(&human, &signer, &other).is_ok(), other != [0u8; 32] && other != signer);
        }
    }

    /// Revocation: only authority / grantee / verification authority, and only once.
    #[test]
    fn revocation_authority(human in human_view(), auth in auth_view(), signer in small_key(), verifier in small_key()) {
        let allowed_signer = signer != [0u8; 32]
            && auth.human == human.key
            && (human.check_authority(&signer).is_ok() || auth.grantee == signer || verifier == signer);
        let result = check_can_revoke(&human, &auth, &signer, &verifier);
        prop_assert_eq!(result.is_ok(), allowed_signer && !auth.revoked);
    }
}

// ---------- state machines ----------

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2_000))]

    /// No sequence of transitions ever enters an official status without the human authority
    /// holding a live authorization at that step, and Revoked only leaves via the moderator.
    #[test]
    fn relationship_state_machine_invariants(
        initial in rel_status(),
        initial_live in any::<bool>(),
        steps in proptest::collection::vec((rel_status(), rel_actor(), any::<bool>()), 0..40),
    ) {
        let registered = check_initial_status(initial, initial_live);
        if initial.is_official() {
            prop_assert_eq!(registered.is_ok(), initial == RelationshipStatus::Authorized && initial_live);
        }
        if registered.is_err() {
            // Registration was refused, so there is no relationship to transition.
            return Ok(());
        }
        let mut state = initial;
        for (to, actor, live) in steps {
            if check_transition(state, to, actor, live).is_ok() {
                prop_assert_ne!(state, to);
                if to.is_official() {
                    prop_assert_eq!(actor, Actor::HumanAuthority);
                    prop_assert!(live);
                    prop_assert_ne!(state, RelationshipStatus::Revoked);
                }
                if state == RelationshipStatus::Revoked {
                    prop_assert_eq!(actor, Actor::Moderator);
                    prop_assert_eq!(to, RelationshipStatus::CommunityAssociated);
                }
                if actor == Actor::Anyone {
                    prop_assert!(state.is_official());
                    prop_assert_eq!(to, RelationshipStatus::Revoked);
                    prop_assert!(!live);
                }
                state = to;
            }
        }
    }

    /// A collaboration only becomes Active through party B, and Revoked is terminal.
    #[test]
    fn collaboration_state_machine_invariants(
        steps in proptest::collection::vec((collab_status(), collab_actor()), 0..30),
    ) {
        let mut state = CollaborationStatus::Proposed;
        for (to, actor) in steps {
            let before = state;
            if collaboration::check_transition(state, to, actor).is_ok() {
                prop_assert_ne!(before, CollaborationStatus::Revoked);
                if to == CollaborationStatus::Active {
                    prop_assert_eq!(before, CollaborationStatus::Proposed);
                    prop_assert_eq!(actor, CollabActor::PartyB);
                }
                prop_assert_ne!(to, CollaborationStatus::Proposed);
                state = to;
            }
        }
    }
}
