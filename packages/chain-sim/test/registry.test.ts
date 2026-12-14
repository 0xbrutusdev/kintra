import { describe, expect, it } from 'vitest';
import { keypairFromSeed, mintAddress, type Instruction, type Keypair } from '@kintra/shared';
import { coinPoolIx, funded, setupCoin, setupHuman, world, type Market, type World } from './harness';

const grant = (m: Market, id: string, grantee: Keypair, over: Partial<Extract<Instruction, { ix: 'registry.authorize' }>['args']> = {}): Instruction => ({
  ix: 'registry.authorize',
  args: { humanKey: m.humanKey, authorizationId: id, grantee: grantee.publicKey, scope: 'TOKEN_ASSOCIATION', mint: null, expiresAt: null, ...over },
});
const revoke = (m: Market, id: string): Instruction => ({ ix: 'registry.revoke_authorization', args: { humanKey: m.humanKey, authorizationId: id } });
const setRel = (mint: string, status: 'COMMUNITY_ASSOCIATED' | 'AUTHORIZED' | 'OFFICIAL_PARTNERSHIP' | 'REVOKED', authorizationId: string | null = null): Instruction => ({
  ix: 'ecosystem.set_relationship',
  args: { mint, status, authorizationId },
});
const authorized = (m: Market, salt: string, id: string | null) => coinPoolIx(m.humanKey, salt, { relationship: 'AUTHORIZED', authorizationId: id });
const nowSec = (w: World) => Math.floor(w.clock.t / 1000);

async function base() {
  const w = world();
  const mira = await setupHuman(w, 'mira-okafor', 'humanmira01');
  const creator = await funded(w, 'creator');
  const stranger = await funded(w, 'stranger');
  return { w, mira, creator, stranger };
}

describe('human registry', () => {
  it('only the operator initializes humans and updates claim state / authority', async () => {
    const { w, mira, stranger } = await base();
    expect(await w.code(stranger, { ix: 'registry.initialize_human', args: { humanKey: 'someone', metadataHash: 'h' } })).toBe('UNAUTHORIZED');
    expect(await w.code(w.operator, { ix: 'registry.initialize_human', args: { humanKey: mira.humanKey, metadataHash: 'h' } })).toBe('ALREADY_EXISTS');
    expect(await w.code(w.operator, { ix: 'registry.set_claim_state', args: { humanKey: 'ghost-human', identityStatus: 'UNCLAIMED', authority: null } })).toBe('HUMAN_NOT_FOUND');

    // unauthorized authority update: neither a stranger nor the human's own authority may do it
    for (const signer of [stranger, mira.authority]) {
      expect(await w.code(signer, { ix: 'registry.set_claim_state', args: { humanKey: mira.humanKey, identityStatus: 'IDENTITY_VERIFIED', authority: stranger.publicKey } })).toBe('UNAUTHORIZED');
    }
    expect(await w.chain.getHuman(mira.humanKey)).toMatchObject({ identityStatus: 'IDENTITY_VERIFIED', authority: mira.authority.publicKey, version: 2, mint: mira.mint });

    await w.ok(w.operator, { ix: 'registry.initialize_human', args: { humanKey: 'fresh-human', metadataHash: 'abc' } });
    expect(await w.chain.getHuman('fresh-human')).toMatchObject({ identityStatus: 'UNCLAIMED', authority: null, version: 1, mint: null, metadataHash: 'abc' });
    expect(await w.chain.getHuman('nobody')).toBeNull();
  });

  it('only the verified authority can grant authorizations', async () => {
    const { w, mira, creator, stranger } = await base();
    expect(await w.code(stranger, grant(mira, 'auth-000001', creator))).toBe('UNAUTHORIZED');
    expect(await w.code(w.operator, grant(mira, 'auth-000001', creator))).toBe('UNAUTHORIZED');
    expect(await w.code(mira.authority, grant(mira, 'auth-000001', creator, { expiresAt: nowSec(w) - 10 }))).toBe('INVALID_CONFIG');
    expect(await w.code(mira.authority, grant(mira, 'auth-000001', creator, { humanKey: 'ghost-human' }))).toBe('HUMAN_NOT_FOUND');

    const t = await w.ok(mira.authority, grant(mira, 'auth-000001', creator));
    expect(t.events[0]).toMatchObject({ type: 'AuthorizationGranted', authorization: { grantor: mira.authority.publicKey, grantee: creator.publicKey, revokedAt: null, createdSignature: t.signature } });
    expect(await w.code(mira.authority, grant(mira, 'auth-000001', stranger))).toBe('ALREADY_EXISTS');
    expect(await w.chain.listAuthorizations(mira.humanKey)).toHaveLength(1);
    expect(await w.chain.listAuthorizations('fresh-human')).toEqual([]);

    // identity no longer verified -> the same wallet loses the power to authorize
    await w.ok(w.operator, { ix: 'registry.set_claim_state', args: { humanKey: mira.humanKey, identityStatus: 'DISPUTED', authority: mira.authority.publicKey } });
    expect(await w.code(mira.authority, grant(mira, 'auth-000002', creator))).toBe('UNAUTHORIZED');
    // ... and the outstanding grant cannot be used while the identity is disputed
    expect(await w.code(creator, authorized(mira, 'coinsalt001', 'auth-000001'))).toBe('AUTHORIZATION_INVALID');
  });
});

describe('authorized launches', () => {
  it('requires a live, matching TOKEN_ASSOCIATION grant', async () => {
    const { w, mira, creator, stranger } = await base();
    const other = await setupHuman(w, 'other-human', 'humanother1');
    const scopedMint = mintAddress(creator.publicKey, 'scopedsalt1');
    await w.ok(
      mira.authority,
      grant(mira, 'auth-assoc1', creator),
      grant(mira, 'auth-profil', creator, { scope: 'PROFILE_MANAGEMENT' }),
      grant(mira, 'auth-scoped', creator, { mint: scopedMint }),
    );
    await w.ok(other.authority, grant(other, 'auth-other1', creator));

    expect(await w.code(creator, authorized(mira, 'coinsalt001', null))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(creator, authorized(mira, 'coinsalt001', 'auth-missing'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(creator, authorized(mira, 'coinsalt001', 'auth-profil'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(creator, authorized(mira, 'coinsalt001', 'auth-other1'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(creator, authorized(mira, 'coinsalt001', 'auth-scoped'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(stranger, authorized(mira, 'coinsalt001', 'auth-assoc1'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(creator, coinPoolIx(mira.humanKey, 'coinsalt001', { authorizationId: 'auth-assoc1' }))).toBe('INVALID_CONFIG');
    expect(await w.chain.listPools()).toHaveLength(2);

    const t = await w.ok(creator, authorized(mira, 'coinsalt001', 'auth-assoc1'));
    const mint = mintAddress(creator.publicKey, 'coinsalt001');
    expect(t.events.map((e) => e.type)).toEqual(['PoolCreated', 'RelationshipChanged']);
    expect(t.events[1]).toMatchObject({ mint, previous: null, status: 'AUTHORIZED', authorizationId: 'auth-assoc1' });
    expect(await w.chain.getRelationship(mint)).toMatchObject({ status: 'AUTHORIZED', authorizationId: 'auth-assoc1', humanKey: mira.humanKey, version: 1 });

    await w.ok(creator, authorized(mira, 'scopedsalt1', 'auth-scoped'));
    expect((await w.chain.getRelationship(scopedMint))?.status).toBe('AUTHORIZED');
    expect(w.chain.audit()).toEqual([]);
  });

  it('a revoked association cannot be used and revokes dependent relationships', async () => {
    const { w, mira, creator, stranger } = await base();
    await w.ok(mira.authority, grant(mira, 'auth-assoc1', creator));
    await w.ok(creator, authorized(mira, 'coinsalt001', 'auth-assoc1'));
    const mint = mintAddress(creator.publicKey, 'coinsalt001');

    expect(await w.code(stranger, revoke(mira, 'auth-assoc1'))).toBe('UNAUTHORIZED');
    expect(await w.code(mira.authority, revoke(mira, 'auth-missing'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(mira.authority, { ix: 'registry.revoke_authorization', args: { humanKey: 'ghost-human', authorizationId: 'auth-assoc1' } })).toBe('HUMAN_NOT_FOUND');

    const t = await w.ok(mira.authority, revoke(mira, 'auth-assoc1'));
    expect(t.events).toEqual([
      { type: 'AuthorizationRevoked', authorizationId: 'auth-assoc1', humanKey: mira.humanKey, revokedBy: mira.authority.publicKey, revokedAt: nowSec(w) },
      { type: 'RelationshipChanged', mint, humanKey: mira.humanKey, previous: 'AUTHORIZED', status: 'REVOKED', authorizationId: 'auth-assoc1', setBy: mira.authority.publicKey },
    ]);
    expect(await w.chain.getAuthorization('auth-assoc1')).toMatchObject({ revokedAt: nowSec(w), revokedBy: mira.authority.publicKey });
    expect(await w.chain.getRelationship(mint)).toMatchObject({ status: 'REVOKED', version: 2 });

    expect(await w.code(mira.authority, revoke(mira, 'auth-assoc1'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(creator, authorized(mira, 'coinsalt002', 'auth-assoc1'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(mira.authority, setRel(mint, 'AUTHORIZED', 'auth-assoc1'))).toBe('AUTHORIZATION_INVALID');
    // history is immutable: the coin and its pool still exist and trade
    expect(await w.chain.getMint(mint)).not.toBeNull();
  });

  it('the grantee can renounce and the operator can revoke', async () => {
    const { w, mira, creator } = await base();
    await w.ok(mira.authority, grant(mira, 'auth-assoc1', creator), grant(mira, 'auth-assoc2', creator));
    expect((await w.ok(creator, revoke(mira, 'auth-assoc1'))).events[0]).toMatchObject({ type: 'AuthorizationRevoked', revokedBy: creator.publicKey });
    expect((await w.ok(w.operator, revoke(mira, 'auth-assoc2'))).events[0]).toMatchObject({ type: 'AuthorizationRevoked', revokedBy: w.operator.publicKey });
  });

  it('an expired authorization reads as EXPIRED and cannot be reused', async () => {
    const { w, mira, creator } = await base();
    await w.ok(mira.authority, grant(mira, 'auth-expiry', creator, { expiresAt: nowSec(w) + 60 }));
    await w.ok(creator, authorized(mira, 'coinsalt001', 'auth-expiry'));
    const mint = mintAddress(creator.publicKey, 'coinsalt001');
    expect((await w.chain.getRelationship(mint))?.status).toBe('AUTHORIZED');

    w.clock.t += 61_000;
    expect((await w.chain.getRelationship(mint))?.status).toBe('EXPIRED');
    expect(await w.code(creator, authorized(mira, 'coinsalt002', 'auth-expiry'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(mira.authority, setRel(mint, 'OFFICIAL_PARTNERSHIP', 'auth-expiry'))).toBe('AUTHORIZATION_INVALID');
    expect(await w.code(mira.authority, revoke(mira, 'auth-expiry'))).toBe('AUTHORIZATION_INVALID');

    // a fresh grant restores it
    await w.ok(mira.authority, grant(mira, 'auth-renew1', creator));
    const t = await w.ok(mira.authority, setRel(mint, 'AUTHORIZED', 'auth-renew1'));
    expect(t.events[0]).toMatchObject({ type: 'RelationshipChanged', previous: 'EXPIRED', status: 'AUTHORIZED', authorizationId: 'auth-renew1' });
    expect((await w.chain.getRelationship(mint))?.status).toBe('AUTHORIZED');
  });

  it('rotating the authority revokes everything the old authority granted', async () => {
    const { w, mira, creator } = await base();
    const next = await funded(w, 'next-authority');
    await w.ok(mira.authority, grant(mira, 'auth-assoc1', creator), grant(mira, 'auth-assoc2', creator, { scope: 'COLLABORATION' }));
    await w.ok(creator, authorized(mira, 'coinsalt001', 'auth-assoc1'));
    const mint = mintAddress(creator.publicKey, 'coinsalt001');

    // same authority, same status: nothing is revoked
    const same = await w.ok(w.operator, { ix: 'registry.set_claim_state', args: { humanKey: mira.humanKey, identityStatus: 'IDENTITY_VERIFIED', authority: mira.authority.publicKey } });
    expect(same.events.map((e) => e.type)).toEqual(['ClaimStateChanged']);

    const t = await w.ok(w.operator, { ix: 'registry.set_claim_state', args: { humanKey: mira.humanKey, identityStatus: 'IDENTITY_VERIFIED', authority: next.publicKey } });
    expect(t.events.map((e) => e.type)).toEqual(['ClaimStateChanged', 'AuthorizationRevoked', 'RelationshipChanged', 'AuthorizationRevoked']);
    expect(t.events[0]).toMatchObject({ authority: next.publicKey, version: 4 });
    expect((await w.chain.getRelationship(mint))?.status).toBe('REVOKED');
    expect((await w.chain.getAuthorization('auth-assoc2'))?.revokedBy).toBe(w.operator.publicKey);

    expect(await w.code(mira.authority, grant(mira, 'auth-assoc3', creator))).toBe('UNAUTHORIZED');
    expect(await w.code(creator, authorized(mira, 'coinsalt002', 'auth-assoc1'))).toBe('AUTHORIZATION_INVALID');
    await w.ok(next, grant(mira, 'auth-assoc3', creator));
    await w.ok(creator, authorized(mira, 'coinsalt002', 'auth-assoc3'));

    // clearing the authority revokes too
    const cleared = await w.ok(w.operator, { ix: 'registry.set_claim_state', args: { humanKey: mira.humanKey, identityStatus: 'DISPUTED', authority: null } });
    expect(cleared.events.map((e) => e.type)).toEqual(['ClaimStateChanged', 'AuthorizationRevoked', 'RelationshipChanged']);
    expect((await w.chain.getRelationship(mintAddress(creator.publicKey, 'coinsalt002')))?.status).toBe('REVOKED');
  });
});

describe('ecosystem registry: relationships', () => {
  it('rejects unauthorized official association', async () => {
    const { w, mira, creator, stranger } = await base();
    const coin = await setupCoin(w, mira, creator, 'coinsalt001');
    expect(await w.chain.getRelationship(coin.mint)).toMatchObject({ status: 'COMMUNITY_ASSOCIATED', authorizationId: null, setBy: creator.publicKey });
    await w.ok(mira.authority, grant(mira, 'auth-strang', stranger), grant(mira, 'auth-profil', creator, { scope: 'PROFILE_MANAGEMENT' }));

    for (const status of ['AUTHORIZED', 'OFFICIAL_PARTNERSHIP'] as const) {
      // the creator, a stranger and even the operator cannot make a coin official
      for (const signer of [creator, stranger, w.operator]) expect(await w.code(signer, setRel(coin.mint, status, 'auth-strang'))).toBe('UNAUTHORIZED');
      // the authority cannot either without a grant that covers the coin's creator
      expect(await w.code(mira.authority, setRel(coin.mint, status, null))).toBe('AUTHORIZATION_INVALID');
      expect(await w.code(mira.authority, setRel(coin.mint, status, 'auth-strang'))).toBe('AUTHORIZATION_INVALID');
      expect(await w.code(mira.authority, setRel(coin.mint, status, 'auth-profil'))).toBe('AUTHORIZATION_INVALID');
    }
    expect(await w.code(creator, setRel(coin.mint, 'REVOKED'))).toBe('UNAUTHORIZED');
    expect(await w.code(mira.authority, setRel(mira.mint, 'REVOKED'))).toBe('INVALID_MINT');
    expect(await w.code(mira.authority, setRel(stranger.publicKey, 'REVOKED'))).toBe('INVALID_MINT');
    expect((await w.chain.getRelationship(coin.mint))?.version).toBe(1);
    expect(await w.chain.getRelationship(mira.mint)).toBeNull();
  });

  it('lets the authority make a coin official with a valid grant, and authority/operator revoke it', async () => {
    const { w, mira, creator } = await base();
    const coin = await setupCoin(w, mira, creator, 'coinsalt001');
    await w.ok(mira.authority, grant(mira, 'auth-assoc1', creator, { mint: coin.mint }));

    const t = await w.ok(mira.authority, setRel(coin.mint, 'OFFICIAL_PARTNERSHIP', 'auth-assoc1'));
    expect(t.events).toEqual([
      { type: 'RelationshipChanged', mint: coin.mint, humanKey: mira.humanKey, previous: 'COMMUNITY_ASSOCIATED', status: 'OFFICIAL_PARTNERSHIP', authorizationId: 'auth-assoc1', setBy: mira.authority.publicKey },
    ]);
    expect(await w.chain.getRelationship(coin.mint)).toMatchObject({ status: 'OFFICIAL_PARTNERSHIP', version: 2 });

    await w.ok(w.operator, setRel(coin.mint, 'REVOKED'));
    expect(await w.chain.getRelationship(coin.mint)).toMatchObject({ status: 'REVOKED', authorizationId: null, setBy: w.operator.publicKey, version: 3 });
    await w.ok(mira.authority, setRel(coin.mint, 'COMMUNITY_ASSOCIATED'));
    expect((await w.chain.getRelationship(coin.mint))?.status).toBe('COMMUNITY_ASSOCIATED');
  });
});

describe('ecosystem registry: collaborations', () => {
  it('propose -> approve -> revoke with authority checks', async () => {
    const { w, mira, stranger } = await base();
    const kofi = await setupHuman(w, 'kofi-mensah', 'humankofi01');
    const propose = (collabId: string, a = mira.humanKey, b = kofi.humanKey): Instruction => ({ ix: 'ecosystem.propose_collaboration', args: { collabId, humanKeyA: a, humanKeyB: b, termsHash: 'terms' } });
    const approve: Instruction = { ix: 'ecosystem.approve_collaboration', args: { collabId: 'collab-001' } };
    const revokeC: Instruction = { ix: 'ecosystem.revoke_collaboration', args: { collabId: 'collab-001' } };

    expect(await w.code(stranger, propose('collab-001'))).toBe('UNAUTHORIZED');
    expect(await w.code(kofi.authority, propose('collab-001'))).toBe('UNAUTHORIZED');
    expect(await w.code(mira.authority, propose('collab-001', mira.humanKey, mira.humanKey))).toBe('INVALID_CONFIG');
    expect(await w.code(mira.authority, propose('collab-001', mira.humanKey, 'ghost-human'))).toBe('HUMAN_NOT_FOUND');
    expect(await w.code(mira.authority, approve)).toBe('INVALID_CONFIG');

    await w.ok(mira.authority, propose('collab-001'));
    expect(await w.code(mira.authority, propose('collab-001'))).toBe('ALREADY_EXISTS');
    expect(await w.code(mira.authority, approve)).toBe('UNAUTHORIZED');
    expect(await w.code(stranger, revokeC)).toBe('UNAUTHORIZED');

    const t = await w.ok(kofi.authority, approve);
    expect(t.events[0]).toMatchObject({ type: 'CollaborationChanged', collaboration: { status: 'ACTIVE', proposedBy: mira.authority.publicKey, approvedBy: kofi.authority.publicKey } });
    expect(await w.code(kofi.authority, approve)).toBe('INVALID_CONFIG');

    await w.ok(mira.authority, revokeC);
    expect(await w.chain.getCollaboration('collab-001')).toMatchObject({ status: 'REVOKED', revokedBy: mira.authority.publicKey });
    expect(await w.code(w.operator, revokeC)).toBe('INVALID_CONFIG');
    expect(await w.chain.getCollaboration('collab-xyz')).toBeNull();

    await w.ok(mira.authority, propose('collab-002'));
    await w.ok(w.operator, { ix: 'ecosystem.revoke_collaboration', args: { collabId: 'collab-002' } });
    expect((await w.chain.getCollaboration('collab-002'))?.status).toBe('REVOKED');
  });
});
