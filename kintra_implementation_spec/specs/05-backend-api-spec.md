# 05 — Backend API Specification

Base path: `/api/v1`

Use JSON REST for initial APIs and WebSockets for streaming updates. All request and response schemas should be implemented in shared TypeScript/Zod definitions or an OpenAPI document.

## 1. Human endpoints

### `GET /humans`
Query: `q`, `category`, `claimStatus`, `sort`, `cursor`, `limit`

Returns paginated human profiles and relationship status.

### `GET /humans/{slug}`
Returns profile, claim status, human market, linked coins, attention snapshot and relationship disclosures.

### `POST /humans/{slug}/claims`
Authenticated wallet session required. Creates a claim request with evidence references. Do not accept sensitive identity documents without a defined secure storage and retention policy.

### `POST /humans/{slug}/authorizations`
Creates or updates a scoped authorization. Require wallet signature and, where applicable, on-chain authorization.

### `DELETE /humans/{slug}/authorizations/{id}`
Revokes future authorization. Preserve audit history.

## 2. Coin and launch endpoints

### `GET /coins`
Filters: `humanId`, `sort`, `status`, `cursor`, `limit`.

### `GET /coins/{mint}`
Returns token metadata, pool state, price, liquidity, holders, creator, human relationship label and graduation status.

### `POST /launches/drafts`
Creates a non-authoritative launch draft.

### `POST /launches/quote`
Validates configuration and returns estimated costs, pool parameters and required instructions.

### `POST /launches/verify`
Accepts a transaction signature and verifies launch creation from chain data. Must be idempotent.

## 3. Trading endpoints

### `POST /trades/quote`
Request:
```json
{
 "inputMint": "string",
 "outputMint": "string",
 "amount": "integer-string",
 "side": "buy-or-sell",
 "slippageBps": 100
}
```

Response should include:
- `quoteId`
- `routeLegs`
- `inputAmount`
- `expectedOutput`
- `minimumOutput`
- `priceImpactBps`
- `platformFee`
- `networkFeeEstimate`
- `quoteSlot`
- `expiresAt`
- `warnings`

### `POST /trades/transaction`
Accepts quote ID and wallet public key; returns unsigned transaction or instruction payload. Revalidate quote freshness and all accounts.

### `POST /trades/verify`
Accepts signature; returns verification state and parsed account deltas. Idempotent.

### `GET /trades/{signature}`
Returns transaction lifecycle and indexed details.

## 4. Ecosystem endpoints

- `GET /ecosystems/{humanId}`
- `GET /ecosystems/{humanId}/graph`
- `GET /ecosystems/{humanId}/activity`
- `GET /collaborations`
- `POST /collaborations`
- `POST /collaborations/{id}/approve`
- `POST /collaborations/{id}/revoke`

## 5. Attention endpoints

- `GET /attention/leaderboard`
- `GET /attention/humans/{humanId}`
- `GET /attention/humans/{humanId}/history`

Every response must expose score version, timestamp, data coverage and source attribution.

## 6. Rewards endpoints

- `GET /rewards/{wallet}`
- `GET /rewards/{wallet}/history`
- `POST /rewards/claim-transaction`
- `GET /rewards/distributions/{marketId}`

Backend reward balances are a read model. The claim transaction must be validated against on-chain state.

## 7. WebSocket channels

- `markets:{poolAddress}`
- `coins:{mint}`
- `humans:{humanId}`
- `ecosystems:{ecosystemId}`
- `trades`
- `attention`

Events must include event ID, event time, source slot/signature when applicable, schema version and replay cursor.

## 8. API standards

- Validate all input.
- Use decimal-safe integer strings for token amounts.
- Never use floating point for token accounting.
- Rate-limit unauthenticated and mutation endpoints.
- Require idempotency keys for mutation operations where retries can duplicate effects.
- Return stable error codes.
- Include correlation/request IDs.
- Publish OpenAPI specification.
