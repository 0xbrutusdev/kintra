# 02 — FEAT Current-State Understanding & Validation Plan

## 1. Concept understood from public-facing FEAT material

The FEAT concept described in the research is a human-token and community-token market relationship. A human has a token market, and community coins can be launched with that human token as their quote asset. A trader's SOL may therefore be routed through a human-token market before acquiring a community coin.

The target product direction retains this differentiator while strengthening identity, consent, ecosystem discovery, trading transparency and reward accounting.

## 2. What is not yet verified

Do not treat the following as established until confirmed against source code, program accounts, and live transactions:

- Exact deployed program IDs and network.
- Whether the two swap legs are composed atomically in the current implementation.
- Current DBC configuration and migration behavior.
- Exact fee percentages, recipients and fee collection paths.
- Whether any fee sharing continues after graduation.
- Human claim and manual verification implementation details.
- Current Fame/attention score calculation and source data.
- Current production readiness and mainnet status.
- Whether existing APIs, database tables, workers and admin tools match public docs.

## 3. Required repository audit

Produce a read-only report covering:

### Repository inventory
- Monorepo or separate repositories.
- Frontend, backend, worker and on-chain program directories.
- Package manager, build system, deployment setup.
- Environment variables and secrets references (never print secret values).
- CI/CD workflows and test coverage.

### Frontend
- Routes and page inventory.
- Wallet adapter and transaction-building approach.
- Existing chart and market-data components.
- API clients and state management.
- Current design tokens and reusable components.

### Backend
- API routes and authentication.
- Database schema and migrations.
- Indexer/webhook workers.
- Quote construction and transaction verification.
- Reward/payout workers.
- Admin and moderation features.

### On-chain
- Program source and deployed program IDs.
- IDL versions.
- PDA seeds and account layouts.
- Upgrade authorities.
- CPI calls into Meteora / SPL programs.
- Fee destinations and authority model.
- Tests and audit history.

### Runtime
- Devnet/mainnet configuration.
- RPC providers and fallback strategy.
- WebSocket/realtime infrastructure.
- Monitoring, logging and alerting.
- Backup and recovery.

## 4. Audit output format

Create:
1. `CURRENT_STATE.md` — what exists, with file paths and evidence.
2. `GAP_ANALYSIS.md` — current vs target.
3. `REUSE_MAP.md` — keep, refactor, replace, or deprecate.
4. `RISK_REGISTER.md` — security, product and delivery risks.
5. `IMPLEMENTATION_PLAN.md` — sequenced changes with dependencies.

Every conclusion must cite a repository file, test, deployment configuration, or on-chain evidence. Mark assumptions explicitly.

## 5. Reuse decision

Do not rewrite a working Meteora integration or swap flow without evidence of a defect or architectural limitation. First create integration tests around the existing implementation. Refactor behind stable interfaces where practical.
