'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ExternalLink, KeyRound, Plus, ShieldOff, Sparkles } from 'lucide-react';
import { zPubkey, type AuthorizationScope, type AuthorizationView, type CoinSummary, type HumanDetail, type HumanSummary, type Studio } from '@kintra/shared';
import { api, useApi } from '@/lib/api';
import { dateOnly, shortKey } from '@/lib/format';
import { Avatar, CoinChip, IdentityBadge, MarketStatusBadge, RelationshipBadge } from '@/components/domain';
import { Badge, Button, Callout, CopyKey, cx, Empty, ErrorState, Modal, Skeleton } from '@/components/ui';
import { AuthStatusBadge, ConfirmDialog, NoticeBox, SCOPE_COPY, Section, usePreparedAction } from './shared';

const SCOPES = Object.keys(SCOPE_COPY) as AuthorizationScope[];

export function HumansPanel({ studio }: { studio: Studio }) {
  if (studio.humans.length === 0) {
    return (
      <div className="panel">
        <Empty title="You are not the verified authority for any human" icon={<KeyRound />}
          action={<Link href="/humans" className="text-xs text-iris-strong hover:underline">Find your profile and submit a claim</Link>}>
          Profile tools appear here after a claim is approved. Track your claims under “My claims”.
        </Empty>
      </div>
    );
  }
  return <div className="space-y-6">{studio.humans.map((h) => <HumanBlock key={h.slug} summary={h} studio={studio} />)}</div>;
}

function HumanBlock({ summary, studio }: { summary: HumanSummary; studio: Studio }) {
  const detail = useApi('getHuman', { params: { slug: summary.slug } });
  const granted = studio.authorizationsGranted.filter((a) => a.humanSlug === summary.slug);
  const action = usePreparedAction();
  const [prefill, setPrefill] = useState<Partial<AuthForm> | null>(null);

  return (
    <div className="space-y-4">
      <div className="panel flex flex-wrap items-center gap-4 p-4">
        <Avatar seed={summary.avatarSeed} name={summary.displayName} size={52} ring />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="display text-2xl">{summary.displayName}</h3>
            {summary.symbol && <span className="num text-xs text-subtle">{summary.symbol}</span>}
            {summary.market && <MarketStatusBadge status={summary.market.status} />}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted">
            <span>Profile claim state</span>
            <IdentityBadge status={summary.identityStatus} />
            {detail.data?.verifiedAt && <span>· verified {dateOnly(detail.data.verifiedAt)}</span>}
            {detail.data?.authority && <span className="flex items-center gap-1">· authority <CopyKey value={detail.data.authority} /></span>}
          </div>
          <p className="mt-1 text-[11px] text-subtle">Verification proves who controls this profile. It does not endorse any coin; each coin carries its own relationship label.</p>
        </div>
        <div className="flex flex-col items-end gap-1.5 text-xs">
          <Link href={`/humans/${summary.slug}`} className="inline-flex items-center gap-1 text-iris-strong hover:underline">Public profile <ExternalLink className="size-3" aria-hidden /></Link>
          <Link href="/rewards" className="text-muted hover:text-fg">Human-vault rewards →</Link>
        </div>
      </div>

      <NoticeBox notice={action.notice} onDismiss={() => action.setNotice(null)} />

      <AuthorizationsSection human={summary} detail={detail.data} granted={granted} action={action} prefill={prefill} clearPrefill={() => setPrefill(null)} />

      <Section title="Linked tokens" description="Community coins linked to this profile. You can upgrade a coin to an official partnership (backed by a live authorization) or revoke its relationship. Changes are on-chain and keep their history.">
        {detail.isLoading ? <Skeleton className="h-24" /> : detail.isError ? <ErrorState error={detail.error} retry={() => void detail.refetch()} /> : (
          <LinkedTokens detail={detail.data!} granted={granted} action={action}
            onNeedAuthorization={(coin) => setPrefill({ grantee: coin.creatorWallet, scope: 'TOKEN_ASSOCIATION', mint: coin.mint })} />
        )}
      </Section>
    </div>
  );
}

// ---------- authorizations ----------

interface AuthForm { grantee: string; scope: AuthorizationScope; mint: string; expires: string }

function AuthorizationsSection({ human, detail, granted, action, prefill, clearPrefill }: {
  human: HumanSummary; detail: HumanDetail | undefined; granted: AuthorizationView[]; action: ReturnType<typeof usePreparedAction>;
  prefill: Partial<AuthForm> | null; clearPrefill: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [revoke, setRevoke] = useState<AuthorizationView | null>(null);
  const formOpen = open || !!prefill;
  const sorted = [...granted].sort((a, b) => (a.status === 'ACTIVE' ? -1 : 1) - (b.status === 'ACTIVE' ? -1 : 1) || b.createdAt.localeCompare(a.createdAt));

  return (
    <Section
      title="Authorizations"
      description="Scoped, revocable grants from this profile to another wallet. Each grant names one allowed action, optionally one token, and an optional expiry."
      action={!formOpen && <Button size="sm" variant="primary" onClick={() => setOpen(true)}><Plus className="size-3.5" aria-hidden /> New authorization</Button>}
    >
      {formOpen && (
        <CreateAuthorization
          key={JSON.stringify(prefill)}
          human={human}
          coins={detail?.linkedCoins ?? []}
          initial={prefill ?? {}}
          busy={action.busy === `auth:${human.slug}`}
          onCancel={() => { setOpen(false); clearPrefill(); }}
          onSubmit={async (f) => {
            const expiresAt = f.expires ? new Date(`${f.expires}T23:59:59`).toISOString() : null;
            const out = await action.run(`auth:${human.slug}`, {
              title: `Grant ${SCOPE_COPY[f.scope].label.toLowerCase()} authorization`,
              description: `On behalf of ${human.displayName}. Only the verified authority can sign this.`,
              prepare: async () => (await api('createAuthorization', { params: { slug: human.slug }, body: { grantee: f.grantee, scope: f.scope, mint: f.mint || null, expiresAt } })).unsigned,
              review: (
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
                  <dt className="text-subtle">Human</dt><dd>{human.displayName}</dd>
                  <dt className="text-subtle">Grantee</dt><dd className="num break-all">{f.grantee}</dd>
                  <dt className="text-subtle">Scope</dt><dd>{SCOPE_COPY[f.scope].label}</dd>
                  <dt className="text-subtle">Token</dt><dd>{f.mint ? (detail?.linkedCoins.find((c) => c.mint === f.mint)?.symbol ?? shortKey(f.mint)) : 'Any token'}</dd>
                  <dt className="text-subtle">Expires</dt><dd>{expiresAt ? dateOnly(expiresAt) : 'No expiry (revocable at any time)'}</dd>
                </dl>
              ),
              success: 'Authorization granted',
            });
            if (out?.status === 'CONFIRMED') { setOpen(false); clearPrefill(); }
          }}
        />
      )}

      {sorted.length === 0 ? <p className="text-xs text-muted">No authorizations granted yet.</p> : (
        <div className="-mx-4 overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>Grantee</th><th>Scope</th><th>Token</th><th>Expires</th><th>Status</th><th>Created</th><th className="r"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {sorted.map((a) => (
                <tr key={a.id}>
                  <td><CopyKey value={a.grantee} /></td>
                  <td className="text-[12px]">{SCOPE_COPY[a.scope].label}</td>
                  <td className="text-[12px]">{a.mint ? <span className="num">{a.mintSymbol ?? shortKey(a.mint)}</span> : <span className="text-muted">Any token</span>}</td>
                  <td className="text-[12px] text-muted">{a.expiresAt ? dateOnly(a.expiresAt) : 'Never'}</td>
                  <td><AuthStatusBadge status={a.status} />{a.revokedAt && <span className="ml-1 text-[10.5px] text-subtle">{dateOnly(a.revokedAt)}</span>}</td>
                  <td className="text-[11px] text-muted"><span title={a.createdSignature}>{dateOnly(a.createdAt)}</span></td>
                  <td className="r">
                    {a.status === 'ACTIVE' && (
                      <Button size="sm" variant="danger" onClick={() => setRevoke(a)} loading={action.busy === `revoke:${a.id}`}>
                        <ShieldOff className="size-3" aria-hidden /> Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={!!revoke}
        onOpenChange={(o) => { if (!o) setRevoke(null); }}
        title="Revoke this authorization?"
        confirmLabel="Continue to signing"
        busy={!!revoke && action.busy === `revoke:${revoke.id}`}
        onConfirm={async () => {
          const a = revoke!;
          setRevoke(null);
          await action.run(`revoke:${a.id}`, {
            title: 'Revoke authorization',
            prepare: async () => (await api('revokeAuthorization', { params: { slug: human.slug, id: a.id } })).unsigned,
            review: <p className="text-[12px] text-muted">Revoking {SCOPE_COPY[a.scope].label.toLowerCase()} for <span className="num">{shortKey(a.grantee, 6)}</span>{a.mint ? ` on ${a.mintSymbol ?? shortKey(a.mint)}` : ''}.</p>,
            success: 'Authorization revoked',
            successBody: 'Confirmed on-chain. It can no longer be used; coins that relied on it no longer show as official.',
          });
        }}
      >
        {revoke && (
          <>
            <p>
              <span className="font-medium text-fg">{SCOPE_COPY[revoke.scope].label}</span> for <span className="num">{shortKey(revoke.grantee, 6)}</span>
              {revoke.mint ? <> on <span className="num">{revoke.mintSymbol ?? shortKey(revoke.mint)}</span></> : ' (any token)'}.
            </p>
            <ul className="list-disc space-y-1.5 pl-5 text-[12.5px]">
              <li><span className="text-fg">Stops future use.</span> Once confirmed, the grantee can no longer act under this authorization, and relationship labels that depend on it stop being shown as official.</li>
              <li><span className="text-fg">History stays on-chain.</span> Transactions already made under it are immutable and remain visible in the public authorization history.</li>
              <li><span className="text-fg">Fee entitlements are not changed by this action.</span> What happens to accrued and future fee shares is governed by each pool&apos;s published distribution configuration (see <Link className="text-iris-strong hover:underline" href="/rewards">Rewards</Link>), not by this button.</li>
            </ul>
            <p className="text-[11.5px] text-subtle">Revocation is irreversible; to restore access you would grant a new authorization.</p>
          </>
        )}
      </ConfirmDialog>
    </Section>
  );
}

function CreateAuthorization({ human, coins, initial, busy, onCancel, onSubmit }: {
  human: HumanSummary; coins: CoinSummary[]; initial: Partial<AuthForm>; busy: boolean; onCancel: () => void; onSubmit: (f: AuthForm) => void;
}) {
  const [f, setF] = useState<AuthForm>({ grantee: '', scope: 'TOKEN_ASSOCIATION', mint: '', expires: '', ...initial });
  const [errors, setErrors] = useState<Partial<Record<keyof AuthForm, string>>>({});
  const id = (k: string) => `auth-${human.slug}-${k}`;
  const today = new Date().toISOString().slice(0, 10);

  const submit = () => {
    const e: Partial<Record<keyof AuthForm, string>> = {};
    if (!zPubkey.safeParse(f.grantee.trim()).success) e.grantee = 'Enter a valid base58 wallet address.';
    if (f.expires && f.expires <= today) e.expires = 'Expiry must be a future date.';
    setErrors(e);
    const first = (Object.keys(e) as (keyof AuthForm)[])[0];
    if (first) { document.getElementById(id(first))?.focus(); return; }
    onSubmit({ ...f, grantee: f.grantee.trim() });
  };

  return (
    <form className="mb-5 grid gap-4 rounded-md border border-line bg-surface-2 p-4 sm:grid-cols-2" onSubmit={(ev) => { ev.preventDefault(); submit(); }} noValidate>
      <div className="sm:col-span-2">
        <label className="label" htmlFor={id('grantee')}>Grantee wallet</label>
        <input id={id('grantee')} className="input num" value={f.grantee} onChange={(e) => setF({ ...f, grantee: e.target.value })} placeholder="Base58 public key" spellCheck={false}
          aria-invalid={errors.grantee ? true : undefined} aria-describedby={errors.grantee ? `${id('grantee')}-err` : undefined} />
        {errors.grantee && <p id={`${id('grantee')}-err`} role="alert" className="mt-1.5 text-[11px] text-down">{errors.grantee}</p>}
      </div>
      <div>
        <label className="label" htmlFor={id('scope')}>Allowed action (scope)</label>
        <select id={id('scope')} className="input" value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value as AuthorizationScope })} aria-describedby={`${id('scope')}-hint`}>
          {SCOPES.map((s) => <option key={s} value={s}>{SCOPE_COPY[s].label}</option>)}
        </select>
        <p id={`${id('scope')}-hint`} className="mt-1.5 text-[11px] text-subtle">{SCOPE_COPY[f.scope].help}</p>
      </div>
      <div>
        <label className="label" htmlFor={id('mint')}>Token scope</label>
        <select id={id('mint')} className="input" value={f.mint} onChange={(e) => setF({ ...f, mint: e.target.value })} aria-describedby={`${id('mint')}-hint`}>
          <option value="">Any token</option>
          {coins.map((c) => <option key={c.mint} value={c.mint}>{c.symbol} · {c.name}</option>)}
        </select>
        <p id={`${id('mint')}-hint`} className="mt-1.5 text-[11px] text-subtle">Narrow the grant to one of {human.displayName}&apos;s coins, or allow any token.</p>
      </div>
      <div>
        <label className="label" htmlFor={id('expires')}>Expiry date <span className="text-subtle">(optional)</span></label>
        <input id={id('expires')} type="date" min={today} className="input" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })}
          aria-invalid={errors.expires ? true : undefined} aria-describedby={errors.expires ? `${id('expires')}-err` : `${id('expires')}-hint`} />
        {errors.expires ? <p id={`${id('expires')}-err`} role="alert" className="mt-1.5 text-[11px] text-down">{errors.expires}</p>
          : <p id={`${id('expires')}-hint`} className="mt-1.5 text-[11px] text-subtle">Ends at 23:59 local time. Leave empty for no expiry.</p>}
      </div>
      <div className="flex items-end justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" loading={busy}>Review & sign</Button>
      </div>
    </form>
  );
}

// ---------- linked tokens ----------

function LinkedTokens({ detail, granted, action, onNeedAuthorization }: {
  detail: HumanDetail; granted: AuthorizationView[]; action: ReturnType<typeof usePreparedAction>; onNeedAuthorization: (c: CoinSummary) => void;
}) {
  const [upgrade, setUpgrade] = useState<CoinSummary | null>(null);
  const [revoke, setRevoke] = useState<CoinSummary | null>(null);
  const [changed, setChanged] = useState<string | null>(null);

  if (detail.linkedCoins.length === 0) return <p className="text-xs text-muted">No coins are linked to this profile yet.</p>;

  const setRel = async (coin: CoinSummary, status: 'AUTHORIZED' | 'OFFICIAL_PARTNERSHIP' | 'REVOKED', authorizationId: string | null) => {
    const out = await action.run(`rel:${coin.mint}`, {
      title: status === 'REVOKED' ? `Revoke relationship · ${coin.symbol}` : `Set ${coin.symbol} to ${status === 'OFFICIAL_PARTNERSHIP' ? 'official partnership' : 'authorized'}`,
      prepare: async () => (await api('setRelationship', { params: { slug: detail.slug }, body: { mint: coin.mint, status, authorizationId } })).unsigned,
      review: (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
          <span>{coin.name}</span> <span>from</span> <RelationshipBadge relationship={coin.relationship} explain={false} /> <span>to</span>
          <span className="font-medium text-fg">{status.replace('_', ' ').toLowerCase()}</span>
          {authorizationId && <span className="num text-[10.5px]">(authorization {authorizationId})</span>}
        </div>
      ),
      success: 'Relationship updated',
      successBody: `Confirmed on-chain. ${coin.symbol}'s label below is re-read from the indexer.`,
    });
    if (out?.status === 'CONFIRMED') setChanged(coin.mint);
  };

  return (
    <>
      <ul className="divide-y divide-line">
        {detail.linkedCoins.map((c) => {
          const official = c.relationship.official;
          return (
            <li key={c.mint} className={cx('flex flex-wrap items-center gap-3 py-3', changed === c.mint && 'rounded-md bg-iris-wash px-2')}>
              <CoinChip mint={c.mint} symbol={c.symbol} name={c.name} imageSeed={c.imageSeed} size={30} className="min-w-40 flex-1" />
              <div className="flex flex-col gap-1">
                <RelationshipBadge relationship={c.relationship} />
                <span className="text-[10.5px] text-subtle">creator {shortKey(c.creatorWallet)}{c.moderation !== 'VISIBLE' && ` · ${c.moderation.toLowerCase()}`}</span>
              </div>
              <div className="ml-auto flex gap-2">
                {c.relationship.status !== 'OFFICIAL_PARTNERSHIP' && c.relationship.status !== 'REVOKED' && (
                  <Button size="sm" onClick={() => setUpgrade(c)} loading={action.busy === `rel:${c.mint}`}><Sparkles className="size-3" aria-hidden /> Official partnership</Button>
                )}
                {c.relationship.status !== 'REVOKED' && (
                  <Button size="sm" variant="danger" onClick={() => setRevoke(c)} disabled={action.busy === `rel:${c.mint}`}>Revoke relationship</Button>
                )}
              </div>
              {changed === c.mint && <p className="w-full text-[11px] text-iris-strong" aria-live="polite">Updated status: {official ? 'official (backed by a live authorization)' : c.relationship.status.replace('_', ' ').toLowerCase()}.</p>}
            </li>
          );
        })}
      </ul>

      {upgrade && <UpgradeDialog coin={upgrade} granted={granted} onClose={() => setUpgrade(null)}
        onNeedAuthorization={() => { onNeedAuthorization(upgrade); setUpgrade(null); }}
        onConfirm={(authId) => { const c = upgrade; setUpgrade(null); void setRel(c, 'OFFICIAL_PARTNERSHIP', authId); }} />}

      <ConfirmDialog open={!!revoke} onOpenChange={(o) => { if (!o) setRevoke(null); }} title={`Revoke ${revoke?.symbol ?? ''} relationship?`} confirmLabel="Continue to signing"
        onConfirm={() => { const c = revoke!; setRevoke(null); void setRel(c, 'REVOKED', null); }}>
        <p>The coin will be publicly labelled <span className="font-medium text-fg">Authorization revoked</span>. Its market keeps trading; this changes only the relationship to {detail.displayName}.</p>
        <p className="text-[12.5px]">The previous relationship stays in the coin&apos;s on-chain history. Fee entitlements follow the pool&apos;s published distribution configuration and are not changed by this label.</p>
      </ConfirmDialog>
    </>
  );
}

function UpgradeDialog({ coin, granted, onClose, onConfirm, onNeedAuthorization }: {
  coin: CoinSummary; granted: AuthorizationView[]; onClose: () => void; onConfirm: (authorizationId: string) => void; onNeedAuthorization: () => void;
}) {
  const now = Date.now();
  const eligible = granted.filter((a) => a.status === 'ACTIVE' && a.scope === 'TOKEN_ASSOCIATION' && (!a.expiresAt || Date.parse(a.expiresAt) > now) && (a.mint === null || a.mint === coin.mint))
    .sort((a, b) => Number(b.grantee === coin.creatorWallet) - Number(a.grantee === coin.creatorWallet));
  const [authId, setAuthId] = useState(eligible[0]?.id ?? '');
  return (
    <Modal open onOpenChange={(o) => { if (!o) onClose(); }} title={`Make ${coin.symbol} an official partnership`} description="An official label must be backed by a live, scoped authorization.">
      {eligible.length === 0 ? (
        <div className="space-y-3">
          <Callout tone="warn" title="No eligible authorization">You have no live TOKEN_ASSOCIATION authorization covering {coin.symbol}. Grant one to the coin creator first.</Callout>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="primary" onClick={onNeedAuthorization}>Create authorization for creator</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <label htmlFor="upgrade-auth" className="label">Backing authorization</label>
            <select id="upgrade-auth" className="input" value={authId} onChange={(e) => setAuthId(e.target.value)}>
              {eligible.map((a) => (
                <option key={a.id} value={a.id}>{a.id} · grantee {shortKey(a.grantee)}{a.grantee === coin.creatorWallet ? ' (creator)' : ''} · {a.mint ? coin.symbol : 'any token'}{a.expiresAt ? ` · expires ${dateOnly(a.expiresAt)}` : ''}</option>
              ))}
            </select>
            <p className="mt-1.5 text-[11px] text-subtle">If this authorization is later revoked or expires, the coin stops showing as official.</p>
          </div>
          <div className="flex items-center gap-2 text-[12px] text-muted">
            Current label: <RelationshipBadge relationship={coin.relationship} explain={false} />
            {coin.relationship.status === 'AUTHORIZED' && <Badge tone="neutral">upgrade</Badge>}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={!authId} onClick={() => onConfirm(authId)}>Continue to signing</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
