/**
 * Simulated-cluster transaction format.
 *
 * A SimTransaction is a list of instructions signed by ONE ed25519 key (the fee payer).
 * It executes atomically: either every instruction applies or none does. The wallet signs
 * `txSignBytes(tx)` — a canonical serialization — so the client can independently rebuild
 * the bytes from the instructions it displays and refuse to sign anything else
 * (transaction-substitution defence, spec 12 §1).
 */
import { z } from 'zod';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base58, base64 } from '@scure/base';
import { CLUSTERS, PROGRAMS } from './constants';

const enc = new TextEncoder();

// ---------- primitives ----------

export const zPubkey = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'invalid base58 public key');
export const zAmount = z.string().regex(/^\d{1,40}$/, 'amount must be a non-negative integer string');
export const zSignedAmount = z.string().regex(/^-?\d{1,40}$/);
export const zHumanKey = z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, 'invalid human key');
export const zId = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/);
export const zSalt = z.string().regex(/^[A-Za-z0-9]{8,32}$/);
export const zSymbol = z.string().regex(/^[A-Z0-9]{2,10}$/, 'symbol must be 2-10 uppercase letters/digits');

export const zIdentityStatus = z.enum(['UNCLAIMED', 'CLAIM_REQUESTED', 'REVIEW_PENDING', 'IDENTITY_VERIFIED', 'DISPUTED', 'REJECTED']);
export type IdentityStatus = z.infer<typeof zIdentityStatus>;

export const zRelationshipStatus = z.enum(['COMMUNITY_ASSOCIATED', 'AUTHORIZATION_PENDING', 'AUTHORIZED', 'OFFICIAL_PARTNERSHIP', 'REVOKED', 'EXPIRED']);
export type RelationshipStatus = z.infer<typeof zRelationshipStatus>;

export const zAuthorizationScope = z.enum(['PROFILE_MANAGEMENT', 'TOKEN_ASSOCIATION', 'REWARD_RECIPIENT', 'COLLABORATION']);
export type AuthorizationScope = z.infer<typeof zAuthorizationScope>;

export const zSide = z.enum(['buy', 'sell']);

// ---------- instructions ----------

const ix = <N extends string, A extends z.ZodType>(name: N, args: A) => z.object({ ix: z.literal(name), args });

export const zInstruction = z.discriminatedUnion('ix', [
  /** Localnet only. Credits the fee payer. */
  ix('faucet.airdrop', z.object({ lamports: zAmount })),
  ix('system.transfer', z.object({ to: zPubkey, lamports: zAmount })),
  ix('token.transfer', z.object({ mint: zPubkey, to: zPubkey, amount: zAmount })),

  /** Operator only. */
  ix('registry.initialize_human', z.object({ humanKey: zHumanKey, metadataHash: z.string().max(128) })),
  /** Operator only (platform verification authority). Sets identity state and the human's authority wallet. */
  ix('registry.set_claim_state', z.object({ humanKey: zHumanKey, identityStatus: zIdentityStatus, authority: zPubkey.nullable() })),
  /** Human authority only. Scoped, expiring grant. `mint` narrows the grant to one token. */
  ix('registry.authorize', z.object({
    humanKey: zHumanKey,
    authorizationId: zId,
    grantee: zPubkey,
    scope: zAuthorizationScope,
    mint: zPubkey.nullable(),
    /** unix seconds, or null for no expiry */
    expiresAt: z.number().int().positive().nullable(),
  })),
  /** Human authority, the grantee (renounce) or the operator (abuse response). */
  ix('registry.revoke_authorization', z.object({ humanKey: zHumanKey, authorizationId: zId })),

  /**
   * AUTHORIZED / OFFICIAL_PARTNERSHIP: human authority only, and requires a live TOKEN_ASSOCIATION
   * authorization covering the coin creator + mint. REVOKED: human authority or operator.
   */
  ix('ecosystem.set_relationship', z.object({
    mint: zPubkey,
    status: z.enum(['COMMUNITY_ASSOCIATED', 'AUTHORIZED', 'OFFICIAL_PARTNERSHIP', 'REVOKED']),
    authorizationId: zId.nullable(),
  })),
  ix('ecosystem.propose_collaboration', z.object({ collabId: zId, humanKeyA: zHumanKey, humanKeyB: zHumanKey, termsHash: z.string().max(128) })),
  ix('ecosystem.approve_collaboration', z.object({ collabId: zId })),
  ix('ecosystem.revoke_collaboration', z.object({ collabId: zId })),

  /** Operator only in v1. Creates the human token mint + SOL-quoted bonding pool. */
  ix('dbc.create_human_pool', z.object({ humanKey: zHumanKey, salt: zSalt, name: z.string().min(1).max(40), symbol: zSymbol, uri: z.string().max(200) })),
  /** Anyone. Creates a community coin mint + pool quoted in the human's token. */
  ix('dbc.create_coin_pool', z.object({
    salt: zSalt,
    name: z.string().min(1).max(40),
    symbol: zSymbol,
    uri: z.string().max(200),
    humanKey: zHumanKey,
    /** AUTHORIZED requires `authorizationId` to be a live TOKEN_ASSOCIATION grant for the fee payer. */
    relationship: z.enum(['COMMUNITY_ASSOCIATED', 'AUTHORIZED']),
    authorizationId: zId.nullable(),
    curve: z.object({ virtualQuoteReserve: zAmount, graduationThreshold: zAmount, feeBps: z.number().int() }),
  })),
  /** Exact-in swap across 1 or 2 pools. Slippage is enforced on the FINAL output. */
  ix('dbc.swap_route', z.object({
    legs: z.array(z.object({ pool: zPubkey, side: zSide })).min(1).max(2),
    amountIn: zAmount,
    minAmountOut: zAmount,
  })),

  /** Claims everything the fee payer has accrued in `mint`. */
  ix('rewards.claim', z.object({ mint: zPubkey })),
  /** Human authority only. Claims the per-human vault balance in `mint`. */
  ix('rewards.claim_human', z.object({ humanKey: zHumanKey, mint: zPubkey })),

  /** Operator only. `target` is 'global' or a pool address. */
  ix('admin.set_paused', z.object({ target: z.string(), paused: z.boolean() })),
]);
export type Instruction = z.infer<typeof zInstruction>;
export type InstructionName = Instruction['ix'];
export type InstructionOf<N extends InstructionName> = Extract<Instruction, { ix: N }>;

export function programOf(name: InstructionName): string {
  const prefix = name.split('.')[0] as keyof typeof PROGRAMS;
  return PROGRAMS[prefix];
}

export const zSimTransaction = z.object({
  version: z.literal(1),
  cluster: z.enum(CLUSTERS),
  feePayer: zPubkey,
  recentBlockhash: z.string().min(8).max(64),
  instructions: z.array(zInstruction).min(1).max(8),
});
export type SimTransaction = z.infer<typeof zSimTransaction>;

// ---------- canonical serialization & signing ----------

function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

export const TX_DOMAIN = 'KINTRA-SIM-TX-v1';

/** The exact bytes a wallet signs for a transaction. */
export function txSignBytes(tx: SimTransaction): Uint8Array {
  return enc.encode(`${TX_DOMAIN}\n${canonical(zSimTransaction.parse(tx))}`);
}

export interface Keypair {
  publicKey: string;
  secretKey: Uint8Array;
}

export function keypairFromSecret(secretKey: Uint8Array): Keypair {
  if (secretKey.length !== 32) throw new Error('secret key must be 32 bytes');
  return { publicKey: base58.encode(ed25519.getPublicKey(secretKey)), secretKey };
}

export function generateKeypair(): Keypair {
  return keypairFromSecret(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

/** Deterministic keypair from a label — for seeds, bots and tests ONLY. */
export function keypairFromSeed(label: string): Keypair {
  return keypairFromSecret(sha256(enc.encode(`kintra-seed:${label}`)));
}

export function signBytes(bytes: Uint8Array, secretKey: Uint8Array): string {
  return base58.encode(ed25519.sign(bytes, secretKey));
}

export function verifyBytes(bytes: Uint8Array, signature: string, publicKey: string): boolean {
  try {
    const sig = base58.decode(signature);
    const pk = base58.decode(publicKey);
    if (sig.length !== 64 || pk.length !== 32) return false;
    return ed25519.verify(sig, bytes, pk);
  } catch {
    return false;
  }
}

/** Sign a transaction. The signature doubles as the transaction id, as on Solana. */
export function signTx(tx: SimTransaction, kp: Keypair): { tx: SimTransaction; signature: string } {
  if (kp.publicKey !== tx.feePayer) throw new Error('signer is not the fee payer');
  return { tx, signature: signBytes(txSignBytes(tx), kp.secretKey) };
}

export function verifyTx(tx: SimTransaction, signature: string): boolean {
  return verifyBytes(txSignBytes(tx), signature, tx.feePayer);
}

export const zSignedTransaction = z.object({ tx: zSimTransaction, signature: z.string().min(64).max(100) });
export type SignedTransaction = z.infer<typeof zSignedTransaction>;

// ---------- deterministic addresses (PDA analogue) ----------

/** Program-derived address: base58(sha256(domain | seeds)). No private key exists for it. */
export function deriveAddress(...seeds: string[]): string {
  return base58.encode(sha256(enc.encode(`kintra-pda\n${seeds.join('\n')}`)));
}
export const mintAddress = (creator: string, salt: string) => deriveAddress('mint', creator, salt);
export const poolAddress = (mint: string) => deriveAddress('pool', mint);
export const humanVaultAddress = (humanKey: string) => deriveAddress('human-vault', humanKey);
export const protocolVaultAddress = () => deriveAddress('protocol-vault');

export function isValidPubkey(s: string): boolean {
  try {
    return base58.decode(s).length === 32;
  } catch {
    return false;
  }
}

export function randomId(prefix = ''): string {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(12));
  return prefix + base58.encode(b);
}

export function randomSalt(): string {
  return base58.encode(globalThis.crypto.getRandomValues(new Uint8Array(12))).replace(/[^A-Za-z0-9]/g, '').slice(0, 16).padEnd(8, '1');
}

export { base58, base64 };

// ---------- wallet sign-in message (spec 12 §2: nonce, domain and purpose binding) ----------

export interface SignInParams {
  domain: string;
  wallet: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  cluster: string;
}

export function buildSignInMessage(p: SignInParams): string {
  return [
    `${p.domain} wants you to sign in with your wallet:`,
    p.wallet,
    '',
    'Purpose: authenticate to KINTRA. This request does not move funds or approve any transaction.',
    '',
    `Cluster: ${p.cluster}`,
    `Nonce: ${p.nonce}`,
    `Issued At: ${p.issuedAt}`,
    `Expiration Time: ${p.expiresAt}`,
  ].join('\n');
}

// ---------- human-readable instruction decoding (shown before every signature) ----------

export interface InstructionSummary {
  program: string;
  title: string;
  details: { label: string; value: string }[];
  /** true when the effect cannot be undone by the signer */
  irreversible: boolean;
}

export function describeInstruction(i: Instruction): InstructionSummary {
  const program = programOf(i.ix);
  const d = (o: Record<string, unknown>) =>
    Object.entries(o).map(([label, v]) => ({ label, value: typeof v === 'string' ? v : JSON.stringify(v) }));
  switch (i.ix) {
    case 'faucet.airdrop': return { program, title: 'Request localnet airdrop', details: d(i.args), irreversible: false };
    case 'system.transfer': return { program, title: 'Transfer SOL', details: d(i.args), irreversible: true };
    case 'token.transfer': return { program, title: 'Transfer tokens', details: d(i.args), irreversible: true };
    case 'registry.initialize_human': return { program, title: 'Initialize human profile record', details: d(i.args), irreversible: false };
    case 'registry.set_claim_state': return { program, title: 'Set identity claim state', details: d(i.args), irreversible: false };
    case 'registry.authorize': return { program, title: `Grant scoped authorization (${i.args.scope})`, details: d(i.args), irreversible: false };
    case 'registry.revoke_authorization': return { program, title: 'Revoke authorization', details: d(i.args), irreversible: true };
    case 'ecosystem.set_relationship': return { program, title: `Set token relationship to ${i.args.status}`, details: d(i.args), irreversible: i.args.status === 'REVOKED' };
    case 'ecosystem.propose_collaboration': return { program, title: 'Propose human-to-human collaboration', details: d(i.args), irreversible: false };
    case 'ecosystem.approve_collaboration': return { program, title: 'Approve collaboration', details: d(i.args), irreversible: false };
    case 'ecosystem.revoke_collaboration': return { program, title: 'Revoke collaboration', details: d(i.args), irreversible: true };
    case 'dbc.create_human_pool': return { program, title: `Create human market ${i.args.symbol}`, details: d(i.args), irreversible: true };
    case 'dbc.create_coin_pool': return { program, title: `Launch community coin ${i.args.symbol}`, details: d({ ...i.args, curve: i.args.curve }), irreversible: true };
    case 'dbc.swap_route':
      return {
        program,
        title: `Swap via ${i.args.legs.length}-leg route`,
        details: [
          ...i.args.legs.map((l, n) => ({ label: `leg ${n + 1}`, value: `${l.side} @ pool ${l.pool}` })),
          { label: 'amountIn (raw)', value: i.args.amountIn },
          { label: 'minAmountOut (raw)', value: i.args.minAmountOut },
        ],
        irreversible: true,
      };
    case 'rewards.claim': return { program, title: 'Claim accrued rewards', details: d(i.args), irreversible: false };
    case 'rewards.claim_human': return { program, title: 'Claim human vault rewards', details: d(i.args), irreversible: false };
    case 'admin.set_paused': return { program, title: i.args.paused ? 'Pause' : 'Resume', details: d(i.args), irreversible: false };
  }
}
