CREATE TABLE "activity" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" bigint NOT NULL,
	"type" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"slot" integer,
	"signature" text,
	"title" text NOT NULL,
	"detail" text NOT NULL,
	"mint" text,
	"human_slug" text,
	"wallet" text
);
--> statement-breakpoint
CREATE TABLE "admin_actions" (
	"id" text PRIMARY KEY NOT NULL,
	"admin" text NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"reason" text NOT NULL,
	"signature" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"n" bigserial NOT NULL
);
--> statement-breakpoint
CREATE TABLE "association_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"human_id" text NOT NULL,
	"requester_wallet" text NOT NULL,
	"mint" text NOT NULL,
	"requested_status" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"authorization_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "attention_snapshots" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"human_id" text NOT NULL,
	"attention" double precision NOT NULL,
	"momentum" double precision NOT NULL,
	"community" double precision NOT NULL,
	"market" double precision NOT NULL,
	"composite" double precision,
	"confidence" double precision NOT NULL,
	"coverage" double precision NOT NULL,
	"component_coverage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"simulated" boolean NOT NULL,
	"model_version" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attention_sources" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"snapshot_id" bigint NOT NULL,
	"component" text NOT NULL,
	"provider" text NOT NULL,
	"metric" text NOT NULL,
	"value" double precision NOT NULL,
	"unit" text NOT NULL,
	"source_timestamp" timestamp with time zone NOT NULL,
	"simulated" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_nonces" (
	"nonce" text PRIMARY KEY NOT NULL,
	"wallet" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "candles" (
	"mint" text NOT NULL,
	"interval" text NOT NULL,
	"denom" text NOT NULL,
	"t" integer NOT NULL,
	"o" numeric(78, 0) NOT NULL,
	"h" numeric(78, 0) NOT NULL,
	"l" numeric(78, 0) NOT NULL,
	"c" numeric(78, 0) NOT NULL,
	"v" numeric(78, 0) NOT NULL,
	"n" integer NOT NULL,
	CONSTRAINT "candles_mint_interval_denom_t_pk" PRIMARY KEY("mint","interval","denom","t")
);
--> statement-breakpoint
CREATE TABLE "coin_metadata" (
	"mint" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"image_seed" text NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"metadata_uri" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coin_moderation" (
	"mint" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coins" (
	"mint" text PRIMARY KEY NOT NULL,
	"creator_wallet" text NOT NULL,
	"human_id" text NOT NULL,
	"pool_address" text NOT NULL,
	"status" text DEFAULT 'PUBLISHED' NOT NULL,
	"created_signature" text NOT NULL,
	"created_slot" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"relationship_status" text NOT NULL,
	"relationship_authorization_id" text,
	"relationship_since" timestamp with time zone NOT NULL,
	"relationship_revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "collaboration_notes" (
	"collab_id" text PRIMARY KEY NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "collaborations" (
	"id" text PRIMARY KEY NOT NULL,
	"human_a" text NOT NULL,
	"human_b" text NOT NULL,
	"status" text NOT NULL,
	"terms_hash" text DEFAULT '' NOT NULL,
	"proposed_by" text NOT NULL,
	"approved_by" text,
	"revoked_by" text,
	"signature" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ecosystem_edges" (
	"id" text PRIMARY KEY NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"relationship_type" text NOT NULL,
	"authorization_status" text NOT NULL,
	"authorization_id" text,
	"since" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "human_authorizations" (
	"id" text PRIMARY KEY NOT NULL,
	"human_id" text NOT NULL,
	"grantor" text NOT NULL,
	"grantee" text NOT NULL,
	"scope" text NOT NULL,
	"mint" text,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"created_slot" integer NOT NULL,
	"created_signature" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "human_claim_history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"claim_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "human_claims" (
	"id" text PRIMARY KEY NOT NULL,
	"human_id" text NOT NULL,
	"claimant_wallet" text NOT NULL,
	"status" text NOT NULL,
	"evidence_category" text NOT NULL,
	"evidence_ref" text NOT NULL,
	"statement" text DEFAULT '' NOT NULL,
	"representative" boolean DEFAULT false NOT NULL,
	"decision_reason" text,
	"reviewed_by" text,
	"chain_signature" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "humans" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"display_name" text NOT NULL,
	"category" text NOT NULL,
	"bio" text DEFAULT '' NOT NULL,
	"is_fictional" boolean DEFAULT false NOT NULL,
	"avatar_seed" text NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"wikipedia_article" text,
	"profile_status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"identity_status" text DEFAULT 'UNCLAIMED' NOT NULL,
	"authority" text,
	"registry_version" integer DEFAULT 0 NOT NULL,
	"metadata_hash" text,
	"mint" text,
	"verified_at" timestamp with time zone,
	"updated_slot" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"key" text NOT NULL,
	"route" text NOT NULL,
	"scope" text NOT NULL,
	"body_hash" text NOT NULL,
	"state" text NOT NULL,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_key_route_scope_pk" PRIMARY KEY("key","route","scope")
);
--> statement-breakpoint
CREATE TABLE "indexed_events" (
	"signature" text NOT NULL,
	"instruction_index" integer NOT NULL,
	"event_type" text NOT NULL,
	"seq" bigint NOT NULL,
	"slot" integer NOT NULL,
	"payload_hash" text NOT NULL,
	"parser_version" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "indexed_events_signature_instruction_index_pk" PRIMARY KEY("signature","instruction_index")
);
--> statement-breakpoint
CREATE TABLE "indexer_cursor" (
	"id" integer PRIMARY KEY NOT NULL,
	"cursor" bigint NOT NULL,
	"last_slot" integer,
	"parser_version" text NOT NULL,
	"last_processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "kv" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "launch_configs" (
	"mint" text PRIMARY KEY NOT NULL,
	"virtual_quote_reserve" numeric(78, 0) NOT NULL,
	"graduation_threshold" numeric(78, 0) NOT NULL,
	"fee_bps" integer NOT NULL,
	"fee_config_version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "launch_drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"wallet" text NOT NULL,
	"input" jsonb NOT NULL,
	"salt" text,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"mint" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "markets" (
	"pool_address" text PRIMARY KEY NOT NULL,
	"protocol" text NOT NULL,
	"kind" text NOT NULL,
	"base_mint" text NOT NULL,
	"quote_mint" text NOT NULL,
	"human_key" text NOT NULL,
	"creator" text NOT NULL,
	"status" text NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"base_reserve" numeric(78, 0) NOT NULL,
	"quote_reserve" numeric(78, 0) NOT NULL,
	"virtual_quote_reserve" numeric(78, 0) NOT NULL,
	"graduation_threshold" numeric(78, 0) NOT NULL,
	"fee_bps" integer NOT NULL,
	"bonding_fee_bps" integer NOT NULL,
	"fee_config_version" integer NOT NULL,
	"graduated_slot" integer,
	"created_slot" integer NOT NULL,
	"updated_slot" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quarantined_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"signature" text NOT NULL,
	"event_index" integer NOT NULL,
	"seq" bigint NOT NULL,
	"reason" text NOT NULL,
	"payload" jsonb NOT NULL,
	"parser_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "relationship_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"mint" text NOT NULL,
	"human_key" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"slot" integer NOT NULL,
	"signature" text NOT NULL,
	"previous" text,
	"status" text NOT NULL,
	"authorization_id" text,
	"set_by" text NOT NULL,
	"source" text DEFAULT 'chain' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"human_slug" text,
	"mint" text,
	"reporter_wallet" text,
	"details" text NOT NULL,
	"contact" text,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"resolution" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reward_configs" (
	"id" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL,
	"version" integer NOT NULL,
	"phase" text NOT NULL,
	"fee_bps" integer NOT NULL,
	"recipients_json" jsonb NOT NULL,
	"effective_slot" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reward_ledger" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"role" text,
	"recipient" text NOT NULL,
	"claimant" text,
	"human_slug" text,
	"asset_mint" text NOT NULL,
	"amount" numeric(78, 0) NOT NULL,
	"pool" text,
	"signature" text NOT NULL,
	"event_index" integer NOT NULL,
	"seq" bigint NOT NULL,
	"slot" integer NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"fee_config_version" integer,
	"status" text DEFAULT 'CONFIRMED' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"wallet" text NOT NULL,
	"roles" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tokens" (
	"mint" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"decimals" integer NOT NULL,
	"kind" text NOT NULL,
	"human_key" text NOT NULL,
	"creator" text NOT NULL,
	"uri" text DEFAULT '' NOT NULL,
	"created_slot" integer NOT NULL,
	"created_signature" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trade_legs" (
	"trade_id" text NOT NULL,
	"leg_index" integer NOT NULL,
	"pool" text NOT NULL,
	"side" text NOT NULL,
	"trader" text NOT NULL,
	"input_mint" text NOT NULL,
	"output_mint" text NOT NULL,
	"amount_in" numeric(78, 0) NOT NULL,
	"amount_out" numeric(78, 0) NOT NULL,
	"fee" numeric(78, 0) NOT NULL,
	"fee_mint" text NOT NULL,
	"price_impact_bps" integer NOT NULL,
	"volume_lamports" numeric(78, 0) NOT NULL,
	"block_time" timestamp with time zone NOT NULL,
	CONSTRAINT "trade_legs_trade_id_leg_index_pk" PRIMARY KEY("trade_id","leg_index")
);
--> statement-breakpoint
CREATE TABLE "trades" (
	"id" text PRIMARY KEY NOT NULL,
	"signature" text NOT NULL,
	"seq" bigint NOT NULL,
	"slot" integer NOT NULL,
	"block_time" timestamp with time zone NOT NULL,
	"wallet" text NOT NULL,
	"side" text NOT NULL,
	"mint" text NOT NULL,
	"human_key" text NOT NULL,
	"input_mint" text NOT NULL,
	"output_mint" text NOT NULL,
	"input_amount" numeric(78, 0) NOT NULL,
	"output_amount" numeric(78, 0) NOT NULL,
	"lamports_amount" numeric(78, 0) NOT NULL,
	"volume_lamports" numeric(78, 0) NOT NULL,
	"effective_price_lamports_x18" numeric(78, 0) NOT NULL,
	"status" text NOT NULL,
	"error_code" text
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallets" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"public_key" text NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "association_requests" ADD CONSTRAINT "association_requests_human_id_humans_id_fk" FOREIGN KEY ("human_id") REFERENCES "public"."humans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_claim_history" ADD CONSTRAINT "human_claim_history_claim_id_human_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."human_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_claims" ADD CONSTRAINT "human_claims_human_id_humans_id_fk" FOREIGN KEY ("human_id") REFERENCES "public"."humans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_human_idx" ON "activity" USING btree ("human_slug","seq");--> statement-breakpoint
CREATE INDEX "activity_seq_idx" ON "activity" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "admin_actions_n_idx" ON "admin_actions" USING btree ("n");--> statement-breakpoint
CREATE UNIQUE INDEX "association_requests_pending_uq" ON "association_requests" USING btree ("mint") WHERE status = 'PENDING';--> statement-breakpoint
CREATE INDEX "association_requests_human_idx" ON "association_requests" USING btree ("human_id");--> statement-breakpoint
CREATE INDEX "association_requests_requester_idx" ON "association_requests" USING btree ("requester_wallet");--> statement-breakpoint
CREATE INDEX "attention_snapshots_human_time_idx" ON "attention_snapshots" USING btree ("human_id","captured_at");--> statement-breakpoint
CREATE INDEX "attention_sources_snapshot_idx" ON "attention_sources" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "auth_nonces_expires_idx" ON "auth_nonces" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "coins_human_idx" ON "coins" USING btree ("human_id");--> statement-breakpoint
CREATE INDEX "coins_created_idx" ON "coins" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "coins_creator_idx" ON "coins" USING btree ("creator_wallet");--> statement-breakpoint
CREATE INDEX "collaborations_a_idx" ON "collaborations" USING btree ("human_a");--> statement-breakpoint
CREATE INDEX "collaborations_b_idx" ON "collaborations" USING btree ("human_b");--> statement-breakpoint
CREATE INDEX "ecosystem_edges_source_idx" ON "ecosystem_edges" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "ecosystem_edges_target_idx" ON "ecosystem_edges" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "human_auth_human_idx" ON "human_authorizations" USING btree ("human_id");--> statement-breakpoint
CREATE INDEX "human_auth_grantee_idx" ON "human_authorizations" USING btree ("grantee");--> statement-breakpoint
CREATE INDEX "human_auth_grantor_idx" ON "human_authorizations" USING btree ("grantor");--> statement-breakpoint
CREATE INDEX "human_claim_history_claim_idx" ON "human_claim_history" USING btree ("claim_id");--> statement-breakpoint
CREATE UNIQUE INDEX "human_claims_active_uq" ON "human_claims" USING btree ("human_id","claimant_wallet") WHERE status in ('SUBMITTED','IN_REVIEW','APPEALED');--> statement-breakpoint
CREATE INDEX "human_claims_status_idx" ON "human_claims" USING btree ("status");--> statement-breakpoint
CREATE INDEX "human_claims_wallet_idx" ON "human_claims" USING btree ("claimant_wallet");--> statement-breakpoint
CREATE UNIQUE INDEX "humans_slug_uq" ON "humans" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "humans_status_idx" ON "humans" USING btree ("identity_status");--> statement-breakpoint
CREATE INDEX "humans_category_idx" ON "humans" USING btree ("category");--> statement-breakpoint
CREATE INDEX "indexed_events_seq_idx" ON "indexed_events" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "launch_drafts_wallet_idx" ON "launch_drafts" USING btree ("wallet");--> statement-breakpoint
CREATE UNIQUE INDEX "markets_base_mint_uq" ON "markets" USING btree ("base_mint");--> statement-breakpoint
CREATE INDEX "markets_quote_mint_idx" ON "markets" USING btree ("quote_mint");--> statement-breakpoint
CREATE INDEX "markets_human_idx" ON "markets" USING btree ("human_key");--> statement-breakpoint
CREATE UNIQUE INDEX "quarantined_events_uq" ON "quarantined_events" USING btree ("signature","event_index");--> statement-breakpoint
CREATE INDEX "relationship_events_mint_idx" ON "relationship_events" USING btree ("mint","id");--> statement-breakpoint
CREATE INDEX "reports_status_idx" ON "reports" USING btree ("status");--> statement-breakpoint
CREATE INDEX "reward_configs_market_idx" ON "reward_configs" USING btree ("market_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reward_ledger_event_uq" ON "reward_ledger" USING btree ("signature","event_index");--> statement-breakpoint
CREATE INDEX "reward_ledger_recipient_idx" ON "reward_ledger" USING btree ("recipient","status","seq");--> statement-breakpoint
CREATE INDEX "reward_ledger_claimant_idx" ON "reward_ledger" USING btree ("claimant","seq");--> statement-breakpoint
CREATE INDEX "sessions_wallet_idx" ON "sessions" USING btree ("wallet");--> statement-breakpoint
CREATE INDEX "tokens_symbol_idx" ON "tokens" USING btree ("symbol");--> statement-breakpoint
CREATE INDEX "tokens_human_idx" ON "tokens" USING btree ("human_key");--> statement-breakpoint
CREATE INDEX "trade_legs_pool_time_idx" ON "trade_legs" USING btree ("pool","block_time");--> statement-breakpoint
CREATE INDEX "trades_signature_idx" ON "trades" USING btree ("signature");--> statement-breakpoint
CREATE INDEX "trades_wallet_idx" ON "trades" USING btree ("wallet","seq");--> statement-breakpoint
CREATE INDEX "trades_mint_idx" ON "trades" USING btree ("mint","seq");--> statement-breakpoint
CREATE INDEX "trades_human_idx" ON "trades" USING btree ("human_key","seq");--> statement-breakpoint
CREATE INDEX "trades_slot_idx" ON "trades" USING btree ("slot");--> statement-breakpoint
CREATE INDEX "trades_time_idx" ON "trades" USING btree ("block_time");--> statement-breakpoint
CREATE INDEX "trades_seq_idx" ON "trades" USING btree ("seq");--> statement-breakpoint
CREATE UNIQUE INDEX "wallets_public_key_uq" ON "wallets" USING btree ("public_key");