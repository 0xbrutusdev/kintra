# @kintra/api

HTTP API, WebSocket gateway, chain indexer, background workers and seed for KINTRA.
Everything here runs in one Node process against the simulated localnet cluster (`@kintra/chain-sim`).

```
npm run dev   -w @kintra/api    # tsx watch, http://127.0.0.1:4000 (seeds on first boot)
npm run start -w @kintra/api
npm test      -w @kintra/api    # vitest: unit + contract + end-to-end flows (in-memory PGlite, real chain-sim)
npm run typecheck -w @kintra/api
npm run seed  -w @kintra/api    # wipe .data and reseed
npm run db:reset -w @kintra/api # delete .data (next boot reseeds)
npm run db:generate -w @kintra/api  # regenerate drizzle migration after editing src/db/schema.ts
```

- REST: `/api/v1/*` — every route in `packages/shared/src/routes.ts`
- OpenAPI 3.1: `/api/v1/openapi.json` (generated from the same route table)
- Health: `/health`; operational status: `/api/v1/status`
- WebSocket: `WS_PATH` from `@kintra/shared`

## Architecture

```
                 +-------------------- ChainAdapter (injected) --------------------+
                 |  localnet: @kintra/chain-sim, snapshot in .data/chain.json       |
                 +----------+----------------------------------+--------------------+
                            | getTransactionsAfter(cursor)     | reads / simulate / send
                     +------v------+                    +------v-------+
                     |   Indexer   |--- batch events -->|  HTTP (Fastify) |
                     +------+------+                    |  route table    |
          one DB tx per     |          publisher        +------+-------+
          batch             v              |                    |
                     +-------------+       v             +------v-------+
                     |  Postgres   |   WS gateway        |  World view  | in-memory read model,
                     | (PGlite/pg) |   (channels,        |  (services/  | rebuilt from SQL + chain
                     +-------------+    replay buffer)   |   world.ts)  | when the indexer marks it dirty
                                                         +--------------+
```

- `src/chain/local.ts` is the only file that imports `@kintra/chain-sim`. Everything else talks to the
  `ChainAdapter` interface from `@kintra/shared`, so a devnet adapter can be dropped in.
- The chain is the source of truth for balances, pools, authorities, authorizations, relationships and reward
  entitlements. The database holds the indexed history (trades, candles, events, ledger) and off-chain workflow
  state (claims, association requests, reports, drafts, sessions, audit log).
- The server never holds user keys. It builds unsigned transactions, simulates them, and returns them with a
  human-readable summary; the wallet signs; `POST /rpc/send` submits. The only server-held key is the
  operator / verification authority.

### Modules

| Path | Responsibility |
| --- | --- |
| `src/config.ts` | zod-validated env; fail-fast rules for non-localnet clusters |
| `src/db/schema.ts`, `src/db/client.ts`, `drizzle/` | drizzle schema, PGlite / node-postgres, migrations on boot, append-only triggers |
| `src/http/app.ts` | Fastify app; generic registration of the shared route table (validation, auth, idempotency, envelope, response validation, rate limits, CORS, helmet), `/health`, OpenAPI, WS upgrade |
| `src/http/openapi.ts` | OpenAPI document generated from the route table |
| `src/handlers/read.ts` | overview, humans, coins, markets, candles, trades, ecosystems, attention, portfolio, search, studio, status |
| `src/handlers/trading.ts` | quote, trade transaction, verify, RPC facade |
| `src/handlers/launch.ts` | launch quote / drafts / transaction / verify |
| `src/handlers/consent.ts` | auth, claims, authorizations, relationships, association requests, reports, collaborations, admin, dev tools |
| `src/services/auth.ts` | sign-in nonces (5 min, single use, bound to wallet), sessions (24 h), roles |
| `src/services/quotes.ts` | route resolution (1 or 2 legs), quote engine on shared bigint math, warnings, TTL + slot staleness |
| `src/services/identity.ts` | claim state machine; operator-signed `registry.set_claim_state`; audit |
| `src/services/rewards.ts` | reward views from chain entitlement, claim transactions, ledger reconciliation |
| `src/services/world.ts` | materialised in-memory view; relationship label resolution |
| `src/services/expiry.ts` | sweep of lapsed authorizations into `relationship_events` |
| `src/services/views.ts` | DTO assembly |
| `src/indexer/` | ledger tailing, candles, replay / rebuild |
| `src/attention/` | scoring model, providers, snapshot / backfill / leaderboard |
| `src/ws/` | gateway (subscribe / unsubscribe / ping, replay) and batch-to-event publisher |
| `src/workers/` | indexer loop, attention, expiry sweep, reconciliation, status broadcast, pruning, activity simulator |
| `src/seed/` | fictional seed data and the time-travelling seeder |
| `src/boot.ts`, `src/main.ts` | startup, snapshot restore, consistency checks |

## Environment

See `.env.example`. `tsx --env-file-if-exists=.env` loads `apps/api/.env` when present.

| Variable | Default (localnet) | Notes |
| --- | --- | --- |
| `KINTRA_CLUSTER` | `kintra-localnet` | `devnet`, `staging`, `mainnet-beta` are validated but have no adapter yet (boot fails) |
| `PORT` / `HOST` | `4000` / `127.0.0.1` | |
| `DATABASE_URL` | empty | empty = PGlite at `.data/pg`; `postgres://...` = node-postgres |
| `SESSION_SECRET` | public dev value | required (>= 32 chars) off localnet |
| `ADMIN_WALLETS` | operator public key | comma-separated; required off localnet |
| `WEB_ORIGIN` | `http://localhost:3000` | CORS + WS origin allow-list; its host is the sign-in message domain |
| `ENABLE_ACTIVITY_SIM` | `true` | boot fails if true off localnet |
| `ENABLE_DEV_TOOLS` | `true` | boot fails if true off localnet; gates `/dev/operator-session` |
| `ENABLE_WIKIMEDIA` | `false` | real Wikimedia Pageviews provider (generic User-Agent, only for humans with an article set) |
| `OPERATOR_SECRET_KEY` | derived from `OPERATOR_SEED` | required off localnet; the demo key is rejected there; never logged |
| `DATA_DIR`, `LOG_LEVEL` | `.data`, `info` | |

## Request pipeline

For each entry of the shared route table: path params are checked, query and body are parsed with the route's
zod schemas (`VALIDATION_FAILED` on error), the session cookie is resolved (`UNAUTHENTICATED` / `FORBIDDEN`),
then the idempotency layer runs for routes that declare it: the key is stored with a hash of the body and the
caller; the same key and body replays the stored response, the same key with a different body returns
`IDEMPOTENCY_KEY_REUSED`, a missing key returns `IDEMPOTENCY_KEY_REQUIRED`. Responses use `{ data, meta }`;
errors use `ApiErrorBody`. In dev and test every response is parsed through the route's `response` schema, so
contract drift fails loudly. Each request has an id, echoed as `x-request-id` and in `meta.requestId`.

Chain errors are mapped to API error codes in `src/errors.ts` (`CHAIN_ERROR_MAP`); the original chain code is
always in `error.details.chainCode`.

## Indexer

The indexer tails `ChainAdapter.getTransactionsAfter(cursor)` (nudged by `onTransaction` when the adapter has
it, polled otherwise) and processes up to 250 transactions per batch **in a single database transaction**:

1. For every event, insert its identity `(signature, instruction_index, event_index)` into `indexed_events`
   with `ON CONFLICT DO NOTHING RETURNING`. A transaction-level row (`instruction_index = -1`) records the
   outcome (`Transaction:confirmed` / `Transaction:failed:<CODE>`).
2. Apply side effects only for identities that were newly inserted (trades + legs, candles for 6 intervals in
   SOL and quote denomination, markets, coins, relationship events, ecosystem edges, collaborations, activity,
   reward ledger, human registry mirror).
3. Advance the cursor.

Because identities and side effects commit together, a crash or a replay cannot double-apply anything.
Unknown event types and events that fail structural validation go to `quarantined_events` (with the payload
and the reason) and never stop the batch. `GET /status` reports cursor, head, lag, quarantined count and the
parser version (`kintra-indexer-1.0.0`). Quotes are marked stale when lag exceeds 25 transactions.

- `rewind()` resets the cursor to 0 and replays over existing identities: a no-op (tested).
- `rebuild()` truncates the read-model tables and replays the whole ledger: the result is identical row for
  row (tested). Off-chain workflow tables are not touched.
- On boot: the chain snapshot is restored; if the DB cursor is ahead of the ledger (the snapshot is debounced,
  so a hard kill can lose the last transactions) the read models are rebuilt by replay; if the snapshot or the
  seed marker is missing, the data directory is reseeded.

Failed `swap_route` transactions are indexed as `FAILED` trade rows with the chain error code and failure class,
excluded from the public tape and from candles.

## Rewards and reconciliation

Entitlements are read from the chain (`getClaimable`, `getHumanVault`) on every request; the database is never
the source for what a wallet may claim. `FeeAccrued` and `RewardClaimed` events are appended to `reward_ledger`
(append-only by trigger). Reconciliation sums the ledger per (recipient, mint) and compares accrued / claimed
with the chain; any difference is reported as variance (`MATCHED` / `MISMATCH`) on `GET /rewards/:wallet`
and, globally, on `GET /status` (worker runs every 30 s). Claim transactions are built only when the chain
reports a positive claimable amount; a human vault claim is built only for the on-chain authority of a
verified human.

## Consent and relationship labels

`relationship.official` is derived at read time from the live chain authorization, not from stored rows, so a
revoked or lapsed grant stops being official immediately. The expiry sweep later writes the `EXPIRED` transition
into the history (deterministic: `at = expiresAt`, slot 0, source `expiry-sweep`). `AUTHORIZATION_PENDING` is a
read-model overlay for coins with an open association request; it never implies official status. Before any
authority-gated transaction is built, the session wallet is compared with the human's authority read from the
chain.

## Attention

Four components (attention, market, community, momentum) are scored 0-100 per human. External attention
sources are normalised as `100 * v / (v + baseline)` (category median when at least three humans share the
category, otherwise global), each source is capped at half of the component weight, and missing sources are
filled with a neutral 50. The composite (0.4 / 0.2 / 0.2 / 0.2) is withheld when less than half of the external
weight has data. `GET /attention/model` returns weights, sources and the method text.

## What is simulated

All of the following exist only on `kintra-localnet` and cannot be enabled elsewhere (config validation and
`assertSimAllowed` fail at boot):

- the chain itself (`@kintra/chain-sim`), its faucet and the operator key derived from `OPERATOR_SEED`;
- the seed: 12 fictional humans, 21 community coins, about 2,600 historical trades over 8 days from 14 bot
  wallets, claims in every state, authorizations, one graduated pool, collaborations, reports, 30 days of
  attention history, funded demo personas;
- the attention providers `sim:search-interest`, `sim:video-views`, `sim:social-mentions`,
  `sim:encyclopedia-pageviews` (deterministic pseudo-random series, labelled as simulated in the model);
- the activity simulator (bot trades every few seconds, `simulatedActivity: true` in `/status`);
- `POST /dev/operator-session`, which grants the current session the ADMIN role (404 off localnet).

Trading endpoints return `TRADING_DISABLED` on clusters outside `TRADING_ENABLED_CLUSTERS`, and the RPC facade
refuses swap and faucet instructions there.

## Security notes

- Sign-in: nonce bound to wallet, 5 minute TTL, consumed atomically, message includes domain, cluster and nonce.
- Session cookie `kintra_session`: signed, httpOnly, SameSite=Lax, `Secure` outside localnet.
- CORS and WebSocket origin restricted to `WEB_ORIGIN` (localnet also accepts localhost / 127.0.0.1).
- Rate limits per IP: stricter buckets for auth and mutations (multiplied by 10 on localnet for development).
- `evidenceRef` is returned only to the claimant and admins; it is redacted from logs together with cookies,
  signatures of sign-in payloads and secrets.
- `admin_actions` and `reward_ledger` reject UPDATE and DELETE at the database level.
- Client-supplied balances, prices and entitlements are never used; pagination is bounded by the shared schemas.
- WebSocket messages are validated with the shared protocol schema; channel count, message size and message rate
  are capped.

## Known gaps against the spec

- No adapter for a real cluster: only the simulated localnet runs. Other clusters pass config validation and
  then fail at boot.
- List endpoints sort and filter the in-memory World view; this is fine for the seeded size, not for large data.
- Quotes and the WS replay buffer (2,000 events) are in process memory; workers are single-process. There is no
  queue or leader election.
- Rate limiting is keyed by IP, not by wallet.
- Human ids equal slugs. Human markets are stored in the same `markets` table as coin markets.
- Tables for features that are flagged off (community allocations, vesting) are not created.
- `change24h` falls back to the first known price for markets younger than 24 h.
- Backfilled attention history uses current market and community components scaled by a deterministic curve.
- Derived `EXPIRED` relationship events carry slot 0 and the grant's creation signature, because the shared
  schema requires both fields.
- No bot or spam detection, no evidence file storage (evidence is a reference string), no email / notification
  delivery, no claim withdrawal route (the status exists in the shared schema without a route).
- "Nothing to claim" has no dedicated API error code; it is `CONFLICT` with `details.chainCode = NOTHING_TO_CLAIM`.
- `Strict-Transport-Security` is sent by helmet on every cluster, including plain-HTTP localnet (browsers ignore
  it over HTTP).
