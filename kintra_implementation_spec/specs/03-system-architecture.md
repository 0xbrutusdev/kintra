# 03 — System Architecture

## 1. Logical architecture

```mermaid
flowchart TB
 USER[Trader / Creator / Human]
 WEB[Next.js Web App]
 API[Backend API]
 AUTH[Wallet Auth + Authorization]
 DB[(PostgreSQL)]
 CACHE[(Redis)]
 WORKERS[Indexer / Queue Workers]
 RPC[Solana RPC Provider]
 CHAIN[Solana Cluster]
 DBC[Meteora DBC]
 DAMM[Meteora DAMM]
 CUSTOM[Custom Anchor Programs]
 DATA[External Attention Data]
 WS[Realtime Gateway]

 USER --> WEB
 WEB --> API
 WEB --> RPC
 API --> AUTH
 API --> DB
 API --> CACHE
 API --> WORKERS
 WORKERS --> RPC
 RPC --> CHAIN
 CHAIN --> DBC
 CHAIN --> DAMM
 CHAIN --> CUSTOM
 WORKERS --> DB
 WORKERS --> WS
 WS --> WEB
 DATA --> WORKERS
```

## 2. Architectural boundaries

### Frontend
- Rendering, wallet connection, user interaction, local transaction preview.
- Never authoritative for balances, pool state, ownership or reward entitlement.
- Never stores private keys or seed phrases.

### Backend API
- Read models, profile metadata, launch draft validation, quote orchestration, authorization workflows.
- Builds unsigned transactions or transaction instructions where appropriate.
- Verifies confirmed transactions and returns indexed state.
- Does not custody user assets.

### Indexer
- Consumes finalized/confirmed chain data according to product risk policy.
- Parses relevant program instructions and account changes.
- Idempotently stores events.
- Reconciles indexed state against authoritative chain state.
- Handles reorgs, retries and provider outages.

### On-chain programs
- Enforce authority, escrow, fee and claim invariants.
- Keep only minimal identity and relationship state on-chain.
- Do not attempt to store social profiles or large metadata on-chain.

### External data pipeline
- Ingests licensed/public data.
- Stores source, timestamp, normalization version and confidence.
- Handles provider limits and missing data.

## 3. Deployment environments

- Local: local validator / mocked integrations.
- Devnet: full integration and end-to-end tests.
- Staging: production-like services, test wallets, no real user funds.
- Mainnet: feature-flagged controlled rollout after sign-off.

Use separate RPC credentials, program IDs, database instances, storage buckets and secrets for each environment.

## 4. Reliability requirements

- API target availability: define SLO before launch; proposed initial target 99.5%.
- Quote endpoint p95: establish measured baseline; proposed target under 1.5 seconds under normal provider conditions.
- Indexing lag: expose measured lag and alert on sustained backlog.
- No silent trade state: every submitted transaction must resolve to confirmed, failed, expired or unknown with a reconciliation path.
- Queue workers must be idempotent.
- Provider failover must not silently change cluster or transaction assumptions.

## 5. Data flow: trade

1. Frontend requests quote.
2. API reads current pool and token data.
3. Quote service constructs both route legs and calculates effective SOL output.
4. API returns route, fees, minimum output and expiry/slot context.
5. Frontend simulates transaction.
6. User signs and submits.
7. Confirmation service tracks signature.
8. Indexer parses confirmed transaction.
9. Trade record is reconciled against account deltas.
10. Realtime gateway publishes final state.

## 6. Observability

Track:
- RPC latency and error rate.
- Quote latency and stale quote rate.
- Simulation failure rate.
- Transaction confirmation latency.
- Swap failure reasons.
- Indexer lag and dropped/retried events.
- Reward ledger reconciliation.
- Database and queue health.
- WebSocket connection health.

Use structured logs with request IDs, wallet public keys only where necessary, signature, slot and program ID. Never log secrets or signed message payloads containing sensitive user data.
