# KINTRA — Implementation Specification Pack

**Working rebrand:** → KINTRA 
**Product:** Solana human-powered token launch, discovery, and trading network 
**Status:** Proposed product and engineering specification; validate against the current FEAT repository before implementation.

## What is included

- `specs/01-product-brief-and-prd.md` — product vision, users, scope, requirements, metrics.
- `specs/02-current-state-and-validation.md` — known FEAT concept, assumptions, repository audit checklist.
- `specs/03-system-architecture.md` — target architecture and system boundaries.
- `specs/04-onchain-program-spec.md` — Anchor program boundaries and invariants.
- `specs/05-backend-api-spec.md` — REST/WebSocket contract proposal.
- `specs/06-data-model.md` — PostgreSQL entities and data ownership.
- `specs/07-frontend-ux-spec.md` — navigation, page requirements, UI system.
- `specs/08-trading-and-market-spec.md` — two-hop execution, quote math, failure handling.
- `specs/09-identity-and-consent-spec.md` — verification, authorization, claims and revocation.
- `specs/10-attention-and-discovery-spec.md` — transparent attention index and discovery.
- `specs/11-rewards-and-allocation-spec.md` — fee accounting, rewards, optional allocation module.
- `specs/12-security-qa-and-operations.md` — threat model, tests, production readiness.
- `specs/13-roadmap-and-delivery-plan.md` — phases, milestones and team.
- `specs/14-acceptance-criteria.md` — testable release gates.
- `resources/official-resources.md` — primary documentation and SDK references.
- `prompts/ide-agnostic-project-instructions.md` — IDE-agnostic repository audit and implementation instructions for any AI coding assistant or development environment.

## Important implementation caveats

1. This is a **target-state specification**, not proof that the current FEAT codebase already implements these features.
2. The public FEAT documentation and website must be rechecked against the exact deployed programs, current repository, and live product before coding.
3. Treat the human-token → community-token two-market route as the product concept to validate. Confirm the exact current transaction composition and fee mechanics from source code and on-chain accounts.
4. Never assume a human has endorsed a community token merely because the token is associated with their profile.
5. Do not deploy custom contracts or enable mainnet trading until program IDs, authorities, fee destinations, migration behavior, and security have been independently reviewed.
6. Do not rely on illustrative market statistics or example allocation percentages in prior strategy material. Re-source all metrics and approve economics before publication.

## Recommended first action

Use `prompts/ide-agnostic-project-instructions.md` in your preferred IDE or AI coding assistant. Require a read-only audit report before allowing code changes.
