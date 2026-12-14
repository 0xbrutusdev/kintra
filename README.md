# KINTRA — where humans become ecosystems

A human-powered token launch, discovery and trading network, built from the specification pack in
[`kintra_implementation_spec/`](kintra_implementation_spec/README.md).

> **Localnet simulation build.** Everything runs against a deterministic simulated Solana-style
> cluster. Profiles are fictional, balances are test balances, and nothing here can hold or move
> real assets. The on-chain programs are written but **unaudited, undeployed, and use placeholder
> program IDs**. Mainnet is out of scope until the gates in spec 04 §6 / 14 "Production" are met.

## Run it

Requirements: Node 22+ (tested on 24). No database, Docker or Solana toolchain needed.

```bash
npm install
npm run dev          # API on :4000 + web on :3000
```

Open http://localhost:3000. On first boot the API seeds 12 fictional humans, 21 community coins and
about a week of trade history (~15 s). Then a small activity simulator keeps trading so the UI
stays live.

**Wallets.** Click **Connect** and pick a demo persona:

| Persona | Use it to |
|---|---|
| Demo trader | Buy and sell (a funded wallet) |
| Demo launcher | Launch coins; holds a live authorization from Mira Okafor |
| Mira Okafor (verified authority) | Approve associations, revoke, claim human-vault rewards (in **Studio**) |
| Platform operator | Review claims, moderate, see the audit log (in **Review console**) |

You can also generate a burner wallet. Keys stay in the browser; the server never signs for a user.
The wallet menu has a **faucet**.

Other commands: `npm test`, `npm run typecheck`, `npm run reset` (wipe the seeded chain + database).

## Layout

| Path | What it is |
|---|---|
| `packages/shared` | The contract: integer-only curve/fee math, transaction format and signing, chain adapter interface, every API schema (zod), the route table, the realtime protocol, metric definitions and disclosure copy. |
| `packages/chain-sim` | Deterministic simulated cluster implementing `ChainAdapter`: atomic transactions, signatures, blockhash expiry, bonding-curve pools with graduation, human registry, scoped authorizations, relationships, the reward router. |
| `apps/api` | Fastify API generated from the route table, plus the indexer (idempotent, replayable, with quarantine), quote engine, identity and consent workflows, rewards reconciliation, the attention pipeline, the WebSocket gateway, seed and workers. PGlite (embedded Postgres) by default. |
| `apps/web` | Next.js app with these screens: overview, humans, profiles, markets, trading terminal, ecosystem graph, Pulse, Launch Studio, Creator Studio, Review console, portfolio, rewards, system status, docs. |
| `programs/` | Anchor programs (human registry, ecosystem registry, reward router) plus `kintra-core`, a dependency-free Rust crate holding the accounting rules. |

The API and indexer depend only on the `ChainAdapter` interface. A devnet adapter backed by Solana
RPC and Meteora DBC would replace `chain-sim` without touching the API's business logic. That
adapter does not exist yet.

## What the product guarantees (and where)

- **Consent before endorsement.** Identity status and relationship status are separate fields,
  badges and blocks everywhere.
  - "Official" requires a live, scoped, revocable authorization from the verified profile
    authority. This is enforced on-chain (`chain-sim`, `ecosystem_registry`) and re-checked in the
    API.
  - Revoked and expired links stay visible and auditable.
- **Two-hop trading.** SOL → human token → community coin executes as one atomic transaction.
  - Quotes cover both legs, with per-leg and combined impact, the effective SOL price, fees by
    asset and the minimum output.
  - Slippage is enforced on the final output; stale quotes are rejected and rebuilt.
- **Transaction safety.** One dialog (`apps/web/src/components/tx/tx-flow.tsx`) performs every
  signature. It:
  - decodes the instructions from the transaction itself and rejects a transaction for another
    wallet or cluster, or one whose sign bytes don't match;
  - simulates before signing;
  - reads the outcome back from the chain. Nothing is reported complete on submission.
- **Integer accounting.** All amounts are raw-unit bigints end to end. Fee splits sum exactly,
  with deterministic dust to PROTOCOL; this is property-tested in TypeScript and Rust.
- **Reconciliation.** The append-only reward ledger is reconciled against on-chain entitlement and
  surfaced on Rewards and System status. The indexer can wipe and replay to an identical state
  (tested).
- **Honest discovery.** Attention, momentum, community and market are four separate 0–100
  components. The composite only appears with its published formula and model version. Simulated
  sources are labelled, and nothing is presented as a price signal.

## Verification status

| Check | Result |
|---|---|
| `npm run typecheck` (all workspaces) | clean |
| `npm test` | shared 8, chain-sim 47 (incl. fast-check invariants), api 60 (incl. end-to-end flows on the simulated chain). Web has no unit tests. |
| `cargo test -p kintra-core` | 38 unit + 18 property tests pass |
| `cargo check` of the Anchor programs | passes on host. **Never built for SBF, never run on a validator** (no Solana/Anchor CLI here). |
| Browser end to end (headless Edge) | every page renders without runtime errors. Each of these flows completed and was confirmed from chain data: a two-hop buy (trader); the full Launch Studio with an authorized relationship and an initial buy (creator); granting and revoking an authorization and approving an association request (human); starting a review and approving an identity claim with a written reason (operator); a fee-share claim (creator). |
| Phone width (390 px) | no page scrolls sideways; wide tables and tab rows scroll inside their own containers. |

## Placeholders and open decisions

- **Economics are localnet defaults:** fee splits (40/30/30 creator/human/protocol while bonding,
  50/50 after graduation), curve presets and the graduation fee. They are versioned
  (`FEE_CONFIG_VERSION`) and are **not approved parameters** (spec README caveat 6).
- **Meteora integration is unvalidated.** The reward router's fee intake assumes a trusted fee
  authority that claims from DBC and deposits. Confirm the real fee path per spec 11 §1.
- **Product/legal decisions needed (spec 09 §4):**
  - whether a revoked authorization changes fee entitlements (today it does not);
  - what happens to a human-vault share while the profile is unclaimed or disputed (today it
    accrues and stays locked).
- **Community allocation and vesting** (Program D, spec 11 §5) is deliberately not built and is
  feature-flagged off pending legal review and an audited escrow.
- **Real attention providers:** only Wikimedia Pageviews is wired, and it is off by default. The
  other sources are labelled simulations.

Per-package detail: [`apps/api/README.md`](apps/api/README.md),
[`packages/chain-sim/README.md`](packages/chain-sim/README.md), [`programs/README.md`](programs/README.md).
