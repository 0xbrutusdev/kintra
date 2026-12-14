# @kintra/chain-sim

A deterministic, in-process **simulated cluster** that implements the `ChainAdapter` contract from
`@kintra/shared`. It exists because the Local environment has no Solana/Anchor toolchain: the API,
indexer and web app run against this package, and a devnet adapter (Solana RPC + Meteora DBC/DAMM)
can later replace it behind the same interface.

It is a model for local development and tests. It is **not** an audited program, and none of its
economic parameters are approved for any real cluster.

## API

```ts
import { createSimChain, restoreSimChain } from '@kintra/chain-sim';

const chain = createSimChain({ operator, now: () => Date.now() }); // cluster defaults to 'kintra-localnet'
const { blockhash } = await chain.getLatestBlockhash();
const sim = await chain.simulate(tx);            // dry run, never mutates, never throws for execution errors
const { signature } = await chain.send(signTx(tx, wallet));
const off = chain.onTransaction((t) => index(t)); // every landed tx, confirmed or failed
fs.writeFileSync(file, chain.snapshot());         // full state as JSON
const again = restoreSimChain(fs.readFileSync(file, 'utf8'), { operator });
```

`SimChain` is `ChainAdapter` plus `snapshot()`, `setNow(fn)`, `headSeq`, `onTransaction(cb)` and
`audit()` (returns a list of violated accounting invariants; empty means healthy).
Also exported: `FEE_SINK_ADDRESS`, `REWARD_VAULT_ADDRESS`, `GLOBAL_PAUSE_TARGET`, `SNAPSHOT_VERSION`.

## What is simulated

- **Clock, slots, blockhashes.** `slot = floor((now − genesisTime) / SLOT_MS)`, forced monotonic;
  block times are monotonic too. A blockhash is `bh<slot>-<hash>` and is accepted for
  `BLOCKHASH_TTL_SLOTS` slots after it was issued. `setNow` lets the API seed history by starting
  the clock in the past and moving it forward.
- **Transactions.** One ed25519 signer (the fee payer), 1–8 instructions, atomic. `send` rejects
  without recording (`ChainSendError`): malformed input, `WRONG_CLUSTER`, `INVALID_SIGNATURE`,
  `BLOCKHASH_EXPIRED`, `DUPLICATE_TRANSACTION`, and a fee payer that cannot pay the network fee
  (`INSUFFICIENT_FUNDS`). Everything else **lands**: the fee goes to the fee sink, then the
  instructions run against an undo journal. If one fails, everything except the fee is rolled back
  and the transaction is recorded as `failed` with `{ code, message, instructionIndex }`.
- **Ledger.** Every landed transaction gets `seq` (1, 2, 3…), `slot`, `blockTime`, `events`,
  net `balanceDeltas` per (owner, mint) including pools, the reward vault and the fee sink, and
  human-readable `logs`. `getTransactionsAfter(cursor, limit)` is the indexer's replay cursor.
- **Programs.** Faucet, system/token transfers, human registry (claim state, scoped expiring
  authorizations, revocation), ecosystem registry (token relationships, collaborations),
  bonding-curve pools with 1- and 2-leg exact-in routes, the reward router and the pause switch.
  Swap math is `quoteLeg` / `splitFee` from `@kintra/shared`, so a quote computed on the pre-state
  equals execution exactly.
- **Balances.** Lamports and tokens are bigint balances per (owner, mint); lamports live under
  `NATIVE_MINT`. Pool reserves are held under the pool address, accrued fees under
  `REWARD_VAULT_ADDRESS`, network fees under `FEE_SINK_ADDRESS`.

## Behaviour worth knowing

- **Airdrop bootstrap.** A wallet with no lamports can land a transaction whose first instruction
  is `faucet.airdrop`; the fee is paid from the airdrop. Such a transaction is all-or-nothing: if
  any instruction fails there is nothing left to pay the fee with, so it is rejected
  (`INSUFFICIENT_FUNDS`) rather than recorded as failed.
- **Consent.** A `TOKEN_ASSOCIATION` grant is usable only while it is unrevoked, unexpired, its
  grantor is still the human's current authority and the human is `IDENTITY_VERIFIED`. Changing the
  authority revokes every live grant of the old one. Revoking a grant flips dependent
  `AUTHORIZED` / `OFFICIAL_PARTNERSHIP` relationships to `REVOKED`. Expiry is computed on read:
  `getRelationship` reports `EXPIRED`.
- **Graduation.** When a buy takes a bonding pool's real quote reserve to its threshold, the pool
  becomes `GRADUATED`: `feeBps` drops to `GRADUATED_FEE_BPS` and fees use the `GRADUATED` split. The
  graduating trade itself still pays the bonding fee and split.
- **Pause.** `admin.set_paused` on `'global'` or a pool address blocks swaps only; transfers,
  registry actions and reward claims keep working. `getPool` / `listPools` report a pool-level
  pause as `status: 'PAUSED'` (`graduatedSlot` still tells the curve phase; `PoolCreated` events
  carry the stored status).
- **Program-owned accounts.** Transfers into a live pool or the reward vault are refused
  (`PROGRAM_ERROR`). Quote assets sent to a pool address *before* the pool exists are swept to the
  protocol (operator) at creation and reported with a `FeeAccrued` event.
- **Simulation.** `simulate` skips the signature and duplicate checks. Records that normally store
  the creating signature contain `"simulated"`. `feeLamports` is always the fee the transaction
  would pay.
- **Snapshots.** `snapshot()` is JSON with bigints encoded as `{"$n":"123"}`. It contains the whole
  ledger. `restoreSimChain` takes cluster, operator and genesis time from the snapshot and throws
  if the options disagree.

## What differs from real Solana / Meteora DBC

- No accounts model, rent, compute budget, priority fees, address lookup tables, CPI or PDAs with
  bumps. "Derived addresses" are sha256 hashes; there are no associated token accounts.
- One signer per transaction; the signature doubles as the transaction id. No partial signing.
- No forks, reorgs, commitment levels or leader schedule: a landed transaction is final at once.
- The curve is a plain constant product with a virtual quote reserve, not Meteora's multi-segment
  DBC curve. A graduated pool does **not** migrate to a DAMM pool: it keeps trading on the same
  curve and only the fee schedule and split change. This models "fee mechanics differ after
  graduation" and nothing more.
- Fees are split and accrued inside the swap; there is no separate fee-claim crank, partner fee,
  migration fee or locked LP.
- The operator is a single key, not a multisig or timelocked upgrade authority.
- Human tokens quote in native lamports directly (no wrapped SOL account).

## Invariants

`audit()` checks these after any history, and the test suite checks them after every transaction
of randomly generated operation sequences (`test/properties.test.ts`, fast-check, fixed seed):

1. **Lamport conservation** — the sum of all lamport balances (wallets, pools, vault, fee sink)
   equals the sum of all airdrops.
2. **Token conservation** — for every mint the balances sum to `TOKEN_TOTAL_SUPPLY`.
3. **Pool solvency** — a pool holds exactly `quoteReserve − virtualQuoteReserve` of its quote asset
   and exactly `baseReserve` of its base token.
4. **Reward vault** — for every mint the vault balance equals Σ(accrued − claimed) over all
   recipients and human vaults; `claimed ≤ accrued`; every fee split sums exactly to the fee.
5. **Atomicity** — a failed transaction changes nothing except the network fee; a transaction that
   never lands changes nothing at all.
6. **Quote = execution** — `quoteRoute` on the pre-state equals the executed amounts leg by leg.
7. **Snapshot round trip** — snapshot → restore → snapshot is byte-identical and the restored
   chain produces the same results for the same transactions.

The property tests also assert that `simulate` predicted each landed result (status, error, events,
balance deltas) and that recorded `balanceDeltas` equal the real balance changes.

## Scripts

```
npm run typecheck -w @kintra/chain-sim
npm test -w @kintra/chain-sim
```

Set `CHAIN_SIM_STATS=1` to print how many confirmed/failed/rejected transactions, swaps,
graduations and claims the property run exercised.
