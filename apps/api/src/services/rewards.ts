/**
 * Rewards (spec 11). The ledger is an append-only read model built from FeeAccrued /
 * RewardClaimed events. ENTITLEMENT is always read from the chain; the ledger is only compared
 * against it (reconciliation) and used for history.
 */
import { sql } from 'drizzle-orm';
import {
  DUST_ROLE, FEE_SPLITS, GRADUATED_FEE_BPS, NATIVE_MINT, X18, humanVaultAddress,
  type ClaimableBalance, type Distribution, type FeeSplit, type Instruction, type PoolAccount, type RewardBalance, type RewardLedgerEntry, type RewardsView, type UnsignedTx,
} from '@kintra/shared';
import type { AppContext } from '../context';
import { rows } from '../db/client';
import { ApiError, notFound, withChain } from '../errors';
import { buildUnsigned } from '../chain/txs';
import { decodeCursor, encodeCursor, iso } from '../util';
import type { World } from './world';

type Reconciliation = RewardsView['reconciliation'];
type FeeRecipient = Distribution['recipients'][number];

export function splitFor(pool: Pick<PoolAccount, 'kind'>, graduated: boolean): FeeSplit {
  return graduated ? FEE_SPLITS.GRADUATED : pool.kind === 'HUMAN' ? FEE_SPLITS.HUMAN_BONDING : FEE_SPLITS.COMMUNITY_BONDING;
}

/** Fee recipients with resolved addresses for a pool, before or after graduation. */
export function feeRecipients(pool: Pick<PoolAccount, 'kind' | 'creator' | 'humanKey'>, graduated: boolean, operator: string): FeeRecipient[] {
  return splitFor(pool, graduated).map((r) => ({
    role: r.role, bps: r.bps,
    recipient: r.role === 'CREATOR' ? pool.creator : r.role === 'HUMAN' ? humanVaultAddress(pool.humanKey) : operator,
    note: r.role === 'CREATOR' ? 'Coin creator wallet. Claimable by the creator.'
      : r.role === 'HUMAN' ? 'Per-human vault. Claimable ONLY by the identity-verified profile authority; accrues unclaimed until then.'
        : `Protocol (operator). Also receives rounding dust (${DUST_ROLE}).`,
  }));
}

export class RewardService {
  last: Reconciliation = { status: 'PENDING', checkedAt: null, variance: [] };

  constructor(private ctx: AppContext) {}

  lamportsEquivalent(world: World, mint: string, amount: bigint): bigint {
    if (mint === NATIVE_MINT) return amount;
    const m = world.markets.get(mint);
    return m ? (amount * BigInt(m.priceLamportsX18)) / X18 : 0n;
  }

  balanceViews(world: World, list: ClaimableBalance[]): RewardBalance[] {
    return list.map((b) => ({
      mint: b.mint, symbol: this.ctx.indexer.symbolOf(b.mint), accrued: b.accrued.toString(), claimed: b.claimed.toString(), claimable: b.claimable.toString(),
      lamportsEquivalent: this.lamportsEquivalent(world, b.mint, b.claimable).toString(),
    }));
  }

  /** Ledger (accrued − claimed) per mint for one recipient account. */
  private async ledgerSums(recipient: string): Promise<Map<string, { accrued: bigint; claimed: bigint }>> {
    const r = await rows<{ asset_mint: string; type: string; s: string }>(this.ctx.db, sql`SELECT asset_mint, type, sum(amount)::text AS s FROM reward_ledger WHERE recipient = ${recipient} GROUP BY asset_mint, type`);
    const out = new Map<string, { accrued: bigint; claimed: bigint }>();
    for (const x of r) {
      const e = out.get(x.asset_mint) ?? out.set(x.asset_mint, { accrued: 0n, claimed: 0n }).get(x.asset_mint)!;
      if (x.type === 'ACCRUAL') e.accrued = BigInt(x.s); else e.claimed = BigInt(x.s);
    }
    return out;
  }

  /** Compare ledger sums against chain balances for a set of (account, chain balances). */
  private async reconcile(accounts: { recipient: string; chain: ClaimableBalance[] }[]): Promise<Reconciliation> {
    if (this.ctx.indexer.lag() > 0) return { status: 'PENDING', checkedAt: iso(this.ctx.clock()), variance: [] };
    const variance: Reconciliation['variance'] = [];
    for (const a of accounts) {
      const ledger = await this.ledgerSums(a.recipient);
      const mints = new Set([...ledger.keys(), ...a.chain.map((c) => c.mint)]);
      for (const mint of mints) {
        const l = ledger.get(mint) ?? { accrued: 0n, claimed: 0n };
        const c = a.chain.find((x) => x.mint === mint);
        const ledgerClaimable = l.accrued - l.claimed;
        if (l.accrued !== (c?.accrued ?? 0n) || l.claimed !== (c?.claimed ?? 0n)) {
          variance.push({ mint, ledger: (ledgerClaimable < 0n ? 0n : ledgerClaimable).toString(), chain: (c?.claimable ?? 0n).toString() });
        }
      }
    }
    return { status: variance.length ? 'VARIANCE' : 'MATCHED', checkedAt: iso(this.ctx.clock()), variance };
  }

  async view(wallet: string): Promise<RewardsView> {
    const { chain } = this.ctx;
    const world = await this.ctx.world.get();
    return withChain(async () => {
      const own = await chain.getClaimable(wallet);
      const accounts = [{ recipient: wallet, chain: own }];
      const humanVaults: RewardsView['humanVaults'] = [];
      let total = 0n;
      for (const h of world.humans.values()) {
        if (h.authority !== wallet) continue;
        // never trust the read model for authority: confirm on-chain
        const onChain = await chain.getHuman(h.slug);
        if (!onChain || onChain.authority !== wallet) continue;
        const vault = await chain.getHumanVault(h.slug);
        const canClaim = onChain.identityStatus === 'IDENTITY_VERIFIED';
        accounts.push({ recipient: humanVaultAddress(h.slug), chain: vault });
        const balances = this.balanceViews(world, vault);
        if (canClaim) for (const b of balances) total += BigInt(b.lamportsEquivalent);
        humanVaults.push({ human: world.humanRefs.get(h.slug)!, canClaim, balances });
      }
      const balances = this.balanceViews(world, own);
      for (const b of balances) total += BigInt(b.lamportsEquivalent);
      return { wallet, balances, humanVaults, totalClaimableLamportsEquivalent: total.toString(), reconciliation: await this.reconcile(accounts) };
    });
  }

  /** Periodic full reconciliation of every recipient that appears in the ledger. Feeds /status. */
  async reconcileAll(): Promise<Reconciliation> {
    const { chain, db } = this.ctx;
    const recipients = await rows<{ recipient: string; human_slug: string | null; role: string | null }>(db, sql`SELECT DISTINCT recipient, human_slug, role FROM reward_ledger WHERE type = 'ACCRUAL'`);
    const accounts: { recipient: string; chain: ClaimableBalance[] }[] = [];
    const seen = new Set<string>();
    for (const r of recipients) {
      if (seen.has(r.recipient)) continue;
      seen.add(r.recipient);
      const isVault = r.role === 'HUMAN' && r.human_slug !== null && humanVaultAddress(r.human_slug) === r.recipient;
      accounts.push({ recipient: r.recipient, chain: isVault ? await chain.getHumanVault(r.human_slug!) : await chain.getClaimable(r.recipient) });
    }
    this.last = await this.reconcile(accounts);
    if (this.last.status === 'VARIANCE') this.ctx.log.warn({ variance: this.last.variance.length }, 'reward ledger does not reconcile with chain');
    return this.last;
  }

  async history(wallet: string, cursor: string | undefined, limit = 30): Promise<{ items: RewardLedgerEntry[]; nextCursor: string | null }> {
    const world = await this.ctx.world.get();
    const vaults = [...world.humans.values()].filter((h) => h.authority === wallet).map((h) => humanVaultAddress(h.slug));
    const accounts = [wallet, ...vaults];
    const before = Number(decodeCursor(cursor) ?? Number.MAX_SAFE_INTEGER) || Number.MAX_SAFE_INTEGER;
    const n = Math.min(100, Math.max(1, limit));
    const r = await rows<{ id: string; type: string; role: string | null; recipient: string; human_slug: string | null; asset_mint: string; amount: string; pool: string | null; signature: string; slot: number; at: Date | string; fee_config_version: number | null; seq: string; event_index: number }>(
      this.ctx.db, sql`SELECT id, type, role, recipient, human_slug, asset_mint, amount::text AS amount, pool, signature, slot, at, fee_config_version, seq::text AS seq, event_index
        FROM reward_ledger WHERE (recipient IN (${sql.join(accounts.map((a) => sql`${a}`), sql`, `)}) OR claimant = ${wallet}) AND (seq * 1000 + event_index) < ${before}
        ORDER BY seq DESC, event_index DESC LIMIT ${n + 1}`);
    const page = r.slice(0, n);
    const lastRow = page[page.length - 1];
    return {
      items: page.map((x) => ({
        id: x.id, type: x.type as 'ACCRUAL' | 'CLAIM', role: x.role as RewardLedgerEntry['role'], recipient: x.recipient, humanSlug: x.human_slug, mint: x.asset_mint,
        symbol: this.ctx.indexer.symbolOf(x.asset_mint), amount: x.amount, pool: x.pool, signature: x.signature, slot: x.slot, at: iso(new Date(x.at)), feeConfigVersion: x.fee_config_version,
      })),
      nextCursor: r.length > n && lastRow ? encodeCursor(Number(lastRow.seq) * 1000 + lastRow.event_index) : null,
    };
  }

  /** Build the claim transaction ONLY after reading a positive entitlement from the chain. */
  async claimTransaction(req: { wallet: string; mint: string; humanSlug?: string }): Promise<UnsignedTx> {
    const { chain } = this.ctx;
    const ix = await withChain(async (): Promise<Instruction> => {
      if (req.humanSlug) {
        const human = await chain.getHuman(req.humanSlug);
        if (!human) throw notFound('human');
        if (human.authority !== req.wallet || human.identityStatus !== 'IDENTITY_VERIFIED') throw new ApiError('FORBIDDEN', 'only the identity-verified profile authority can claim the human vault');
        const b = (await chain.getHumanVault(req.humanSlug)).find((x) => x.mint === req.mint);
        if (!b || b.claimable <= 0n) throw new ApiError('CONFLICT', 'nothing to claim on-chain for this vault and asset', { chainCode: 'NOTHING_TO_CLAIM' });
        return { ix: 'rewards.claim_human', args: { humanKey: req.humanSlug, mint: req.mint } };
      }
      const b = (await chain.getClaimable(req.wallet)).find((x) => x.mint === req.mint);
      if (!b || b.claimable <= 0n) throw new ApiError('CONFLICT', 'nothing to claim on-chain for this wallet and asset', { chainCode: 'NOTHING_TO_CLAIM' });
      return { ix: 'rewards.claim', args: { mint: req.mint } };
    });
    return buildUnsigned(this.ctx, req.wallet, [ix]);
  }

  async distribution(marketId: string): Promise<Distribution> {
    const { chain } = this.ctx;
    const pool = await withChain(async () => (await chain.getPool(marketId)) ?? (await chain.getPoolByMint(marketId)));
    if (!pool) throw notFound('market');
    return {
      pool: pool.address, kind: pool.kind, status: pool.status, version: pool.feeConfigVersion, effectiveSlot: pool.createdSlot,
      feeBps: pool.bondingFeeBps, feeAssetMint: pool.quoteMint, feeAssetSymbol: this.ctx.indexer.symbolOf(pool.quoteMint), denominatorBps: 10000,
      // contract: recipients = the bonding-phase split, postGraduation = the split after graduation, regardless of current status
      recipients: feeRecipients(pool, false, chain.operator),
      postGraduation: { feeBps: GRADUATED_FEE_BPS, recipients: feeRecipients(pool, true, chain.operator) },
      roundingPolicy: `Each share is floor(fee × bps ÷ 10000) in raw units of the fee asset; the remainder (dust) always goes to ${DUST_ROLE}. Shares sum to exactly the fee.`,
      updateAuthority: `Program constants at fee-config version ${pool.feeConfigVersion}; changing the split requires a new program/config version (operator ${chain.operator}). No per-pool mutation instruction exists.`,
      timelocked: false,
      unclaimedPolicy: 'Accrued rewards stay claimable indefinitely under the split in force when the fee was charged. Graduation changes the split prospectively only. The human vault accrues regardless of claim status and can be claimed only by an identity-verified authority.',
    };
  }
}
