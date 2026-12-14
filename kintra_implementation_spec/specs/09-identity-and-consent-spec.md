# 09 — Identity, Claims & Consent Specification

## 1. Status taxonomy

Use separate fields for identity verification and relationship authorization.

Suggested identity states:
- UNCLAIMED
- CLAIM_REQUESTED
- REVIEW_PENDING
- IDENTITY_VERIFIED
- DISPUTED
- REJECTED

Suggested relationship states:
- COMMUNITY_ASSOCIATED
- AUTHORIZATION_PENDING
- AUTHORIZED
- OFFICIAL_PARTNERSHIP
- REVOKED
- EXPIRED

Do not collapse identity verification and endorsement into one badge.

## 2. Claim workflow

1. User connects wallet.
2. User signs a nonce-bound message proving wallet control.
3. User submits claim request.
4. Platform checks identity evidence under documented policy.
5. Reviewer records decision and reason.
6. User receives status update.
7. All changes are audit logged.
8. Dispute and appeal workflow is available.

## 3. Authorization scope

Authorization should specify:
- Human/profile identifier.
- Authorized wallet or representative.
- Allowed action (profile management, association, reward recipient, collaboration).
- Specific token or project scope where applicable.
- Start and expiry.
- Revocation state.
- Evidence reference and audit history.

## 4. Revocation

- Revocation prevents future use of the authorization.
- Historical on-chain transactions remain immutable.
- UI must update relationship status.
- Cached authorization must expire quickly or be invalidated.
- Define whether existing fee entitlements continue, stop prospectively, or follow a contractual schedule. Do not infer this from a UI toggle.

## 5. Abuse and dispute handling

Support:
- Impersonation reports.
- Unauthorized token association reports.
- Identity disputes.
- Trademark/publicity-rights complaints.
- Compromised wallet claims.
- Representative authority review.
- Appeals and audit history.

## 6. Privacy

Collect the minimum identity data needed. Use a secure verification provider or controlled process with strict access, retention and deletion rules. Never put sensitive identity documents on-chain.
