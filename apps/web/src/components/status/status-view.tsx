'use client';

import { useState, type ReactNode } from 'react';
import {
  Activity, CheckCircle2, CircleAlert, Database, FlaskConical, Gauge, OctagonAlert, Radio, Receipt, Server, Timer,
} from 'lucide-react';
import { channels, classifyFailure, FAILURE_CLASSES, METRICS, type OpsStatus, type WsEventOf } from '@kintra/shared';
import { useApiMeta } from '@/lib/api';
import { useChannel, useRealtime } from '@/lib/realtime';
import { dateTime, timeAgo } from '@/lib/format';
import { Freshness, Metric, SimulatedTag } from '@/components/domain';
import { Badge, Callout, cx, ErrorState, InfoPopover, PageHeader, Skeleton } from '@/components/ui';
import { ReconciliationPanel } from '@/components/rewards/reconciliation';
import { Readiness } from './readiness';

/** Spec 03 §4: proposed quote p95 target. */
const QUOTE_P95_TARGET_MS = 1_500;
/** Indexer lag thresholds, in unprocessed ledger events. */
const LAG_WARN = 10, LAG_CRIT = 100;

type Health = 'ok' | 'warn' | 'crit';
const HEALTH_UI: Record<Health, { label: string; tone: 'up' | 'warn' | 'down'; icon: ReactNode; text: string; bar: string }> = {
  ok: { label: 'Healthy', tone: 'up', icon: <CheckCircle2 />, text: 'text-up', bar: 'bg-up' },
  warn: { label: 'Degraded', tone: 'warn', icon: <CircleAlert />, text: 'text-warn', bar: 'bg-warn' },
  crit: { label: 'Critical', tone: 'down', icon: <OctagonAlert />, text: 'text-down', bar: 'bg-down' },
};
const HealthBadge = ({ h, children }: { h: Health; children?: ReactNode }) => <Badge tone={HEALTH_UI[h].tone} icon={HEALTH_UI[h].icon}>{children ?? HEALTH_UI[h].label}</Badge>;

function uptime(sec: number) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${Math.floor(sec % 60)}s`;
}

export function StatusView() {
  const q = useApiMeta('opsStatus', {}, { refetchInterval: 5_000, refetchIntervalInBackground: false });
  const rt = useRealtime();
  const [live, setLive] = useState<WsEventOf<'status'>['payload'] | null>(null);
  useChannel(channels.status, (e) => { if (e.type === 'status') setLive(e.payload); });

  const s = q.data?.data;
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operations · spec 12 §5"
        title="System status"
        action={<Freshness asOf={q.data?.meta.asOf} slot={live?.slot ?? s?.slot} stale={live?.stale} />}
      >
        Live operational metrics for this KINTRA deployment. Polled every 5 seconds and pushed on the <code className="num text-[12px]">{channels.status}</code> channel.
      </PageHeader>

      {q.isLoading ? (
        <div className="grid gap-4 md:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-40" />)}</div>
      ) : q.error || !s ? (
        <div className="panel"><ErrorState error={q.error} retry={() => void q.refetch()} /></div>
      ) : (
        <Dashboard s={s} live={live} rtState={rt.state} fetchedAt={q.data!.meta.asOf} />
      )}

      <Readiness cluster={s?.cluster} />
    </div>
  );
}

function Tile({ title, icon, status, children, className }: { title: string; icon: ReactNode; status?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cx('panel p-4', className)}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[13px] font-semibold [&_svg]:size-3.5 [&_svg]:text-subtle">{icon}{title}</h2>
        {status}
      </header>
      {children}
    </section>
  );
}

function Kv({ k, v, info }: { k: ReactNode; v: ReactNode; info?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/60 py-1.5 text-xs last:border-0">
      <dt className="flex items-center gap-1 text-muted">{k}{info && <InfoPopover label="About this value">{info}</InfoPopover>}</dt>
      <dd className="num text-right text-fg">{v}</dd>
    </div>
  );
}

function Dashboard({ s, live, rtState, fetchedAt }: { s: OpsStatus; live: WsEventOf<'status'>['payload'] | null; rtState: string; fetchedAt: string }) {
  const lag = live?.indexerLag ?? s.indexer.lag;
  const lagH: Health = lag >= LAG_CRIT ? 'crit' : lag >= LAG_WARN ? 'warn' : 'ok';
  const quoteH: Health = s.quotes.p95Ms > QUOTE_P95_TARGET_MS ? 'crit' : s.quotes.p95Ms > QUOTE_P95_TARGET_MS * 0.7 ? 'warn' : 'ok';
  const txTotal = s.transactions.confirmed + s.transactions.failed;
  const failRate = txTotal ? s.transactions.failed / txTotal : 0;
  const txH: Health = failRate > 0.25 ? 'crit' : failRate > 0.1 ? 'warn' : 'ok';
  const reconH: Health = s.rewards.status === 'MATCHED' ? 'ok' : s.rewards.status === 'PENDING' ? 'warn' : 'crit';
  const lastProcessedAge = s.indexer.lastProcessedAt ? (Date.parse(fetchedAt) - Date.parse(s.indexer.lastProcessedAt)) / 1000 : null;

  const failures = Object.entries(s.transactions.byErrorCode)
    .map(([code, n]) => ({ code, n, cls: FAILURE_CLASSES[classifyFailure(code)] }))
    .sort((a, b) => b.n - a.n);
  const maxFail = Math.max(1, ...failures.map((f) => f.n));

  const overall: Health = [lagH, quoteH, txH, s.db.ok ? 'ok' : 'crit'].includes('crit') ? 'crit' : [lagH, quoteH, txH, reconH].includes('warn') ? 'warn' : 'ok';

  return (
    <div className="space-y-4">
      <div className={cx('flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3', overall === 'ok' ? 'border-up/30 bg-up-wash' : overall === 'warn' ? 'border-warn/30 bg-warn-wash' : 'border-down/30 bg-down-wash')} role="status">
        <div className="flex items-center gap-2.5">
          <span className={cx('[&_svg]:size-5', HEALTH_UI[overall].text)}>{HEALTH_UI[overall].icon}</span>
          <div>
            <div className={cx('text-sm font-semibold', HEALTH_UI[overall].text)}>{overall === 'ok' ? 'All systems operating normally' : overall === 'warn' ? 'Some systems degraded' : 'Attention required'}</div>
            <div className="text-[11px] text-muted">Thresholds: indexer lag ≥ {LAG_WARN} degraded, ≥ {LAG_CRIT} critical · quote p95 target {QUOTE_P95_TARGET_MS.toLocaleString()} ms</div>
          </div>
        </div>
        {s.simulatedActivity && <SimulatedTag>Simulated market activity running</SimulatedTag>}
      </div>

      {s.simulatedActivity && (
        <Callout tone="warn" title="Simulated activity">The localnet market-activity simulator is producing trades. Volumes, quote counts and transaction totals include synthetic traffic.</Callout>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Tile title="Cluster" icon={<Server />} status={<Badge tone={s.cluster === 'mainnet-beta' ? 'down' : 'neutral'}>{s.cluster}</Badge>}>
          <div className="mb-3 grid grid-cols-2 gap-3">
            <Metric label="Slot" value={(live?.slot ?? s.slot).toLocaleString()} />
            <Metric label="Uptime" value={uptime(s.uptimeSec)} />
          </div>
          <dl>
            <Kv k="Trading" v={s.tradingEnabled ? <Badge tone="up">Enabled</Badge> : <Badge tone="warn">Disabled</Badge>} />
            <Kv k="Realtime stream (this tab)" v={<span className={rtState === 'live' ? 'text-up' : rtState === 'offline' ? 'text-down' : 'text-warn'}>{rtState}</span>} />
            <Kv k="Stream reports stale" v={live ? (live.stale ? <span className="text-warn">yes</span> : 'no') : '—'} />
          </dl>
        </Tile>

        <Tile title="Indexer" icon={<Activity />} status={<HealthBadge h={lagH}>{HEALTH_UI[lagH].label} · lag {lag.toLocaleString()}</HealthBadge>}>
          <div className="mb-3">
            <div className="mb-1 flex justify-between text-[11px] text-muted"><span>cursor {s.indexer.cursor.toLocaleString()}</span><span>head {s.indexer.headSeq.toLocaleString()}</span></div>
            <div role="meter" aria-label="Indexer progress toward chain head" aria-valuemin={0} aria-valuemax={Math.max(1, s.indexer.headSeq)} aria-valuenow={s.indexer.cursor} className="h-2 overflow-hidden rounded-full bg-surface-4">
              <div className={cx('h-full rounded-full', HEALTH_UI[lagH].bar)} style={{ width: `${s.indexer.headSeq ? Math.min(100, (s.indexer.cursor / s.indexer.headSeq) * 100) : 100}%` }} />
            </div>
          </div>
          <dl>
            <Kv k="Lag" info={<p>{METRICS.indexerLag.definition}</p>} v={<span className={HEALTH_UI[lagH].text}>{lag.toLocaleString()} events</span>} />
            <Kv k="Last processed" v={s.indexer.lastProcessedAt ? <span title={dateTime(s.indexer.lastProcessedAt)}>{timeAgo(s.indexer.lastProcessedAt, Date.parse(fetchedAt))}{lastProcessedAge !== null && lastProcessedAge > 60 && lag > 0 ? <span className="ml-1 text-warn">(stalled?)</span> : null}</span> : 'never'} />
            <Kv k="Quarantined events" info={<p>Events the parser could not decode safely. They are held for review instead of being applied.</p>} v={<span className={s.indexer.quarantined > 0 ? 'text-warn' : undefined}>{s.indexer.quarantined.toLocaleString()}</span>} />
            <Kv k="Parser version" v={s.indexer.parserVersion} />
          </dl>
        </Tile>

        <Tile title="Quotes" icon={<Timer />} status={<HealthBadge h={quoteH}>{quoteH === 'ok' ? 'Within target' : quoteH === 'warn' ? 'Near target' : 'Over target'}</HealthBadge>}>
          <LatencyBar label="p50" ms={s.quotes.p50Ms} />
          <LatencyBar label="p95" ms={s.quotes.p95Ms} health={quoteH} />
          <dl className="mt-2">
            <Kv k="Quotes served" v={s.quotes.count.toLocaleString()} />
            <Kv k="Expired before use" v={s.quotes.expired.toLocaleString()} />
            <Kv k="Target (spec 03 §4)" v={`p95 < ${QUOTE_P95_TARGET_MS.toLocaleString()} ms`} />
          </dl>
        </Tile>

        <Tile title="Transactions" icon={<Receipt />} status={<HealthBadge h={txH}>{(failRate * 100).toFixed(1)}% failed</HealthBadge>} className="md:col-span-2 xl:col-span-2">
          <div className="grid gap-4 sm:grid-cols-[180px_1fr]">
            <dl>
              <Kv k="Confirmed" v={<span className="text-up">{s.transactions.confirmed.toLocaleString()}</span>} />
              <Kv k="Failed" v={<span className={s.transactions.failed ? 'text-down' : undefined}>{s.transactions.failed.toLocaleString()}</span>} />
              <Kv k="Total" v={txTotal.toLocaleString()} />
            </dl>
            <div>
              <h3 className="eyebrow mb-2">Failures by code</h3>
              {failures.length === 0 ? <p className="text-xs text-subtle">No failures recorded.</p> : (
                <ul className="space-y-1.5" aria-label="Failures by error code">
                  {failures.map((f) => (
                    <li key={f.code} className="grid grid-cols-[minmax(0,1fr)_minmax(80px,1.2fr)_44px] items-center gap-2 text-xs">
                      <span className="min-w-0 truncate" title={f.cls.hint}><span className="text-silver">{f.cls.title}</span> <span className="num text-[10.5px] text-subtle">{f.code}</span></span>
                      <span className="h-2 overflow-hidden rounded-full bg-surface-4" aria-hidden><span className="block h-full rounded-full bg-down/70" style={{ width: `${(f.n / maxFail) * 100}%` }} /></span>
                      <span className="num text-right text-fg">{f.n.toLocaleString()}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Tile>

        <Tile title="Realtime gateway" icon={<Radio />}>
          <dl>
            <Kv k="Connected clients" v={s.realtime.clients.toLocaleString()} />
            <Kv k="Events published" v={s.realtime.eventsPublished.toLocaleString()} />
          </dl>
        </Tile>

        <Tile title="Reward reconciliation" icon={<Gauge />} status={<HealthBadge h={reconH}>{s.rewards.status}</HealthBadge>} className="md:col-span-2 xl:col-span-2">
          <ReconciliationPanel recon={s.rewards} />
        </Tile>

        <Tile title="Database" icon={<Database />} status={<HealthBadge h={s.db.ok ? 'ok' : 'crit'}>{s.db.ok ? 'Healthy' : 'Unhealthy'}</HealthBadge>}>
          <dl>
            <Kv k="Driver" v={s.db.driver} />
            <Kv k="Health check" v={s.db.ok ? 'passing' : <span className="text-down">failing</span>} />
            <Kv k="Simulated activity" v={s.simulatedActivity ? <span className="inline-flex items-center gap-1 text-warn"><FlaskConical className="size-3" aria-hidden />on</span> : 'off'} />
          </dl>
        </Tile>
      </div>
      <p className="text-[11px] text-subtle">Not yet instrumented on this dashboard (spec 12 §5): RPC latency, API availability SLO, simulation-failure rate, confirmation latency, queue backlog, and security / abuse alerts.</p>
    </div>
  );
}

function LatencyBar({ label, ms, health }: { label: string; ms: number; health?: Health }) {
  const scale = QUOTE_P95_TARGET_MS * 1.5;
  const pct = Math.min(100, (ms / scale) * 100);
  const target = (QUOTE_P95_TARGET_MS / scale) * 100;
  return (
    <div className="mb-2">
      <div className="mb-1 flex justify-between text-xs"><span className="text-muted">{label}</span><span className="num text-fg">{Math.round(ms).toLocaleString()} ms</span></div>
      <div className="relative h-2 rounded-full bg-surface-4" role="meter" aria-label={`Quote latency ${label}`} aria-valuemin={0} aria-valuemax={scale} aria-valuenow={Math.round(ms)}>
        <div className={cx('h-full rounded-full', health ? HEALTH_UI[health].bar : 'bg-silver/60')} style={{ width: `${pct}%` }} />
        <span aria-hidden className="absolute -top-1 h-4 w-px bg-fg/70" style={{ left: `${target}%` }} title="1.5 s target" />
      </div>
    </div>
  );
}
