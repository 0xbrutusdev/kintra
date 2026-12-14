# 06 — Data Model

## 1. Ownership model

PostgreSQL stores application metadata, workflow state, analytics snapshots and indexed chain events. Solana remains authoritative for token balances, pool state, ownership, escrow and program-controlled reward entitlements.

Never treat a cached database balance as final proof of ownership.

## 2. Core entities

| Table | Key fields |
|---|---|
| users | id, created_at, status |
| wallets | id, user_id, public_key, verified_at |
| humans | id, slug, display_name, category, profile_status |
| human_claims | id, human_id, claimant_wallet, status, evidence_ref |
| human_authorizations | id, human_id, wallet, scope, status, expires_at, revoked_at |
| human_markets | id, human_id, mint, pool_address, status |
| coins | id, mint, creator_wallet, human_id, status, created_signature |
| coin_metadata | coin_id, name, symbol, description, image_uri, metadata_uri |
| markets | id, base_mint, quote_mint, pool_address, protocol, status |
| trades | signature, slot, wallet, input_mint, output_mint, input_amount, output_amount, status |
| ecosystems | id, root_human_id, status |
| ecosystem_edges | id, source_type, source_id, target_type, target_id, relationship_type, authorization_status |
| collaborations | id, human_a, human_b, status, authorization_refs |
| attention_snapshots | id, human_id, score, momentum, confidence, model_version, captured_at |
| attention_sources | id, snapshot_id, provider, metric, value, source_timestamp |
| launch_configs | id, coin_id, curve_config, fee_config_version |
| reward_configs | id, market_id, version, recipients_json, effective_slot |
| reward_ledger | id, signature, recipient_wallet, amount, asset_mint, status |
| community_allocations | id, coin_id, wallet, committed_amount, allocation_amount, status |
| vesting_schedules | id, allocation_id, start_at, cliff_at, end_at, claimed_amount |
| indexed_events | signature, instruction_index, event_type, slot, payload_hash, processed_at |
| admin_actions | id, admin_id, action, entity_type, entity_id, reason, created_at |

## 3. Constraints and indexes

- Unique wallet public key.
- Unique token mint.
- Unique pool address.
- Unique transaction signature + instruction index.
- Unique claim per active human/wallet pair according to policy.
- Index humans by slug and status.
- Index coins by human ID, mint and creation time.
- Index markets by pool address and mints.
- Index trades by wallet, mint, slot and timestamp.
- Index reward ledger by recipient and status.
- Index attention snapshots by human and captured time.

## 4. Event processing

- Persist raw event identity before side effects.
- Use idempotent upserts.
- Store source slot and signature.
- Reprocess from a known cursor.
- Track parser version.
- Support backfill.
- Reconcile sampled indexed data against RPC account state.
- Do not silently discard malformed events; quarantine and alert.

## 5. Retention and privacy

- Keep public on-chain data distinct from private verification data.
- Minimize collection of personal data.
- Define retention and deletion policy for identity evidence.
- Store evidence references, not raw documents in general-purpose tables.
- Restrict admin access and log access to sensitive claim records.
