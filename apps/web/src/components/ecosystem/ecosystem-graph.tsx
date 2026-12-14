/**
 * Human Ecosystem Graph (spec 07 §6, spec 14 "Ecosystem graph").
 *
 *   <EcosystemGraph graph={EcosystemGraph} />
 *
 * d3-force computes positions; React owns the SVG. The human is a fixed root at the centre;
 * community coins orbit on rings by relationship (official closest, revoked furthest) and are sized
 * by market cap (sqrt scale, clamped); collaborating humans sit on the outer ring.
 *
 * Every edge has a relationship type and a DISTINCT line style (never colour alone):
 *   official   — solid iris + subtle flow animation (off under reduced motion)
 *   unofficial — dashed slate
 *   pending    — dotted info
 *   revoked    — thin red with a cross marker; target dimmed; kept for the audit trail
 *
 * Interaction: wheel/pinch/buttons zoom, drag background to pan, drag nodes, search to focus,
 * legend toggles filter by line style, hover/focus tooltips, click/Enter opens the details panel,
 * Escape closes it. Accessible alternative: "Table view" lists every node and edge; the SVG has an
 * aria-describedby summary.
 */
'use client';

import Link from 'next/link';
import {
  forceCollide, forceLink, forceManyBody, forceRadial, forceSimulation,
  type Simulation, type SimulationLinkDatum, type SimulationNodeDatum,
} from 'd3-force';
import { ArrowUpRight, Locate, Maximize2, Minus, Network, Plus, Search, Table2, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react';
import {
  IDENTITY_COPY, RELATIONSHIP_COPY,
  type EcosystemGraph as Graph, type GraphEdge, type GraphNode, type RelationshipLabel, type RelationshipStatus,
} from '@kintra/shared';
import { Avatar, IdentityBadge, Metric, RelationshipBadge, TokenGlyph } from '@/components/domain';
import { Badge, cx, Delta, IconButton, Segmented } from '@/components/ui';
import { dateOnly, hashSeed, shortKey, signedBps, sol } from '@/lib/format';
import { clamp, solMagnitude, useReducedMotion } from './util';

type LineStyle = GraphEdge['lineStyle'];
const STYLES: LineStyle[] = ['official', 'unofficial', 'pending', 'revoked'];
const STYLE_RANK: Record<LineStyle, number> = { official: 0, pending: 1, unofficial: 2, revoked: 3 };

/** Visual + textual definition of each line style. Used by edges, legend, nodes and the table. */
export const LINE_STYLE: Record<LineStyle, { label: string; note: string; stroke: string; width: number; dash?: string; cap?: 'round'; opacity: number; ring: number }> = {
  official: { label: 'Authorized / official', note: 'Live scoped authorization signed by the verified authority (coins) · active, both-signed collaboration (humans).', stroke: 'var(--color-iris)', width: 2.2, opacity: 1, ring: 150 },
  unofficial: { label: 'Community · unofficial', note: 'Linked by a community member. Not authorized or endorsed by the person.', stroke: 'var(--color-muted)', width: 1.3, dash: '6 5', opacity: 0.75, ring: 215 },
  pending: { label: 'Pending', note: 'Authorization or collaboration requested, not yet granted. Treated as unofficial.', stroke: 'var(--color-info)', width: 1.8, dash: '0.1 5', cap: 'round', opacity: 0.95, ring: 250 },
  revoked: { label: 'Revoked / expired', note: 'No longer authorized. Kept visible so the history stays auditable.', stroke: 'var(--color-down)', width: 1, opacity: 0.8, ring: 290 },
};
const HUMAN_RING = 345;

interface SimNode extends SimulationNodeDatum { id: string; r: number; style: LineStyle | null; type: GraphNode['type']; root: boolean }
interface SimLink extends SimulationLinkDatum<SimNode> { id: string; style: LineStyle; kind: GraphEdge['relationshipType'] }

const isRevokedTarget = (style: LineStyle | null) => style === 'revoked';

function edgeRelationship(e: GraphEdge): RelationshipLabel | null {
  if (e.relationshipType !== 'COIN_ASSOCIATION') return null;
  const status = e.status as RelationshipStatus;
  const copy = RELATIONSHIP_COPY[status];
  if (!copy) return null;
  // official only when the API drew it as official (live scoped authorization); otherwise the badge downgrades
  return { status, official: e.lineStyle === 'official', authorizationId: e.authorizationId, since: e.since, disclosure: copy.disclosure };
}

function collabText(status: string) {
  return status === 'ACTIVE' ? 'Active collaboration · both authorities signed' : status === 'PROPOSED' ? 'Collaboration proposed · awaiting signature' : status === 'REVOKED' ? 'Collaboration revoked' : `Collaboration · ${status.toLowerCase()}`;
}

function relText(e: GraphEdge | undefined) {
  if (!e) return 'no relationship';
  if (e.relationshipType === 'COLLABORATION') return collabText(e.status);
  const rel = edgeRelationship(e);
  if (!rel) return e.status;
  if (!rel.official && (rel.status === 'AUTHORIZED' || rel.status === 'OFFICIAL_PARTNERSHIP')) return 'Unverified authorization (treated as unofficial)';
  return RELATIONSHIP_COPY[rel.status]!.label;
}

/** Line sample used by the legend and table so line style is always paired with text. */
export function LineSample({ style, width = 34 }: { style: LineStyle; width?: number }) {
  const s = LINE_STYLE[style];
  return (
    <svg width={width} height="12" aria-hidden className="shrink-0">
      <line x1="2" y1="6" x2={width - 2} y2="6" stroke={s.stroke} strokeWidth={Math.max(1.4, s.width)} strokeDasharray={s.dash} strokeLinecap={s.cap ?? 'butt'} opacity={s.opacity} />
      {style === 'revoked' && <g stroke={s.stroke} strokeWidth="1.4"><line x1={width / 2 - 3.5} y1="2.5" x2={width / 2 + 3.5} y2="9.5" /><line x1={width / 2 + 3.5} y1="2.5" x2={width / 2 - 3.5} y2="9.5" /></g>}
    </svg>
  );
}

// =====================================================================================

export function EcosystemGraph({ graph, className }: { graph: Graph; className?: string }) {
  const uid = useId();
  const reduced = useReducedMotion();
  const [view, setView] = useState<'graph' | 'table'>('graph');

  // ---------- derived data ----------
  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
  const root = nodeById.get(graph.rootId) ?? graph.nodes.find((n) => n.root) ?? graph.nodes[0];
  const edges = useMemo(() => graph.edges.filter((e) => nodeById.has(e.source) && nodeById.has(e.target)), [graph.edges, nodeById]);
  /** the edge that best describes each node's relationship to the ecosystem */
  const primaryEdge = useMemo(() => {
    const m = new Map<string, GraphEdge>();
    for (const e of edges) {
      for (const id of [e.source, e.target]) {
        if (id === root?.id) continue;
        const cur = m.get(id);
        if (!cur || STYLE_RANK[e.lineStyle] < STYLE_RANK[cur.lineStyle]) m.set(id, e);
      }
    }
    return m;
  }, [edges, root?.id]);
  const maxMc = useMemo(() => Math.max(1e-9, ...graph.nodes.filter((n) => n.type === 'COIN').map((n) => solMagnitude(n.marketCapLamports))), [graph.nodes]);
  const radius = useCallback((n: GraphNode) => {
    if (n.id === root?.id) return 46;
    if (n.type === 'HUMAN') return 24;
    return clamp(9 + 25 * Math.sqrt(solMagnitude(n.marketCapLamports) / maxMc), 9, 34);
  }, [maxMc, root?.id]);

  /** logical keyboard/table order: root → official → unofficial → pending → revoked coins (by mcap) → humans */
  const ordered = useMemo(() => {
    const coinOrder: LineStyle[] = ['official', 'unofficial', 'pending', 'revoked'];
    const rest = graph.nodes.filter((n) => n.id !== root?.id);
    const coins = rest.filter((n) => n.type === 'COIN').sort((a, b) => {
      const sa = coinOrder.indexOf(primaryEdge.get(a.id)?.lineStyle ?? 'unofficial'), sb = coinOrder.indexOf(primaryEdge.get(b.id)?.lineStyle ?? 'unofficial');
      return sa - sb || (BigInt(b.marketCapLamports) > BigInt(a.marketCapLamports) ? 1 : -1);
    });
    const humans = rest.filter((n) => n.type === 'HUMAN').sort((a, b) => a.label.localeCompare(b.label));
    return [...(root ? [root] : []), ...coins, ...humans];
  }, [graph.nodes, root, primaryEdge]);

  // ---------- filters / search / selection ----------
  const [show, setShow] = useState<Record<LineStyle, boolean>>({ official: true, unofficial: true, pending: true, revoked: true });
  const [types, setTypes] = useState({ COIN: true, HUMAN: true });
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);

  const edgeVisible = useCallback((e: GraphEdge) => {
    if (!show[e.lineStyle]) return false;
    const s = nodeById.get(e.source)!, t = nodeById.get(e.target)!;
    return (s.id === root?.id || types[s.type]) && (t.id === root?.id || types[t.type]);
  }, [show, types, nodeById, root?.id]);
  const visibleNodes = useMemo(() => {
    const v = new Set<string>(root ? [root.id] : []);
    for (const e of edges) if (edgeVisible(e)) { v.add(e.source); v.add(e.target); }
    return v;
  }, [edges, edgeVisible, root]);

  const q = query.trim().toLowerCase();
  const matches = useMemo(() => (q ? ordered.filter((n) => n.label.toLowerCase().includes(q) || (n.symbol ?? '').toLowerCase().includes(q) || (n.slug ?? '').includes(q)) : []), [q, ordered]);
  const matchSet = useMemo(() => new Set(matches.map((n) => n.id)), [matches]);

  const counts = useMemo(() => {
    const c: Record<LineStyle, number> = { official: 0, unofficial: 0, pending: 0, revoked: 0 };
    for (const e of edges) c[e.lineStyle]++;
    return c;
  }, [edges]);

  // ---------- layout size ----------
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 900, h: 620 });
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.max(320, Math.round(entry!.contentRect.width));
      setSize({ w, h: w < 640 ? 480 : 620 });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);

  // ---------- zoom / pan transform ----------
  const [tf, setTf] = useState({ k: 1, x: 450, y: 310 });
  const tfRef = useRef(tf);
  tfRef.current = tf;
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const zoomAt = useCallback((factor: number, cx0?: number, cy0?: number) => {
    setTf((t) => {
      const k = clamp(t.k * factor, 0.3, 3.2);
      const px = cx0 ?? sizeRef.current.w / 2, py = cy0 ?? sizeRef.current.h / 2;
      const f = k / t.k;
      return { k, x: px - (px - t.x) * f, y: py - (py - t.y) * f };
    });
  }, []);

  // ---------- simulation ----------
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<Map<string, SimNode>>(new Map());
  const [, setTick] = useState(0);
  const raf = useRef<number | null>(null);
  const structure = useMemo(() => `${graph.rootId}|${graph.nodes.map((n) => n.id).join(',')}|${edges.map((e) => `${e.id}:${e.lineStyle}`).join(',')}`, [graph.rootId, graph.nodes, edges]);
  const fitPending = useRef(true);

  const fit = useCallback(() => {
    const pts = [...nodesRef.current.values()].filter((n) => visibleNodes.has(n.id));
    if (!pts.length) return;
    const xs = pts.map((n) => [(n.x ?? 0) - n.r, (n.x ?? 0) + n.r]).flat(), ys = pts.map((n) => [(n.y ?? 0) - n.r, (n.y ?? 0) + n.r + 18]).flat();
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const { w, h } = sizeRef.current;
    const k = clamp(Math.min(w / (maxX - minX + 80), h / (maxY - minY + 80)), 0.3, 1.5);
    setTf({ k, x: w / 2 - ((minX + maxX) / 2) * k, y: h / 2 - ((minY + maxY) / 2) * k });
  }, [visibleNodes]);

  useEffect(() => {
    const prev = nodesRef.current;
    let reused = 0;
    const simNodes: SimNode[] = graph.nodes.map((n) => {
      const p = prev.get(n.id);
      const style = primaryEdge.get(n.id)?.lineStyle ?? null;
      const isRoot = n.id === root?.id;
      const ring = n.type === 'HUMAN' ? HUMAN_RING : LINE_STYLE[style ?? 'unofficial'].ring;
      const a = ((hashSeed(n.id) % 3600) / 3600) * Math.PI * 2;
      if (p) reused++;
      return {
        id: n.id, r: radius(n), style, type: n.type, root: isRoot,
        x: p?.x ?? (isRoot ? 0 : Math.cos(a) * ring), y: p?.y ?? (isRoot ? 0 : Math.sin(a) * ring),
        vx: 0, vy: 0,
        fx: isRoot ? 0 : p?.fx ?? undefined, fy: isRoot ? 0 : p?.fy ?? undefined,
      };
    });
    const map = new Map(simNodes.map((n) => [n.id, n]));
    nodesRef.current = map;
    const links: SimLink[] = edges.map((e) => ({ id: e.id, source: e.source, target: e.target, style: e.lineStyle, kind: e.relationshipType }));

    const sim = forceSimulation<SimNode, SimLink>(simNodes)
      .force('link', forceLink<SimNode, SimLink>(links).id((d) => d.id)
        .distance((l) => (l.kind === 'COLLABORATION' ? HUMAN_RING * 0.9 : LINE_STYLE[l.style].ring * 0.85))
        .strength((l) => ((l.source as SimNode).root || (l.target as SimNode).root ? 0.25 : 0.05)))
      .force('charge', forceManyBody<SimNode>().strength((d) => (d.root ? -600 : -40 - d.r * 6)))
      .force('collide', forceCollide<SimNode>((d) => d.r + 9).iterations(2))
      .force('radial', forceRadial<SimNode>((d) => (d.root ? 0 : d.type === 'HUMAN' ? HUMAN_RING : LINE_STYLE[d.style ?? 'unofficial'].ring), 0, 0).strength((d) => (d.root ? 0 : 0.35)))
      .stop();
    simRef.current = sim;

    const warm = reused === simNodes.length ? 0 : 160;
    for (let i = 0; i < warm; i++) sim.tick();
    if (fitPending.current) { fitPending.current = false; requestAnimationFrame(() => fit()); }
    setTick((t) => t + 1);

    if (!reduced) {
      sim.alpha(reused === simNodes.length ? 0.08 : 0.35).on('tick', () => {
        if (raf.current == null) raf.current = requestAnimationFrame(() => { raf.current = null; setTick((t) => t + 1); });
      }).restart();
    } else {
      for (let i = 0; i < 140; i++) sim.tick();
      setTick((t) => t + 1);
    }
    return () => { sim.stop(); if (raf.current != null) cancelAnimationFrame(raf.current); raf.current = null; };
  }, [structure, reduced]); // eslint-disable-line react-hooks/exhaustive-deps

  // re-fit when the canvas is resized (first measurement, rotation, sidebar changes)
  useEffect(() => {
    const id = requestAnimationFrame(() => fit());
    return () => cancelAnimationFrame(id);
  }, [size.w, size.h]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- pointer interaction ----------
  const toGraph = (clientX: number, clientY: number) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const sx = ((clientX - rect.left) / rect.width) * sizeRef.current.w, sy = ((clientY - rect.top) / rect.height) * sizeRef.current.h;
    const t = tfRef.current;
    return { sx, sy, gx: (sx - t.x) / t.k, gy: (sy - t.y) / t.k };
  };
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ mode: 'pan' | 'node' | 'pinch'; id?: string; sx: number; sy: number; tx: number; ty: number; moved: boolean; dist?: number } | null>(null);

  const onBgDown = (e: RPointerEvent<SVGRectElement>) => {
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { mode: 'pinch', sx: 0, sy: 0, tx: 0, ty: 0, moved: true, dist: Math.hypot(a!.x - b!.x, a!.y - b!.y) };
    } else {
      gesture.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, tx: tfRef.current.x, ty: tfRef.current.y, moved: false };
    }
  };
  const onNodeDown = (e: RPointerEvent<SVGGElement>, id: string) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    gesture.current = { mode: 'node', id, sx: e.clientX, sy: e.clientY, tx: 0, ty: 0, moved: false };
  };
  const onMove = (e: RPointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!g) return;
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.mode === 'pinch' && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const mid = toGraph((a!.x + b!.x) / 2, (a!.y + b!.y) / 2);
      zoomAt(d / (g.dist || d), mid.sx, mid.sy);
      g.dist = d;
      return;
    }
    const rect = svgRef.current!.getBoundingClientRect();
    const scale = sizeRef.current.w / rect.width;
    const dx = (e.clientX - g.sx) * scale, dy = (e.clientY - g.sy) * scale;
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    if (g.mode === 'pan') setTf((t) => ({ ...t, x: g.tx + dx, y: g.ty + dy }));
    else if (g.mode === 'node' && g.id) {
      const n = nodesRef.current.get(g.id);
      if (!n || n.root) return;
      const p = toGraph(e.clientX, e.clientY);
      n.fx = p.gx; n.fy = p.gy;
      if (!reduced) simRef.current?.alphaTarget(0.2).restart();
      else { n.x = p.gx; n.y = p.gy; setTick((t) => t + 1); }
    }
  };
  const onUp = (e: RPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g?.mode === 'node' && g.id) {
      const n = nodesRef.current.get(g.id);
      if (!g.moved) setSelected(g.id);
      else if (n && !n.root) { if (!reduced) { n.fx = undefined; n.fy = undefined; } }
      simRef.current?.alphaTarget(0);
    } else if (g?.mode === 'pan' && !g.moved) {
      setSelected(null);
    }
    gesture.current = pointers.current.size ? gesture.current : null;
  };

  // wheel zoom must be non-passive to prevent page scroll
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const sx = ((e.clientX - rect.left) / rect.width) * sizeRef.current.w, sy = ((e.clientY - rect.top) / rect.height) * sizeRef.current.h;
      zoomAt(Math.exp(-e.deltaY * 0.0015), sx, sy);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt, view]);

  // ---------- focus helpers ----------
  const nodeEls = useRef(new Map<string, SVGGElement>());
  const centerOn = useCallback((id: string, minK = 1.15) => {
    const n = nodesRef.current.get(id);
    if (!n) return;
    const { w, h } = sizeRef.current;
    setTf((t) => { const k = Math.max(t.k, minK); return { k, x: w / 2 - (n.x ?? 0) * k, y: h / 2 - (n.y ?? 0) * k }; });
  }, []);
  const focusNode = (id: string) => {
    const n = nodeById.get(id);
    if (n && !visibleNodes.has(id)) { setShow({ official: true, unofficial: true, pending: true, revoked: true }); setTypes({ COIN: true, HUMAN: true }); }
    setSelected(id);
    centerOn(id);
    requestAnimationFrame(() => nodeEls.current.get(id)?.focus({ preventScroll: true }));
  };
  const ensureInView = (id: string) => {
    const n = nodesRef.current.get(id);
    if (!n) return;
    const t = tfRef.current, { w, h } = sizeRef.current;
    const sx = t.x + (n.x ?? 0) * t.k, sy = t.y + (n.y ?? 0) * t.k;
    if (sx < 40 || sy < 40 || sx > w - 40 || sy > h - 40) centerOn(id, t.k);
  };
  const closeDetails = () => {
    const id = selected;
    setSelected(null);
    if (id) requestAnimationFrame(() => nodeEls.current.get(id)?.focus({ preventScroll: true }));
  };
  const onNodeKey = (e: KeyboardEvent<SVGGElement>, id: string) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(id); }
    else if (e.key === 'Escape') { e.preventDefault(); setSelected(null); }
  };

  // ---------- summary for screen readers ----------
  const coinNodes = graph.nodes.filter((n) => n.type === 'COIN');
  const humanNodes = graph.nodes.filter((n) => n.type === 'HUMAN' && n.id !== root?.id);
  const coinStyleCount = (s: LineStyle) => coinNodes.filter((n) => primaryEdge.get(n.id)?.lineStyle === s).length;
  const summary = `Ecosystem graph for ${root?.label ?? 'this human'}. ${coinNodes.length} community coins: ${coinStyleCount('official')} authorized or official, ${coinStyleCount('unofficial')} unofficial, ${coinStyleCount('pending')} pending authorization, ${coinStyleCount('revoked')} revoked or expired. ${humanNodes.length} collaborating humans. Use Tab to move between nodes and Enter to open details, or switch to Table view for a full list of nodes and relationships.`;

  const active = selected ?? hover ?? focused;
  const connected = useMemo(() => {
    if (!active) return null;
    const s = new Set<string>([active]);
    for (const e of edges) if (e.source === active || e.target === active) { s.add(e.source); s.add(e.target); }
    return s;
  }, [active, edges]);

  const selNode = selected ? nodeById.get(selected) ?? null : null;
  const tipId = hover ?? focused;
  const tipNode = tipId && tipId !== selected ? nodeById.get(tipId) : null;
  const tipSim = tipId ? nodesRef.current.get(tipId) : null;

  // ---------- render ----------
  return (
    <div className={cx('space-y-3', className)}>
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Graph or table view" value={view} onChange={setView} options={[
          { value: 'graph', label: <span className="inline-flex items-center gap-1.5"><Network className="size-3.5" aria-hidden />Graph</span> },
          { value: 'table', label: <span className="inline-flex items-center gap-1.5"><Table2 className="size-3.5" aria-hidden />Table view</span> },
        ]} />
        {view === 'graph' && (
          <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <label htmlFor={`${uid}-q`} className="sr-only">Search nodes in the graph</label>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" aria-hidden />
            <input
              id={`${uid}-q`} type="search" className="input !py-1.5 pl-8 text-[13px]" placeholder="Find a coin or human…" value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) { e.preventDefault(); focusNode(matches[0].id); } }}
              aria-controls={`${uid}-results`} aria-autocomplete="list"
            />
            {q && (
              <ul id={`${uid}-results`} role="listbox" aria-label="Matching nodes" className="absolute left-0 right-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-md border border-line-strong bg-surface-2 p-1 shadow-pop">
                {matches.length ? matches.slice(0, 8).map((n) => (
                  <li key={n.id} role="option" aria-selected={selected === n.id}>
                    <button type="button" onClick={() => focusNode(n.id)} className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] hover:bg-surface-3 focus-visible:bg-surface-3">
                      {n.type === 'HUMAN' ? <Avatar seed={n.avatarSeed} name={n.label} size={18} /> : <TokenGlyph seed={n.avatarSeed} symbol={n.symbol ?? '?'} size={18} />}
                      <span className="truncate text-fg">{n.label}</span>
                      {n.symbol && <span className="num text-[11px] text-subtle">${n.symbol}</span>}
                      <span className="ml-auto text-[10.5px] text-subtle">{n.id === root?.id ? 'root' : relText(primaryEdge.get(n.id)).split(' ·')[0]}</span>
                    </button>
                  </li>
                )) : <li className="px-2 py-1.5 text-[12px] text-subtle">No match</li>}
              </ul>
            )}
          </div>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-3 text-[12px] text-muted">
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" className="accent-[var(--color-iris)]" checked={types.COIN} onChange={(e) => setTypes((t) => ({ ...t, COIN: e.target.checked }))} />Coins</label>
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" className="accent-[var(--color-iris)]" checked={types.HUMAN} onChange={(e) => setTypes((t) => ({ ...t, HUMAN: e.target.checked }))} />Humans</label>
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" className="accent-[var(--color-iris)]" checked={!show.revoked} onChange={(e) => setShow((s) => ({ ...s, revoked: !e.target.checked }))} />Hide revoked</label>
        </div>
      </div>

      {/* legend + line-style filters (text + line sample, never colour alone) */}
      <div role="group" aria-label="Relationship legend and filters" className="flex flex-wrap gap-1.5">
        {STYLES.map((s) => (
          <button
            key={s} type="button" aria-pressed={show[s]}
            onClick={() => setShow((cur) => ({ ...cur, [s]: !cur[s] }))}
            title={LINE_STYLE[s].note}
            className={cx('inline-flex items-center gap-2 rounded-sm border px-2.5 py-1.5 text-[11.5px] transition-colors',
              show[s] ? 'border-line-strong bg-surface-2 text-fg' : 'border-line bg-transparent text-subtle line-through')}
          >
            <LineSample style={s} />
            {LINE_STYLE[s].label}
            <span className="num text-subtle">{counts[s]}</span>
          </button>
        ))}
      </div>

      {view === 'table' ? (
        <GraphTables graph={graph} ordered={ordered} edges={edges} nodeById={nodeById} primaryEdge={primaryEdge} rootId={root?.id} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div ref={wrapRef} className="relative overflow-hidden rounded-lg border border-line bg-[radial-gradient(ellipse_at_center,#8f7ff70d,transparent_65%)]">
            <p id={`${uid}-summary`} className="sr-only">{summary}</p>
            <svg
              ref={svgRef}
              viewBox={`0 0 ${size.w} ${size.h}`}
              width="100%" height={size.h}
              className="block touch-none select-none"
              role="group"
              aria-label={`Ecosystem graph: ${root?.label ?? ''}`}
              aria-describedby={`${uid}-summary`}
              onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
            >
              <defs>
                <radialGradient id={`${uid}-glow`}><stop offset="0" stopColor="var(--color-iris)" stopOpacity="0.35" /><stop offset="1" stopColor="var(--color-iris)" stopOpacity="0" /></radialGradient>
              </defs>
              <rect width={size.w} height={size.h} fill="transparent" className="cursor-grab active:cursor-grabbing" onPointerDown={onBgDown} />
              <g transform={`translate(${tf.x} ${tf.y}) scale(${tf.k})`}>
                {/* orbit rings: relationship tiers */}
                <g aria-hidden pointerEvents="none">
                  {STYLES.map((s) => (
                    <circle key={s} r={LINE_STYLE[s].ring} fill="none" stroke="var(--color-silver)" strokeOpacity={s === 'official' ? 0.1 : 0.05} strokeDasharray={s === 'official' ? undefined : '2 6'} />
                  ))}
                  <circle r={HUMAN_RING} fill="none" stroke="var(--color-silver)" strokeOpacity="0.04" />
                </g>

                {/* edges */}
                <g>
                  {edges.map((e) => {
                    if (!edgeVisible(e)) return null;
                    const a = nodesRef.current.get(e.source), b = nodesRef.current.get(e.target);
                    if (!a || !b) return null;
                    const ax = a.x ?? 0, ay = a.y ?? 0, bx = b.x ?? 0, by = b.y ?? 0;
                    const len = Math.hypot(bx - ax, by - ay) || 1;
                    const ux = (bx - ax) / len, uy = (by - ay) / len;
                    const x1 = ax + ux * a.r, y1 = ay + uy * a.r, x2 = bx - ux * (b.r + 2), y2 = by - uy * (b.r + 2);
                    const st = LINE_STYLE[e.lineStyle];
                    const dim = connected && !(connected.has(e.source) && connected.has(e.target));
                    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
                    return (
                      <g key={e.id} opacity={dim ? 0.18 : 1} aria-hidden>
                        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={st.stroke} strokeWidth={st.width} strokeDasharray={st.dash} strokeLinecap={st.cap ?? 'butt'} opacity={st.opacity} />
                        {e.lineStyle === 'official' && !reduced && (
                          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--color-iris-strong)" strokeWidth={st.width} strokeDasharray="3 9" strokeLinecap="round" className="animate-dash" opacity="0.9" />
                        )}
                        {e.lineStyle === 'revoked' && (
                          <g stroke={st.stroke} strokeWidth="1.6" transform={`translate(${mx} ${my}) rotate(${(Math.atan2(uy, ux) * 180) / Math.PI})`}>
                            <line x1="-4.5" y1="-4.5" x2="4.5" y2="4.5" /><line x1="4.5" y1="-4.5" x2="-4.5" y2="4.5" />
                          </g>
                        )}
                      </g>
                    );
                  })}
                </g>

                {/* nodes, in logical tab order */}
                <g>
                  {ordered.map((n) => {
                    if (!visibleNodes.has(n.id)) return null;
                    const s = nodesRef.current.get(n.id);
                    if (!s) return null;
                    const x = s.x ?? 0, y = s.y ?? 0, r = (s.r = radius(n)); // keep size in sync with live market cap
                    const isRoot = n.id === root?.id;
                    const pe = primaryEdge.get(n.id);
                    const style = pe?.lineStyle ?? null;
                    const st = style ? LINE_STYLE[style] : null;
                    const isSel = selected === n.id;
                    const dimmed = (q && !matchSet.has(n.id)) || (connected && !connected.has(n.id));
                    const revoked = isRevokedTarget(style);
                    const hue = hashSeed(n.avatarSeed) % 360;
                    const label = `${n.label}${n.symbol ? ` ($${n.symbol})` : ''}, ${isRoot ? 'root human' : n.type === 'COIN' ? 'community coin' : 'collaborating human'}, ${isRoot ? IDENTITY_COPY[n.identityStatus ?? 'UNCLAIMED']?.label : relText(pe)}, market cap ${sol(n.marketCapLamports)} SOL. Press Enter for details.`;
                    return (
                      <g
                        key={n.id}
                        ref={(el) => { if (el) nodeEls.current.set(n.id, el); else nodeEls.current.delete(n.id); }}
                        transform={`translate(${x} ${y})`}
                        tabIndex={0}
                        role="button"
                        aria-label={label}
                        aria-pressed={isSel}
                        className="cursor-pointer outline-none [&:focus-visible_.kfocus]:opacity-100"
                        opacity={dimmed ? 0.25 : revoked ? 0.45 : 1}
                        onPointerDown={(e) => onNodeDown(e, n.id)}
                        onPointerEnter={() => setHover(n.id)}
                        onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                        onFocus={() => { setFocused(n.id); ensureInView(n.id); }}
                        onBlur={() => setFocused((f) => (f === n.id ? null : f))}
                        onKeyDown={(e) => onNodeKey(e, n.id)}
                      >
                        <circle className="kfocus opacity-0 transition-opacity" r={r + 7} fill="none" stroke="var(--color-iris-strong)" strokeWidth={2.5} strokeDasharray="4 3" />
                        {(isSel || matchSet.has(n.id)) && <circle r={r + 6} fill="none" stroke="var(--color-fg)" strokeWidth={1.5} />}
                        {isRoot ? (
                          <>
                            <circle r={r * 2.3} fill={`url(#${uid}-glow)`} pointerEvents="none" />
                            <circle r={r + 3} fill="var(--color-ink)" stroke="var(--color-iris)" strokeWidth={2} />
                            <g transform={`translate(${-r} ${-r})`}><Avatar seed={n.avatarSeed} name={n.label} size={r * 2} /></g>
                            <text y={r + 22} textAnchor="middle" fontFamily="var(--font-display)" fontSize="22" fill="var(--color-fg)" pointerEvents="none">{n.label}</text>
                          </>
                        ) : n.type === 'HUMAN' ? (
                          <>
                            <circle r={r + 2.5} fill="var(--color-ink)" stroke={st?.stroke ?? 'var(--color-line-strong)'} strokeWidth={1.5} strokeDasharray={st?.dash} />
                            <g transform={`translate(${-r} ${-r})`}><Avatar seed={n.avatarSeed} name={n.label} size={r * 2} /></g>
                            <text y={r + 15} textAnchor="middle" fontFamily="var(--font-display)" fontSize="14" fill="var(--color-silver)" pointerEvents="none">{n.label}</text>
                          </>
                        ) : (
                          <>
                            {/* coins are rounded squares so they never read as people */}
                            <rect x={-r} y={-r} width={r * 2} height={r * 2} rx={r * 0.32} fill={`oklch(0.32 0.07 ${hue})`}
                              stroke={st?.stroke ?? 'var(--color-line-strong)'} strokeWidth={style === 'official' ? 2 : 1.3} strokeDasharray={st?.dash} strokeLinecap={st?.cap ?? 'butt'} />
                            {r >= 15 && <text textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-mono)" fontWeight="600" fontSize={Math.min(12, r * 0.55)} fill="#fff" fillOpacity="0.92" pointerEvents="none">{(n.symbol ?? '?').slice(0, 5)}</text>}
                            {(r < 15 || isSel || hover === n.id) && <text y={r + 12} textAnchor="middle" fontFamily="var(--font-mono)" fontSize="10" fill="var(--color-muted)" pointerEvents="none">${n.symbol}</text>}
                            {revoked && <g stroke="var(--color-down)" strokeWidth="1.6" pointerEvents="none"><line x1={r * 0.55} y1={-r - 4} x2={r + 4} y2={-r * 0.55} /><line x1={r + 4} y1={-r - 4} x2={r * 0.55} y2={-r * 0.55} /></g>}
                          </>
                        )}
                      </g>
                    );
                  })}
                </g>
              </g>
            </svg>

            {/* tooltip */}
            {tipNode && tipSim && (
              <div
                className="pointer-events-none absolute z-10 w-56 -translate-x-1/2 rounded-md border border-line-strong bg-surface-2/95 px-3 py-2 text-[11.5px] shadow-pop backdrop-blur"
                style={{ left: clamp(tf.x + (tipSim.x ?? 0) * tf.k, 120, size.w - 120), top: tf.y + ((tipSim.y ?? 0) + tipSim.r) * tf.k + 10 }}
                role="tooltip"
              >
                <div className="truncate font-medium text-fg">{tipNode.label}{tipNode.symbol && <span className="num ml-1 text-subtle">${tipNode.symbol}</span>}</div>
                <div className="mt-0.5 text-muted">{tipNode.id === root?.id ? IDENTITY_COPY[tipNode.identityStatus ?? 'UNCLAIMED']?.label : relText(primaryEdge.get(tipNode.id))}</div>
                <div className="num mt-1 flex justify-between text-silver"><span>mcap {sol(tipNode.marketCapLamports)} SOL</span><span className={tipNode.change24hBps >= 0 ? 'text-up' : 'text-down'}>{signedBps(tipNode.change24hBps, 1)}</span></div>
              </div>
            )}

            {/* zoom controls */}
            <div className="absolute right-2 top-2 flex flex-col gap-1 rounded-md border border-line bg-surface-1/90 p-1 backdrop-blur">
              <IconButton label="Zoom in" onClick={() => zoomAt(1.25)}><Plus className="size-4" /></IconButton>
              <IconButton label="Zoom out" onClick={() => zoomAt(0.8)}><Minus className="size-4" /></IconButton>
              <IconButton label="Fit to screen" onClick={() => fit()}><Maximize2 className="size-4" /></IconButton>
              {root && <IconButton label={`Centre on ${root.label}`} onClick={() => centerOn(root.id, 1)}><Locate className="size-4" /></IconButton>}
            </div>
            <div className="pointer-events-none absolute bottom-2 left-3 text-[10.5px] text-subtle">
              Scroll or pinch to zoom · drag to pan · drag nodes · Tab + Enter for details · rings: official → revoked
            </div>
          </div>

          {/* details panel */}
          <DetailsPanel
            node={selNode} root={root ?? null} edge={selNode ? primaryEdge.get(selNode.id) : undefined}
            graph={graph} onClose={closeDetails}
          />
        </div>
      )}
    </div>
  );
}

// =====================================================================================

function DetailsPanel({ node, root, edge, graph, onClose }: { node: GraphNode | null; root: GraphNode | null; edge?: GraphEdge; graph: Graph; onClose: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (node) headingRef.current?.focus({ preventScroll: true }); }, [node?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = node ?? root;
  if (!n) return null;
  const isRoot = n.id === root?.id;
  const rel = edge ? edgeRelationship(edge) : null;

  return (
    <aside
      aria-label="Node details"
      aria-live="polite"
      className="panel flex flex-col self-start p-4"
      onKeyDown={(e) => { if (e.key === 'Escape' && node) { e.preventDefault(); onClose(); } }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="eyebrow">{isRoot ? 'Root human' : n.type === 'COIN' ? 'Community coin' : 'Collaborating human'}</div>
        {node && <button type="button" onClick={onClose} aria-label="Close details" className="-mr-1 -mt-1 rounded-sm p-1 text-muted hover:bg-surface-3 hover:text-fg"><X className="size-4" /></button>}
      </div>
      <div className="mt-2 flex items-center gap-3">
        {n.type === 'HUMAN' ? <Avatar seed={n.avatarSeed} name={n.label} size={52} ring /> : <TokenGlyph seed={n.avatarSeed} symbol={n.symbol ?? '?'} size={48} />}
        <div className="min-w-0">
          <h3 ref={headingRef} tabIndex={-1} className={cx('truncate text-fg outline-none', n.type === 'HUMAN' ? 'display text-[26px]' : 'text-[16px] font-semibold')}>{n.label}</h3>
          {n.symbol && <div className="num text-[12px] text-subtle">${n.symbol}</div>}
        </div>
      </div>

      <div className="mt-3 space-y-2">
        {n.type === 'HUMAN' && n.identityStatus && <IdentityBadge status={n.identityStatus} />}
        {edge && edge.relationshipType === 'COIN_ASSOCIATION' && rel && (
          <div className="panel-raised p-2.5">
            <div className="flex items-center gap-2"><LineSample style={edge.lineStyle} width={26} /><RelationshipBadge relationship={rel} /></div>
            <p className="mt-1.5 text-[11.5px] leading-snug text-muted">{rel.disclosure}</p>
          </div>
        )}
        {edge && edge.relationshipType === 'COLLABORATION' && (
          <div className="panel-raised p-2.5">
            <div className="flex items-center gap-2"><LineSample style={edge.lineStyle} width={26} /><Badge tone={edge.lineStyle === 'official' ? 'iris' : edge.lineStyle === 'revoked' ? 'down' : 'info'} dashed={edge.lineStyle === 'pending'}>{collabText(edge.status)}</Badge></div>
            <p className="mt-1.5 text-[11.5px] leading-snug text-muted">A collaboration links two human profiles. It is not an authorization for any coin.</p>
          </div>
        )}
        {edge && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11.5px]">
            <dt className="text-subtle">Relationship type</dt><dd className="text-silver">{edge.relationshipType === 'COIN_ASSOCIATION' ? 'Coin association' : 'Collaboration'}</dd>
            <dt className="text-subtle">Since</dt><dd className="text-silver">{dateOnly(edge.since)}</dd>
            {edge.revokedAt && <><dt className="text-subtle">Revoked</dt><dd className="text-down">{dateOnly(edge.revokedAt)}</dd></>}
            {edge.authorizationId && <><dt className="text-subtle">Authorization</dt><dd className="num truncate text-muted" title={edge.authorizationId}>{shortKey(edge.authorizationId, 6)}</dd></>}
          </dl>
        )}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-3">
        {isRoot ? (
          <>
            <Metric metric="marketCap" label="Ecosystem mcap" size="sm" value={<>{sol(graph.metrics.marketCapLamports)} SOL</>} />
            <Metric metric="ecosystemVolume" label="24h volume" size="sm" value={<>{sol(graph.metrics.volume24hLamports)} SOL</>} />
            <Metric metric="liquidity" size="sm" value={<>{sol(graph.metrics.liquidityLamports)} SOL</>} />
            <Metric metric="activeTraders" label="Traders 24h" size="sm" value={graph.metrics.traders24h.toLocaleString()} />
          </>
        ) : (
          <>
            <Metric metric="marketCap" size="sm" value={<>{sol(n.marketCapLamports)} SOL</>} />
            <Metric metric="volume24h" size="sm" value={<>{sol(n.volume24hLamports)} SOL</>} />
            <Metric metric="change24h" size="sm" value={<Delta bps={n.change24hBps} />} />
          </>
        )}
      </div>

      <div className="mt-4 flex flex-col gap-1.5 border-t border-line pt-3 text-[12.5px]">
        {n.type === 'COIN' && n.mint && <Link href={`/coins/${n.mint}`} className="inline-flex items-center gap-1 text-iris-strong hover:underline">Open coin &amp; trade <ArrowUpRight className="size-3.5" aria-hidden /></Link>}
        {n.type === 'HUMAN' && n.slug && <Link href={`/humans/${n.slug}`} className="inline-flex items-center gap-1 text-iris-strong hover:underline">Open profile <ArrowUpRight className="size-3.5" aria-hidden /></Link>}
        {n.type === 'HUMAN' && n.slug && !isRoot && <Link href={`/ecosystems/${n.slug}`} className="inline-flex items-center gap-1 text-muted hover:text-fg">Explore their ecosystem <ArrowUpRight className="size-3.5" aria-hidden /></Link>}
      </div>
      {!node && <p className="mt-4 text-[11px] text-subtle">Select any node — click it, or Tab to it and press Enter — to see its relationship and metrics.</p>}
    </aside>
  );
}

// =====================================================================================

function GraphTables({ graph, ordered, edges, nodeById, primaryEdge, rootId }:
  { graph: Graph; ordered: GraphNode[]; edges: GraphEdge[]; nodeById: Map<string, GraphNode>; primaryEdge: Map<string, GraphEdge>; rootId?: string }) {
  const name = (id: string) => { const n = nodeById.get(id); return n ? `${n.label}${n.symbol ? ` ($${n.symbol})` : ''}` : id; };
  return (
    <div className="space-y-5">
      <section className="panel overflow-x-auto">
        <table className="data-table min-w-[820px]">
          <caption className="px-3 pt-3 text-left text-[13px] font-semibold text-fg">Nodes · {graph.nodes.length}</caption>
          <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Identity / relationship</th><th scope="col" className="r">Market cap (SOL)</th><th scope="col" className="r">24h volume (SOL)</th><th scope="col" className="r">24h</th><th scope="col">Link</th></tr></thead>
          <tbody>
            {ordered.map((n) => {
              const e = primaryEdge.get(n.id);
              return (
                <tr key={n.id} className={cx(e?.lineStyle === 'revoked' && 'text-muted')}>
                  <th scope="row" className="!text-[13px] !font-medium !normal-case !tracking-normal !text-fg">{n.label}{n.symbol && <span className="num ml-1 text-subtle">${n.symbol}</span>}</th>
                  <td className="text-[12px]">{n.id === rootId ? 'Root human' : n.type === 'COIN' ? 'Community coin' : 'Collaborating human'}</td>
                  <td>
                    {n.type === 'HUMAN' && n.identityStatus && <IdentityBadge status={n.identityStatus} explain={false} />}
                    {e && <div className="mt-1 flex items-center gap-1.5 text-[12px]"><LineSample style={e.lineStyle} width={24} />{relText(e)}</div>}
                  </td>
                  <td className="r num">{sol(n.marketCapLamports)}</td>
                  <td className="r num">{sol(n.volume24hLamports)}</td>
                  <td className="r"><Delta bps={n.change24hBps} /></td>
                  <td>{n.type === 'COIN' && n.mint ? <Link className="text-iris-strong hover:underline" href={`/coins/${n.mint}`}>Coin</Link> : n.slug ? <Link className="text-iris-strong hover:underline" href={`/humans/${n.slug}`}>Profile</Link> : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <section className="panel overflow-x-auto">
        <table className="data-table min-w-[860px]">
          <caption className="px-3 pt-3 text-left text-[13px] font-semibold text-fg">Relationships · {edges.length} <span className="font-normal text-subtle">(revoked links are kept for the audit trail)</span></caption>
          <thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col">Relationship type</th><th scope="col">Status</th><th scope="col">Line style</th><th scope="col">Since</th><th scope="col">Revoked</th><th scope="col">Authorization</th></tr></thead>
          <tbody>
            {edges.map((e) => (
              <tr key={e.id} className={cx(e.lineStyle === 'revoked' && 'text-muted')}>
                <td className="text-[12.5px]">{name(e.source)}</td>
                <td className="text-[12.5px]">{name(e.target)}</td>
                <td className="text-[12px]">{e.relationshipType === 'COIN_ASSOCIATION' ? 'Coin association' : 'Collaboration'}</td>
                <td className="text-[12px]">{relText(e)}</td>
                <td><span className="inline-flex items-center gap-1.5 text-[12px]"><LineSample style={e.lineStyle} width={24} />{LINE_STYLE[e.lineStyle].label}</span></td>
                <td className="whitespace-nowrap text-[12px]">{dateOnly(e.since)}</td>
                <td className="whitespace-nowrap text-[12px]">{e.revokedAt ? dateOnly(e.revokedAt) : '—'}</td>
                <td className="num text-[11.5px]" title={e.authorizationId ?? undefined}>{e.authorizationId ? shortKey(e.authorizationId, 6) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
