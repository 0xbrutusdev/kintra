'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { EyeOff, Flag, Inbox, PauseCircle, PlayCircle, RotateCcw, Search, ShieldOff } from 'lucide-react';
import { zPubkey, type CoinSummary, type ReportView } from '@kintra/shared';
import { api, useApi } from '@/lib/api';
import { shortKey, timeAgo } from '@/lib/format';
import { HumanChip, IdentityBadge, MarketStatusBadge, RelationshipBadge, TokenGlyph } from '@/components/domain';
import { useDebounced } from '@/components/launch/human-search';
import { Badge, Button, Callout, CopyKey, Empty, ErrorState, Segmented, Skeleton, type Tone } from '@/components/ui';
import { ReasonDialog } from './reason-dialog';

// ---------- reports ----------

const REPORT_FILTERS = ['OPEN', 'RESOLVED', 'DISMISSED'] as const;
const REPORT_TONE: Record<ReportView['status'], Tone> = { OPEN: 'warn', RESOLVED: 'up', DISMISSED: 'neutral' };

export function ReportsPanel({ onModerate }: { onModerate: (mint: string) => void }) {
  const [filter, setFilter] = useState<(typeof REPORT_FILTERS)[number]>('OPEN');
  const q = useApi('adminListReports', { query: { status: filter } }, { refetchInterval: 20_000 });
  return (
    <div className="space-y-4">
      <Segmented label="Report status filter" size="sm" value={filter} onChange={setFilter} options={REPORT_FILTERS.map((f) => ({ value: f, label: f.toLowerCase() }))} />
      {q.isLoading ? <Skeleton className="h-40" /> : q.isError ? <div className="panel"><ErrorState error={q.error} retry={() => void q.refetch()} /></div>
        : q.data!.length === 0 ? <div className="panel"><Empty title={`No ${filter.toLowerCase()} reports`} icon={<Inbox />} /></div>
        : <ul className="space-y-3">{q.data!.map((r) => <ReportRow key={r.id} report={r} onModerate={onModerate} />)}</ul>}
    </div>
  );
}

function ReportRow({ report, onModerate }: { report: ReportView; onModerate: (mint: string) => void }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<'RESOLVED' | 'DISMISSED' | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <li className="panel p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="info">{report.type.replaceAll('_', ' ').toLowerCase()}</Badge>
            <Badge tone={REPORT_TONE[report.status]}>{report.status.toLowerCase()}</Badge>
            <span className="text-[11px] text-subtle">{timeAgo(report.createdAt)} · id <span className="num">{report.id}</span></span>
          </div>
          <p className="flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
            reporter {report.reporterWallet ? <CopyKey value={report.reporterWallet} /> : 'anonymous'}
            {report.humanSlug && <Link className="text-iris-strong hover:underline" href={`/humans/${report.humanSlug}`}>human: {report.humanSlug}</Link>}
            {report.mint && <Link className="text-iris-strong hover:underline" href={`/coins/${report.mint}`}>coin: {shortKey(report.mint)}</Link>}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {report.mint && <Button size="sm" onClick={() => onModerate(report.mint!)}>Moderate coin</Button>}
          {report.status === 'OPEN' && (
            <>
              <Button size="sm" variant="primary" onClick={() => setMode('RESOLVED')}>Resolve</Button>
              <Button size="sm" variant="ghost" onClick={() => setMode('DISMISSED')}>Dismiss</Button>
            </>
          )}
        </div>
      </div>
      <p className="mt-3 whitespace-pre-wrap text-[12.5px] leading-relaxed text-silver">{report.details}</p>
      {report.resolution && <p className="mt-2 text-[12px] text-muted"><span className="text-subtle">Resolution:</span> {report.resolution}</p>}
      {done && <Callout tone="iris" className="mt-3">{done}</Callout>}

      <ReasonDialog
        open={!!mode}
        onOpenChange={(o) => { if (!o) setMode(null); }}
        title={mode === 'DISMISSED' ? 'Dismiss report' : 'Resolve report'}
        actionLabel={mode === 'DISMISSED' ? 'Dismiss report' : 'Resolve report'}
        reasonLabel="Resolution (recorded and shown to the reporter)"
        consequences={mode === 'DISMISSED' ? 'The report is closed without action.' : 'The report is closed as resolved. Take any moderation action separately — resolving does not change the coin or profile.'}
        subject={<span>{report.type.replaceAll('_', ' ').toLowerCase()} · {report.details.slice(0, 120)}{report.details.length > 120 ? '…' : ''}</span>}
        onSubmit={async (resolution) => {
          const r = await api('adminResolveReport', { params: { id: report.id }, body: { status: mode!, resolution } });
          await Promise.all([qc.invalidateQueries({ queryKey: ['adminListReports'] }), qc.invalidateQueries({ queryKey: ['adminListActions'] })]);
          setDone(`Report ${r.status.toLowerCase()}.`);
        }}
      />
    </li>
  );
}

// ---------- moderation ----------

type ModAction = 'FLAG' | 'HIDE' | 'RESTORE' | 'REVOKE_RELATIONSHIP' | 'PAUSE_MARKET' | 'RESUME_MARKET';
const MOD: Record<ModAction, { label: string; icon: ReactNode; danger?: boolean; consequences: string; enabled: (c: CoinSummary) => boolean }> = {
  FLAG: { label: 'Flag', icon: <Flag className="size-3" />, consequences: 'Shows a caution flag on the coin everywhere. Trading continues.', enabled: (c) => c.moderation === 'VISIBLE' },
  HIDE: { label: 'Hide', icon: <EyeOff className="size-3" />, danger: true, consequences: 'Removes the coin from discovery and search. Its on-chain market still exists; holders can still sell via direct link.', enabled: (c) => c.moderation !== 'HIDDEN' },
  RESTORE: { label: 'Restore', icon: <RotateCcw className="size-3" />, consequences: 'Returns the coin to normal visibility.', enabled: (c) => c.moderation !== 'VISIBLE' },
  REVOKE_RELATIONSHIP: { label: 'Revoke relationship', icon: <ShieldOff className="size-3" />, danger: true, consequences: 'Sets the coin relationship to REVOKED on-chain (e.g. unauthorized association or impersonation). History is preserved.', enabled: (c) => c.relationship.status !== 'REVOKED' },
  PAUSE_MARKET: { label: 'Pause market', icon: <PauseCircle className="size-3" />, danger: true, consequences: 'Pauses trading in this coin pool on-chain until resumed. Use for incidents only.', enabled: (c) => c.market.status !== 'PAUSED' },
  RESUME_MARKET: { label: 'Resume market', icon: <PlayCircle className="size-3" />, consequences: 'Resumes trading in this coin pool.', enabled: (c) => c.market.status === 'PAUSED' },
};

export function ModerationPanel({ mint, setMint }: { mint: string | null; setMint: (m: string | null) => void }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 250);
  const isMint = zPubkey.safeParse(dq).success;
  const search = useApi('search', { query: { q: dq } }, { enabled: dq.length > 0 && !isMint });
  const coin = useApi('getCoin', { params: { mint: mint ?? '' } }, { enabled: !!mint });
  const qc = useQueryClient();
  const [action, setAction] = useState<ModAction | null>(null);
  const [result, setResult] = useState<CoinSummary | null>(null);

  return (
    <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
      <div className="panel p-4">
        <label htmlFor="mod-search" className="label">Look up a coin</label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" aria-hidden />
          <input id="mod-search" className="input pl-8" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Symbol, name or mint address" autoComplete="off" />
        </div>
        {isMint && <Button size="sm" className="mt-2" onClick={() => { setMint(dq); setResult(null); }}>Open {shortKey(dq)}</Button>}
        <ul className="mt-3 space-y-1" aria-label="Coin results">
          {search.isFetching && <li><Skeleton className="h-9" /></li>}
          {search.data?.coins.map((c) => (
            <li key={c.mint}>
              <button type="button" onClick={() => { setMint(c.mint); setResult(null); }} aria-pressed={mint === c.mint}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-surface-2 aria-pressed:bg-surface-3">
                <TokenGlyph seed={c.imageSeed} symbol={c.symbol} size={22} />
                <span className="min-w-0 flex-1"><span className="block truncate text-[12.5px]">{c.name}</span><span className="num text-[10.5px] text-subtle">{c.symbol} · {c.humanName}</span></span>
              </button>
            </li>
          ))}
          {search.data && search.data.coins.length === 0 && <li className="text-xs text-muted">No coins match.</li>}
        </ul>
      </div>

      <div className="panel p-4">
        {!mint ? <Empty title="Select a coin to moderate" icon={<Search />}>Moderation actions require a reason and are written to the audit log.</Empty>
          : coin.isLoading ? <Skeleton className="h-40" />
          : coin.isError ? <ErrorState error={coin.error} retry={() => void coin.refetch()} />
          : (() => {
            const c = result && result.mint === mint ? result : coin.data!;
            return (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-3">
                  <TokenGlyph seed={c.imageSeed} symbol={c.symbol} size={44} />
                  <div className="min-w-0">
                    <Link href={`/coins/${c.mint}`} className="text-[15px] font-semibold hover:text-iris-strong">{c.name}</Link>
                    <p className="num text-[11px] text-subtle">{c.symbol} · <CopyKey value={c.mint} /></p>
                  </div>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <Badge tone={c.moderation === 'VISIBLE' ? 'neutral' : c.moderation === 'FLAGGED' ? 'warn' : 'down'}>{c.moderation.toLowerCase()}</Badge>
                    <MarketStatusBadge status={c.market.status} />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                  <HumanChip human={c.human} size={20} /> <IdentityBadge status={c.human.identityStatus} /> <RelationshipBadge relationship={c.relationship} />
                  <span>· creator <CopyKey value={c.creatorWallet} /></span>
                </div>
                {result && result.mint === mint && <Callout tone="iris">Action recorded. Coin now: {c.moderation.toLowerCase()}, relationship {c.relationship.status.replaceAll('_', ' ').toLowerCase()}, market {c.market.status.toLowerCase()}.</Callout>}
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {(Object.keys(MOD) as ModAction[]).map((a) => {
                    const m = MOD[a];
                    const on = m.enabled(c);
                    return (
                      <div key={a} className="rounded-md border border-line p-3">
                        <Button size="sm" variant={m.danger ? 'danger' : 'secondary'} disabled={!on} onClick={() => setAction(a)}>{m.icon}{m.label}</Button>
                        <p className="mt-1.5 text-[11px] leading-relaxed text-muted">{m.consequences}</p>
                        {!on && <p className="mt-1 text-[10.5px] text-subtle">Not applicable in the current state.</p>}
                      </div>
                    );
                  })}
                </div>
                <ReasonDialog
                  open={!!action}
                  onOpenChange={(o) => { if (!o) setAction(null); }}
                  title={action ? `${MOD[action].label} · ${c.symbol}` : ''}
                  actionLabel={action ? MOD[action].label : ''}
                  danger={action ? MOD[action].danger : false}
                  consequences={action ? MOD[action].consequences : undefined}
                  subject={<span>{c.name} ({c.symbol}) linked to {c.human.displayName}</span>}
                  onSubmit={async (reason, idempotencyKey) => {
                    const updated = await api('adminModerateCoin', { params: { mint: c.mint }, body: { action: action!, reason }, idempotencyKey });
                    setResult(updated);
                    await Promise.all([
                      qc.invalidateQueries({ queryKey: ['getCoin'] }),
                      qc.invalidateQueries({ queryKey: ['listCoins'] }),
                      qc.invalidateQueries({ queryKey: ['adminListActions'] }),
                    ]);
                  }}
                />
              </div>
            );
          })()}
      </div>
    </div>
  );
}
