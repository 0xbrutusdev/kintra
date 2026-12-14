/** Two-hop route diagram: SOL → human token → community coin, one atomic transaction, two pools. */
export function RouteDiagram() {
  return (
    <figure className="panel-raised overflow-hidden p-4">
      <svg viewBox="0 0 720 230" className="w-full" role="img" aria-labelledby="route-title route-desc">
        <title id="route-title">Two-hop buy route</title>
        <desc id="route-desc">
          SOL enters pool one, the human market, and becomes human token. The human token enters pool two, the community coin market, and becomes the community coin.
          Both legs are inside one atomic transaction: either both happen or neither does. Each pool has its own liquidity and price risk. Selling runs the same path in reverse.
        </desc>
        <defs>
          <marker id="rd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--color-silver)" />
          </marker>
        </defs>

        {/* atomic transaction envelope */}
        <rect x="8" y="22" width="704" height="150" rx="14" fill="none" stroke="var(--color-iris)" strokeOpacity="0.55" strokeDasharray="6 5" />
        <rect x="24" y="12" width="232" height="20" rx="4" fill="var(--color-ink)" />
        <text x="32" y="26" fontSize="11" fill="var(--color-iris-strong)" letterSpacing="1.2">ONE ATOMIC TRANSACTION</text>

        {/* assets */}
        {[
          { x: 70, label: 'SOL', sub: 'you pay' },
          { x: 360, label: 'Human token', sub: 'intermediate' },
          { x: 650, label: 'Community coin', sub: 'you receive' },
        ].map((a) => (
          <g key={a.label}>
            <circle cx={a.x} cy="96" r="34" fill="var(--color-surface-3)" stroke="var(--color-line-strong)" />
            <text x={a.x} y="93" textAnchor="middle" fontSize="11.5" fill="var(--color-fg)" fontWeight="600">{a.label.split(' ')[0]}</text>
            {a.label.includes(' ') && <text x={a.x} y="107" textAnchor="middle" fontSize="11.5" fill="var(--color-fg)" fontWeight="600">{a.label.split(' ')[1]}</text>}
            <text x={a.x} y="148" textAnchor="middle" fontSize="10.5" fill="var(--color-muted)">{a.sub}</text>
          </g>
        ))}

        {/* pools */}
        {[
          { x: 215, n: 1, title: 'Human market', pair: 'human token / SOL' },
          { x: 505, n: 2, title: 'Coin market', pair: 'coin / human token' },
        ].map((p) => (
          <g key={p.n}>
            <line x1={p.x - 108} x2={p.x - 52} y1="96" y2="96" stroke="var(--color-silver)" strokeWidth="1.5" markerEnd="url(#rd-arrow)" />
            <rect x={p.x - 50} y="66" width="100" height="60" rx="8" fill="var(--color-surface-1)" stroke="var(--color-line-strong)" />
            <text x={p.x} y="86" textAnchor="middle" fontSize="10" fill="var(--color-subtle)" letterSpacing="1">POOL {p.n}</text>
            <text x={p.x} y="102" textAnchor="middle" fontSize="11.5" fill="var(--color-fg)">{p.title}</text>
            <text x={p.x} y="116" textAnchor="middle" fontSize="9.5" fill="var(--color-muted)">{p.pair}</text>
            <line x1={p.x + 52} x2={p.x + 108} y1="96" y2="96" stroke="var(--color-silver)" strokeWidth="1.5" markerEnd="url(#rd-arrow)" />
            {/* risk callout */}
            <line x1={p.x} x2={p.x} y1="126" y2="190" stroke="var(--color-warn)" strokeOpacity="0.6" strokeDasharray="2 3" />
            <rect x={p.x - 82} y="190" width="164" height="30" rx="6" fill="var(--color-warn-wash)" stroke="var(--color-warn)" strokeOpacity="0.4" />
            <text x={p.x} y="209" textAnchor="middle" fontSize="10.5" fill="var(--color-warn)">liquidity + price risk #{p.n}</text>
          </g>
        ))}
      </svg>
      <figcaption className="mt-2 text-[11px] leading-relaxed text-subtle">
        Effective SOL price = coin price in human tokens × human-token price in SOL. Selling runs the same path right to left. If either leg would fail its minimum, the whole transaction reverts.
      </figcaption>
    </figure>
  );
}
