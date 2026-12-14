/**
 * Wallet authentication (spec 12 §2): single-use nonce bound to a wallet, 5-minute expiry,
 * domain + cluster + purpose bound message, ed25519 verification, server-side sessions behind
 * an opaque httpOnly cookie. The server never sees a private key.
 */
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { buildSignInMessage, randomId, verifyBytes, type Session } from '@kintra/shared';
import type { AppContext } from '../context';
import { schema } from '../db/client';
import { ApiError } from '../errors';
import type { SessionInfo } from '../http/types';
import { iso, randomToken, sha256Hex } from '../util';

export const NONCE_TTL_MS = 5 * 60_000;
export const SESSION_TTL_MS = 24 * 3_600_000;
export const SESSION_COOKIE = 'kintra_session';

const enc = new TextEncoder();

function messageFor(ctx: AppContext, wallet: string, nonce: string, issuedAt: Date, expiresAt: Date): string {
  return buildSignInMessage({ domain: ctx.config.signInDomain, wallet, nonce, issuedAt: iso(issuedAt), expiresAt: iso(expiresAt), cluster: ctx.config.cluster });
}

export async function issueNonce(ctx: AppContext, wallet: string) {
  const now = new Date(ctx.clock());
  const expiresAt = new Date(now.getTime() + NONCE_TTL_MS);
  const nonce = randomToken(18).replace(/[^A-Za-z0-9]/g, 'x');
  await ctx.db.insert(schema.authNonces).values({ nonce, wallet, issuedAt: now, expiresAt });
  // opportunistic cleanup of long-expired nonces
  await ctx.db.delete(schema.authNonces).where(lt(schema.authNonces.expiresAt, new Date(now.getTime() - 3_600_000)));
  return { nonce, message: messageFor(ctx, wallet, nonce, now, expiresAt), expiresAt: iso(expiresAt) };
}

export function rolesFor(ctx: AppContext, wallet: string): ('USER' | 'ADMIN')[] {
  return ctx.config.adminWallets.includes(wallet) ? ['USER', 'ADMIN'] : ['USER'];
}

export async function verifySignIn(ctx: AppContext, wallet: string, nonce: string, signature: string): Promise<{ session: Session; token: string; expiresAt: Date }> {
  const now = new Date(ctx.clock());
  // consume atomically: a nonce can be claimed exactly once, even under concurrent requests
  const [row] = await ctx.db.update(schema.authNonces).set({ usedAt: now })
    .where(and(eq(schema.authNonces.nonce, nonce), eq(schema.authNonces.wallet, wallet), isNull(schema.authNonces.usedAt)))
    .returning();
  if (!row) throw new ApiError('NONCE_INVALID', 'nonce is unknown, already used, or bound to another wallet');
  if (row.expiresAt.getTime() <= now.getTime()) throw new ApiError('NONCE_INVALID', 'nonce has expired');
  const message = messageFor(ctx, wallet, nonce, row.issuedAt, row.expiresAt);
  if (!verifyBytes(enc.encode(message), signature, wallet)) throw new ApiError('SIGNATURE_INVALID', 'signature does not match the sign-in message for this wallet');

  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  const roles = rolesFor(ctx, wallet);
  await ctx.db.transaction(async (tx) => {
    await tx.insert(schema.sessions).values({ id: sha256Hex(token), wallet, roles, createdAt: now, expiresAt });
    const [w] = await tx.select().from(schema.wallets).where(eq(schema.wallets.publicKey, wallet));
    if (!w) {
      const userId = randomId('usr_');
      await tx.insert(schema.users).values({ id: userId });
      await tx.insert(schema.wallets).values({ id: randomId('wal_'), userId, publicKey: wallet, verifiedAt: now }).onConflictDoNothing();
    } else {
      await tx.update(schema.wallets).set({ verifiedAt: now }).where(eq(schema.wallets.publicKey, wallet));
    }
  });
  return { session: { wallet, roles, expiresAt: iso(expiresAt) }, token, expiresAt };
}

export async function loadSession(ctx: AppContext, token: string | undefined | null): Promise<SessionInfo | null> {
  if (!token || token.length > 200) return null;
  const [s] = await ctx.db.select().from(schema.sessions).where(eq(schema.sessions.id, sha256Hex(token)));
  if (!s || s.revokedAt || s.expiresAt.getTime() <= ctx.clock()) return null;
  return { id: s.id, wallet: s.wallet, roles: s.roles, expiresAt: s.expiresAt };
}

export async function revokeSession(ctx: AppContext, id: string): Promise<void> {
  await ctx.db.update(schema.sessions).set({ revokedAt: new Date(ctx.clock()) }).where(eq(schema.sessions.id, id));
}

/** LOCALNET dev tool: add the ADMIN role to an existing session. */
export async function grantAdmin(ctx: AppContext, s: SessionInfo): Promise<Session> {
  await ctx.db.update(schema.sessions).set({ roles: ['USER', 'ADMIN'] }).where(eq(schema.sessions.id, s.id));
  return { wallet: s.wallet, roles: ['USER', 'ADMIN'], expiresAt: iso(s.expiresAt) };
}

export { sql };
