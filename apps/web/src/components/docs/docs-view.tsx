'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowUpRight, Flag } from 'lucide-react';
import {
  API_PREFIX, ATTENTION_MODEL_VERSION, BPS_DENOMINATOR, channels, COIN_CURVE_BOUNDS, COIN_CURVE_PRESETS, DEFAULT_SLIPPAGE_BPS, DEMO_PERSONAS,
  DUST_ROLE, FAUCET_MAX_LAMPORTS, FEE_CONFIG_VERSION, GRADUATED_FEE_BPS, HUMAN_CURVE, IDENTITY_COPY, MAX_SLIPPAGE_BPS, PROGRAMS, QUOTE_TTL_MS,
  RELATIONSHIP_COPY, RISK_DISCLOSURES, WS_PATH,
} from '@kintra/shared';
import { bps, sol, tokens } from '@/lib/format';
import { cx } from '@/components/ui';
import { FeeFlow } from '@/components/rewards/fee-flow';
import { RouteDiagram } from './route-diagram';

const TOC = [
  { id: 'what', label: 'What KINTRA is' },
  { id: 'market', label: 'The two-hop market' },
  { id: 'identity', label: 'Identity vs relationship' },
  { id: 'launching', label: 'Launching' },
  { id: 'fees', label: 'Fees & rewards' },
  { id: 'attention', label: 'Attention & discovery' },
  { id: 'safety', label: 'Transaction safety' },
  { id: 'risks', label: 'Risk disclosures' },
  { id: 'report', label: 'Reporting abuse' },
  { id: 'localnet', label: 'Localnet notes' },
  { id: 'api', label: 'Developer API' },
] as const;

function useActiveSection() {
  const [active, setActive] = useState<string>(TOC[0].id);
  useEffect(() => {
    const els = TOC.map((t) => document.getElementById(t.id)).filter((e): e is HTMLElement => !!e);
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: '-15% 0px -70% 0px' },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
  return active;
}

function Section({ id, n, title, children }: { id: string; n: number; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-24 border-t border-line pt-10 first:border-0 first:pt-0">
      <div className="num mb-2 text-[11px] text-subtle">{String(n).padStart(2, '0')}</div>
      <h2 id={`${id}-h`} className="display mb-4 text-3xl text-fg">{title}</h2>
      <div className="space-y-4 text-[14px] leading-[1.7] text-silver [&_strong]:font-semibold [&_strong]:text-fg">{children}</div>
    </section>
  );
}

const H3 = ({ children }: { children: ReactNode }) => <h3 className="pt-2 text-[15px] font-semibold text-fg">{children}</h3>;
const Code = ({ children }: { children: ReactNode }) => <code className="num rounded-xs bg-surface-3 px-1 py-0.5 text-[12.5px] text-fg">{children}</code>;
function List({ items }: { items: ReactNode[] }) {
  return <ul className="space-y-1.5">{items.map((it, i) => <li key={i} className="flex gap-2.5"><span aria-hidden className="mt-[0.7em] size-1 shrink-0 rounded-full bg-iris" />{<span>{it}</span>}</li>)}</ul>;
}

export function DocsView() {
  const active = useActiveSection();
  return (
    <div className="grid gap-10 lg:grid-cols-[210px_minmax(0,1fr)]">
      <nav aria-label="On this page" className="lg:sticky lg:top-20 lg:self-start">
        <div className="eyebrow mb-3">On this page</div>
        <ol className="flex gap-1 overflow-x-auto pb-2 lg:flex-col lg:overflow-visible lg:border-l lg:border-line lg:pb-0">
          {TOC.map((t, i) => (
            <li key={t.id} className="shrink-0">
              <a
                href={`#${t.id}`}
                aria-current={active === t.id ? 'location' : undefined}
                className={cx(
                  'block whitespace-nowrap rounded-sm px-2.5 py-1 text-[12.5px] transition-colors lg:-ml-px lg:rounded-none lg:border-l lg:pl-3.5',
                  active === t.id ? 'bg-surface-2 text-fg lg:border-iris lg:bg-transparent' : 'text-muted hover:text-fg lg:border-transparent',
                )}
              >
                <span className="num mr-2 text-[10.5px] text-subtle">{String(i + 1).padStart(2, '0')}</span>{t.label}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <article className="max-w-3xl space-y-12 pb-24">
        <header>
          <div className="eyebrow mb-2">Documentation</div>
          <h1 className="display text-5xl text-fg">How KINTRA works</h1>
          <p className="mt-4 text-[15px] leading-relaxed text-muted">Where humans become ecosystems. A plain-language guide to the market, the consent model, fees, discovery and the safety rails — with every number taken from the configuration the app actually runs.</p>
        </header>

        <Section id="what" n={1} title="What KINTRA is">
          <p>KINTRA is a token launch, discovery and trading network organised around <strong>people</strong>. Each human profile can have one <strong>human token</strong>, traded against SOL. Anyone can launch <strong>community coins</strong> around that human, traded against the human token. Together they form the human&apos;s <strong>ecosystem</strong>.</p>
          <p>The product is built on one rule: what you see must be checkable. Prices come from pool reserves. Balances come from the chain. Every relationship between a coin and a person is labelled — and a link to someone&apos;s profile never implies that they endorse it.</p>
        </Section>

        <Section id="market" n={2} title="How the two-hop market works">
          <p>Buying a community coin with SOL takes two swaps: <strong>SOL → human token</strong> in the human market, then <strong>human token → community coin</strong> in the coin&apos;s own market. Selling runs the same path in reverse.</p>
          <RouteDiagram />
          <List items={[
            <><strong>One atomic transaction.</strong> Both legs are in the same transaction. If either leg fails — for example because it would return less than your minimum — the whole transaction reverts and nothing is swapped.</>,
            <><strong>Effective SOL price.</strong> A coin&apos;s price in SOL is its price in human tokens multiplied by the human token&apos;s price in SOL. It is computed with integer math on pool reserves, never with floating-point.</>,
            <><strong>Two pools, two liquidity risks.</strong> Your trade moves both pools. A shallow human market can move the price even if the coin market is deep, and price impact grows faster than trade size. The quote shows impact per leg and combined.</>,
            <><strong>Quotes expire.</strong> A quote is valid for {QUOTE_TTL_MS / 1000} seconds. Default slippage is {bps(DEFAULT_SLIPPAGE_BPS)}; the maximum allowed is {bps(MAX_SLIPPAGE_BPS, 0)}.</>,
          ]} />
        </Section>

        <Section id="identity" n={3} title="Identity vs relationship">
          <p>Two separate questions, always answered by two separate labels:</p>
          <List items={[
            <><strong>Identity</strong> — who controls this profile? That is a property of the human profile.</>,
            <><strong>Relationship</strong> — has that person authorised this specific token? That is a property of each coin.</>,
          ]} />
          <p className="rounded-md border border-iris/30 bg-iris-wash px-4 py-3 text-[13.5px] text-silver"><strong>Verification is not endorsement.</strong> A verified identity means KINTRA checked who controls the profile. It says nothing about any coin linked to that profile.</p>
          <H3>Identity status</H3>
          <StatusTable rows={Object.entries(IDENTITY_COPY).map(([k, v]) => ({ k, label: v.label, text: v.disclosure }))} caption="Identity statuses" />
          <H3>Relationship status</H3>
          <StatusTable rows={Object.entries(RELATIONSHIP_COPY).map(([k, v]) => ({ k, label: v.label, text: v.disclosure }))} caption="Relationship statuses" />
          <H3>Authorisations are scoped, can expire and can be revoked</H3>
          <List items={[
            <><strong>Scoped.</strong> A verified authority grants a specific wallet a specific permission — token association, reward recipient, collaboration or profile management — optionally for one specific mint. &ldquo;Official&rdquo; styling only appears when a live, scoped authorisation backs it.</>,
            <><strong>Expiry.</strong> An authorisation can carry an expiry date. When it passes, the relationship becomes <em>Expired</em>.</>,
            <><strong>Revocation does</strong> stop the token being shown as authorised, block any future action that relied on the authorisation, and record the change on-chain.</>,
            <><strong>Revocation does not</strong> delete history, burn or freeze anyone&apos;s tokens, unwind past trades or change the coin&apos;s market. Revoked links stay visible in the ecosystem graph for audit.</>,
          ]} />
        </Section>

        <Section id="launching" n={4} title="Launching">
          <p>Each market starts on a bonding curve with a <strong>virtual reserve</strong> (which sets the starting price) and a <strong>graduation threshold</strong> (real reserve at which the pool graduates). Numbers below are localnet defaults (fee config v{FEE_CONFIG_VERSION}); none is an approved mainnet parameter.</p>
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="data-table">
              <caption className="sr-only">Curve presets</caption>
              <thead><tr><th scope="col">Market</th><th scope="col" className="r">Virtual reserve</th><th scope="col" className="r">Graduates at</th><th scope="col" className="r">Fee</th></tr></thead>
              <tbody>
                <tr><th scope="row" className="text-left font-normal">Human market (vs SOL)</th><td className="r num">{sol(HUMAN_CURVE.virtualQuoteReserve)} SOL</td><td className="r num">{sol(HUMAN_CURVE.graduationThreshold)} SOL</td><td className="r num">{bps(HUMAN_CURVE.feeBps)}</td></tr>
                {Object.entries(COIN_CURVE_PRESETS).map(([k, p]) => (
                  <tr key={k}><th scope="row" className="text-left font-normal">Community coin · {p.label}</th><td className="r num">{tokens(p.virtualQuoteReserve)} human tokens</td><td className="r num">{tokens(p.graduationThreshold)} human tokens</td><td className="r num">{COIN_CURVE_BOUNDS.allowedFeeBps.map((b) => bps(b, b % 100 ? 1 : 0)).join(' / ')}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>Custom coin curves must keep the virtual reserve between {tokens(COIN_CURVE_BOUNDS.minVirtualQuoteReserve)} and {tokens(COIN_CURVE_BOUNDS.maxVirtualQuoteReserve)} human tokens, with a threshold {String(COIN_CURVE_BOUNDS.minThresholdMultiple)}–{String(COIN_CURVE_BOUNDS.maxThresholdMultiple)}× the virtual reserve. Every token has a fixed supply of 1,000,000,000.</p>
          <p><strong>Graduation changes the fee.</strong> Once a pool graduates, its fee drops to {bps(GRADUATED_FEE_BPS)} and the split changes (see below). The launch wizard previews the curve, costs, fee recipients and every setting that cannot be changed after you sign.</p>
          <p>Anyone may launch an <em>unofficial</em> community coin about a person, with a mandatory disclosure. Launching as <em>Authorized</em> requires a live authorisation from that person&apos;s verified authority.</p>
        </Section>

        <Section id="fees" n={5} title="Fees & rewards">
          <p>Each trade fee is split in exact basis points between up to three roles. Shares sum to exactly {BPS_DENOMINATOR.toLocaleString()}; each role&apos;s amount is rounded down and the leftover dust goes to <Code>{DUST_ROLE}</Code>.</p>
          <FeeFlow compact />
          <List items={[
            <><strong>Human vault.</strong> The human share accrues to a vault per person. Only that person&apos;s verified authority can claim it.</>,
            <><strong>Claims come from the chain.</strong> The claimable amount is read from the on-chain reward router, the claim transaction is simulated before you sign, and a claim can never exceed what has accrued. A duplicate claim is rejected.</>,
            <><strong>Append-only ledger.</strong> KINTRA records every accrual and claim and reconciles that ledger against the chain. Any variance is shown on the <Link href="/rewards" className="text-iris-strong hover:underline">Rewards</Link> page.</>,
          ]} />
        </Section>

        <Section id="attention" n={6} title="Attention & discovery">
          <p><Link href="/pulse" className="text-iris-strong hover:underline">Pulse</Link> summarises public interest and platform activity in four dimensions that are never merged silently: <strong>attention</strong> (external interest), <strong>momentum</strong> (how fast attention is changing), <strong>community</strong> (activity inside KINTRA) and <strong>market</strong> (on-chain volume and liquidity).</p>
          <List items={[
            <>Every value shows its sources, timestamps, coverage and confidence. Low-confidence snapshots are flagged.</>,
            <>A composite is only shown alongside its published formula and model version (currently <Code>{ATTENTION_MODEL_VERSION}</Code>). Weights are hypotheses that still need validation.</>,
            <><strong>What it is not:</strong> a price oracle, a prediction, a recommendation or a buy signal. It never changes pool prices, fees or execution.</>,
          ]} />
        </Section>

        <Section id="safety" n={7} title="Transaction safety">
          <p>Every transaction in the app — trades, launches, authorisations, claims — goes through the same review dialog:</p>
          <ol className="space-y-2">
            {[
              ['Simulate before sign', 'The transaction is dry-run against the cluster first. If the simulation fails, you are not asked to sign.'],
              ['Integrity check', 'A server-built transaction is rejected unless its fee payer is your wallet, it targets the cluster you are connected to, and the bytes you sign match the transaction shown.'],
              ['Decoded, not described', 'The instructions you review are decoded from the transaction itself, not from a server summary.'],
              ['Confirmation from the chain', 'Nothing is called done on submission. The result is read back from the cluster and resolves to confirmed, failed, expired or unknown.'],
              ['No blind retries', 'Retry is only offered when it is safe. An expired quote or blockhash means rebuilding. If the outcome is unknown, do not resubmit — it is being reconciled.'],
            ].map(([t, d], i) => (
              <li key={t} className="flex gap-3"><span className="num mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-line-strong text-[10.5px] text-muted">{i + 1}</span><span><strong>{t}.</strong> {d}</span></li>
            ))}
          </ol>
        </Section>

        <Section id="risks" n={8} title="Risk disclosures">
          <ul className="divide-y divide-line rounded-md border border-warn/30 bg-warn-wash/40">
            {RISK_DISCLOSURES.map((r) => <li key={r} className="px-4 py-2.5 text-[13.5px]">{r}</li>)}
          </ul>
        </Section>

        <Section id="report" n={9} title="Reporting impersonation or an unauthorised association">
          <p>If a profile pretends to be someone it is not, or a coin claims a relationship the person never authorised, report it. Reports cover impersonation, unauthorised association, identity disputes, rights complaints and compromised wallets.</p>
          <p className="flex flex-wrap items-center gap-3">
            <Link href="/humans" className="inline-flex items-center gap-1.5 rounded-sm border border-line-strong bg-surface-2 px-3 py-1.5 text-[13px] text-fg hover:bg-surface-3"><Flag className="size-3.5" aria-hidden />Find the profile <ArrowUpRight className="size-3.5" aria-hidden /></Link>
            <span className="text-[13px] text-muted">The report form is on each human&apos;s profile page.</span>
          </p>
          <p>Reports are reviewed by an operator. Outcomes can include flagging or hiding a coin, revoking its relationship label or pausing its market; every decision is recorded in an append-only admin log.</p>
        </Section>

        <Section id="localnet" n={10} title="Localnet notes">
          <List items={[
            <><strong>Simulated cluster.</strong> This build runs on <Code>kintra-localnet</Code>, a simulated chain. Program identifiers are placeholders ({Object.values(PROGRAMS).slice(0, 3).map((p) => <Code key={p}>{p}</Code>).reduce<ReactNode[]>((a, c, i) => (i ? [...a, ', ', c] : [c]), [])} …) and nothing is deployed to a public network.</>,
            <><strong>No real assets.</strong> SOL here is test SOL. Nothing has monetary value.</>,
            <><strong>Faucet.</strong> Any wallet can request up to {sol(FAUCET_MAX_LAMPORTS)} test SOL at a time.</>,
            <><strong>Fictional people.</strong> Seed humans are fictional personas, which is why avatars are generated rather than photographs.</>,
          ]} />
          <H3>Demo personas</H3>
          <p>The wallet switcher offers these personas. Their keys are derived from public labels, so they are not secret and must never exist on a real cluster.</p>
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="data-table">
              <caption className="sr-only">Demo personas</caption>
              <thead><tr><th scope="col">Persona</th><th scope="col">What it can do</th></tr></thead>
              <tbody>{DEMO_PERSONAS.map((p) => <tr key={p.id}><th scope="row" className="text-left font-normal text-fg">{p.label}</th><td className="text-muted">{p.description}</td></tr>)}</tbody>
            </table>
          </div>
        </Section>

        <Section id="api" n={11} title="Developer API">
          <p>The REST API lives under <Code>{API_PREFIX}</Code>. Responses are <Code>{'{ data, meta }'}</Code>, where <Code>meta</Code> carries the cluster, slot and timestamp. Amounts are raw integer strings and prices are ×10¹⁸ fixed-point strings — never floats.</p>
          <p><a href={`${API_PREFIX}/openapi.json`} className="inline-flex items-center gap-1 text-iris-strong hover:underline">OpenAPI specification <ArrowUpRight className="size-3.5" aria-hidden /></a></p>
          <H3>Realtime channels</H3>
          <p>Connect to <Code>{WS_PATH}</Code>, send <Code>{'{ "op": "subscribe", "channels": [...] }'}</Code>, and pass your last <Code>cursor</Code> on reconnect to replay missed events.</p>
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="data-table">
              <caption className="sr-only">WebSocket channels</caption>
              <thead><tr><th scope="col">Channel</th><th scope="col">Events</th></tr></thead>
              <tbody>
                {[
                  [channels.market('{poolAddress}'), 'Pool snapshots for one market'],
                  [channels.coin('{mint}'), 'Trades, graduation and relationship changes for one coin'],
                  [channels.human('{humanId}'), 'Identity and relationship changes for one human'],
                  [channels.ecosystem('{humanId}'), 'Activity across a human’s ecosystem'],
                  [channels.trades, 'Every confirmed trade'],
                  [channels.attention, 'Fresh attention leaderboard snapshots'],
                  [channels.launches, 'New community coin launches'],
                  [channels.status, 'Slot, indexer lag and staleness'],
                ].map(([c, d]) => <tr key={c}><td><Code>{c}</Code></td><td className="text-muted">{d}</td></tr>)}
              </tbody>
            </table>
          </div>
        </Section>
      </article>
    </div>
  );
}

function StatusTable({ rows, caption }: { rows: { k: string; label: string; text: string }[]; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="data-table">
        <caption className="sr-only">{caption}</caption>
        <thead><tr><th scope="col">Status</th><th scope="col">What it means</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.k}>
              <th scope="row" className="w-52 text-left align-top font-normal"><div className="text-fg">{r.label}</div><div className="num text-[10.5px] text-subtle">{r.k}</div></th>
              <td className="text-[13px] leading-relaxed text-muted">{r.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
