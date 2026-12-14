/**
 * "How fees flow": original Sankey-style diagram drawn from FEE_SPLITS (shared constants), so the
 * picture can never drift from the configuration the programs use. Small multiples — one per
 * fee source — with role colours fixed per role (never by rank) and a table alternative.
 */
'use client';

import { useState } from 'react';
import { Table2, Workflow } from 'lucide-react';
import {
  BPS_DENOMINATOR, COIN_CURVE_BOUNDS, DUST_ROLE, FEE_CONFIG_VERSION, FEE_SPLITS, GRADUATED_FEE_BPS, HUMAN_CURVE, type RewardRole,
} from '@kintra/shared';
import { Button } from '@/components/ui';
import { bps } from '@/lib/format';

export const ROLE_UI: Record<RewardRole, { label: string; color: string; note: string }> = {
  CREATOR: { label: 'Creator', color: '#338ced', note: 'Wallet that launched the community coin' },
  HUMAN: { label: 'Human vault', color: '#e76624', note: 'Per-human vault; only the verified human authority can claim' },
  PROTOCOL: { label: 'Protocol', color: '#00a888', note: 'Protocol treasury; also receives rounding dust' },
};

type Source = keyof typeof FEE_SPLITS;
const SOURCES: { key: Source; title: string; sub: string; feeLabel: string }[] = [
  { key: 'HUMAN_BONDING', title: 'Human market · bonding', sub: 'SOL ⇄ human token, before graduation', feeLabel: `${bps(HUMAN_CURVE.feeBps)} trade fee` },
  { key: 'COMMUNITY_BONDING', title: 'Community coin · bonding', sub: 'human token ⇄ community coin, before graduation', feeLabel: `${COIN_CURVE_BOUNDS.allowedFeeBps.map((b) => bps(b, b % 100 ? 1 : 0)).join(' / ')} fee (set at launch)` },
  { key: 'GRADUATED', title: 'Graduated pool', sub: 'after the pool reaches its threshold', feeLabel: `${bps(GRADUATED_FEE_BPS)} trade fee` },
];

const W = 300, H = 170, NODE_X = 18, NODE_W = 10, OUT_X = 196, GAP = 8;

function Flow({ source }: { source: (typeof SOURCES)[number] }) {
  const split = FEE_SPLITS[source.key];
  const usable = H - 20 - GAP * (split.length - 1);
  let leftY = 10, rightY = 10;
  const bands = split.map((s) => {
    const h = (s.bps / Number(BPS_DENOMINATOR)) * usable;
    const band = { ...s, h, ly: leftY, ry: rightY };
    leftY += h;
    rightY += h + GAP;
    return band;
  });
  const total = split.reduce((t, s) => t + s.bps, 0);
  return (
    <figure className="panel-raised min-w-0 p-3.5">
      <figcaption className="mb-2">
        <div className="text-[13px] font-semibold text-fg">{source.title}</div>
        <div className="text-[11px] text-subtle">{source.sub}</div>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${source.title}: ${source.feeLabel}, split ${split.map((s) => `${ROLE_UI[s.role].label} ${s.bps} bps`).join(', ')}. Sum ${total} of ${BPS_DENOMINATOR} bps.`}>
        <rect x={NODE_X} y={10} width={NODE_W} height={leftY - 10} rx="3" fill="var(--color-silver)" />
        <text x={NODE_X - 6} y={(leftY + 10) / 2} textAnchor="middle" fontSize="9.5" fill="var(--color-muted)" transform={`rotate(-90 ${NODE_X - 6} ${(leftY + 10) / 2})`}>trade fee</text>
        {bands.map((b) => {
          const x0 = NODE_X + NODE_W, x1 = OUT_X, mx = (x0 + x1) / 2;
          const d = `M${x0},${b.ly} C${mx},${b.ly} ${mx},${b.ry} ${x1},${b.ry} L${x1},${b.ry + b.h} C${mx},${b.ry + b.h} ${mx},${b.ly + b.h} ${x0},${b.ly + b.h} Z`;
          return (
            <g key={b.role}>
              <path d={d} fill={ROLE_UI[b.role].color} fillOpacity="0.32" stroke={ROLE_UI[b.role].color} strokeOpacity="0.7" strokeWidth="0.8" />
              <rect x={OUT_X} y={b.ry} width={NODE_W} height={b.h} rx="3" fill={ROLE_UI[b.role].color} />
              <text x={OUT_X + NODE_W + 6} y={b.ry + b.h / 2 - 5} fontSize="11" fill="var(--color-fg)" dominantBaseline="central">{ROLE_UI[b.role].label}</text>
              <text x={OUT_X + NODE_W + 6} y={b.ry + b.h / 2 + 8} fontSize="10" className="num" fill="var(--color-muted)" dominantBaseline="central">{b.bps.toLocaleString()} bps · {bps(b.bps, 0)}</text>
            </g>
          );
        })}
      </svg>
      <div className="mt-2 flex items-center justify-between text-[11px]">
        <span className="text-silver">{source.feeLabel}</span>
        <span className="num text-subtle">Σ {total.toLocaleString()} / {BPS_DENOMINATOR.toLocaleString()}</span>
      </div>
    </figure>
  );
}

export function FeeFlow({ compact }: { compact?: boolean }) {
  const [table, setTable] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-3 text-[11px] text-muted">
          {(Object.keys(ROLE_UI) as RewardRole[]).map((r) => (
            <span key={r} className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: ROLE_UI[r].color }} />{ROLE_UI[r].label}</span>
          ))}
        </div>
        <Button size="sm" variant="ghost" aria-pressed={table} onClick={() => setTable((t) => !t)}>
          {table ? <><Workflow className="size-3.5" aria-hidden />Diagram</> : <><Table2 className="size-3.5" aria-hidden />Table</>}
        </Button>
      </div>
      {table ? (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="data-table">
            <caption className="sr-only">Fee splits by fee source, in basis points of the trade fee</caption>
            <thead><tr><th scope="col">Fee source</th><th scope="col">Trade fee</th>{(Object.keys(ROLE_UI) as RewardRole[]).map((r) => <th key={r} scope="col" className="r">{ROLE_UI[r].label}</th>)}<th scope="col" className="r">Sum</th></tr></thead>
            <tbody>
              {SOURCES.map((s) => (
                <tr key={s.key}>
                  <th scope="row" className="text-left font-normal">{s.title}</th>
                  <td className="text-xs text-muted">{s.feeLabel}</td>
                  {(Object.keys(ROLE_UI) as RewardRole[]).map((r) => { const v = FEE_SPLITS[s.key].find((x) => x.role === r)?.bps; return <td key={r} className="r num">{v === undefined ? '—' : `${v.toLocaleString()} bps`}</td>; })}
                  <td className="r num">{FEE_SPLITS[s.key].reduce((t, x) => t + x.bps, 0).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-3">{SOURCES.map((s) => <Flow key={s.key} source={s} />)}</div>
      )}
      {!compact && (
        <ul className="grid gap-2 text-xs leading-relaxed text-muted md:grid-cols-3">
          <li className="rounded-md border border-line px-3 py-2"><span className="font-medium text-silver">Exact integers.</span> Shares are basis points of the fee and each split sums to exactly {BPS_DENOMINATOR.toLocaleString()}. Every role&apos;s amount is rounded down.</li>
          <li className="rounded-md border border-line px-3 py-2"><span className="font-medium text-silver">Dust goes to {ROLE_UI[DUST_ROLE].label.toLowerCase()}.</span> Whatever is left after rounding down (at most a few raw units) is assigned to {DUST_ROLE} — deterministic, never random.</li>
          <li className="rounded-md border border-line px-3 py-2"><span className="font-medium text-silver">Graduation changes fees.</span> After graduation the rate drops to {bps(GRADUATED_FEE_BPS)} and the creator share ends. Fee config v{FEE_CONFIG_VERSION}; localnet defaults, not approved mainnet parameters.</li>
        </ul>
      )}
    </div>
  );
}
