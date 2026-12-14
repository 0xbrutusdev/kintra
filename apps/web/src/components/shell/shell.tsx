'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DropdownMenu } from 'radix-ui';
import {
  Activity, BookOpen, ChevronDown, CircleUser, Coins, Droplets, FlaskConical, Gauge, Gift, LayoutDashboard, LogOut, Menu, Network,
  PenTool, Rocket, Search, ShieldCheck, Sparkles, UserRound, Wallet, X, Zap,
} from 'lucide-react';
import { DEMO_PERSONAS, LAMPORTS_PER_SOL } from '@kintra/shared';
import { useApi } from '@/lib/api';
import { shortKey, sol } from '@/lib/format';
import { useRealtime } from '@/lib/realtime';
import { useWallet } from '@/lib/wallet';
import { useTxFlow } from '../tx/tx-flow';
import { Avatar, TokenGlyph } from '../domain';
import { Badge, Button, cx, Modal, Tip } from '../ui';

const PRIMARY = [
  { href: '/', label: 'Overview', icon: LayoutDashboard },
  { href: '/humans', label: 'Humans', icon: UserRound },
  { href: '/markets', label: 'Markets', icon: Coins },
  { href: '/ecosystems', label: 'Ecosystems', icon: Network },
  { href: '/pulse', label: 'Pulse', icon: Activity },
  { href: '/launch', label: 'Launch', icon: Rocket },
] as const;
const SECONDARY = [
  { href: '/portfolio', label: 'Portfolio', icon: Wallet },
  { href: '/rewards', label: 'Rewards', icon: Gift },
  { href: '/studio', label: 'Studio', icon: PenTool },
  { href: '/docs', label: 'Docs', icon: BookOpen },
] as const;

function Wordmark() {
  return (
    <Link href="/" className="flex items-center gap-2.5" aria-label="KINTRA home">
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r="3.2" fill="var(--color-iris)" />
        <circle cx="12" cy="12" r="7" fill="none" stroke="var(--color-silver)" strokeOpacity="0.55" strokeWidth="1" />
        <circle cx="12" cy="12" r="10.6" fill="none" stroke="var(--color-silver)" strokeOpacity="0.22" strokeWidth="1" strokeDasharray="2 3" />
        <circle cx="19" cy="12" r="1.5" fill="var(--color-silver)" />
        <circle cx="5.2" cy="5.6" r="1.1" fill="var(--color-iris-strong)" />
      </svg>
      <span className="text-[15px] font-semibold tracking-[0.22em] text-fg">KINTRA</span>
    </Link>
  );
}

function NavLink({ href, label, icon: Icon, onNavigate }: { href: string; label: string; icon: typeof Activity; onNavigate?: () => void }) {
  const path = usePathname();
  const active = href === '/' ? path === '/' : path === href || path.startsWith(href + '/') || (href === '/markets' && path.startsWith('/coins'));
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cx('group relative flex items-center gap-2.5 rounded-sm px-2.5 py-2 text-[13px] transition-colors',
        active ? 'bg-surface-3 text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg')}
    >
      {active && <span className="absolute -left-3 top-1.5 bottom-1.5 w-0.5 rounded-full bg-iris" aria-hidden />}
      <Icon className={cx('size-4', active ? 'text-iris-strong' : 'text-subtle group-hover:text-muted')} aria-hidden />
      {label}
    </Link>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const w = useWallet();
  return (
    <nav aria-label="Main" className="flex h-full flex-col gap-6 px-3 py-4">
      <div className="px-2.5 pt-1"><Wordmark /></div>
      <div className="space-y-0.5">{PRIMARY.map((n) => <NavLink key={n.href} {...n} onNavigate={onNavigate} />)}</div>
      <div>
        <div className="eyebrow mb-1.5 px-2.5">You</div>
        <div className="space-y-0.5">
          {SECONDARY.map((n) => <NavLink key={n.href} {...n} onNavigate={onNavigate} />)}
          {w.isAdmin && <NavLink href="/admin" label="Review console" icon={ShieldCheck} onNavigate={onNavigate} />}
          <NavLink href="/status" label="System status" icon={Gauge} onNavigate={onNavigate} />
        </div>
      </div>
      <div className="mt-auto rounded-md border border-dashed border-warn/30 bg-warn-wash p-3 text-[11px] leading-relaxed text-silver">
        <div className="mb-1 flex items-center gap-1.5 font-semibold text-warn"><FlaskConical className="size-3.5" aria-hidden /> Localnet simulation</div>
        Simulated cluster, fictional profiles, test balances. No real assets. Nothing here is investment advice.
      </div>
    </nav>
  );
}

// ---------- command palette ----------

function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [cursor, setCursor] = useState(0);
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 140); return () => clearTimeout(t); }, [q]);
  useEffect(() => { if (!open) { setQ(''); setCursor(0); } }, [open]);
  const res = useApi('search', { query: { q: debounced } }, { enabled: open && debounced.length > 0, staleTime: 10_000 });

  const items = useMemo(() => {
    const pages = [...PRIMARY, ...SECONDARY].filter((p) => !debounced || p.label.toLowerCase().includes(debounced.toLowerCase()))
      .map((p) => ({ key: `p:${p.href}`, href: p.href, node: <><p.icon className="size-4 text-subtle" aria-hidden /><span>{p.label}</span><span className="ml-auto text-[10px] text-subtle">Page</span></> }));
    const humans = (res.data?.humans ?? []).map((h) => ({ key: `h:${h.slug}`, href: `/humans/${h.slug}`, node: <><Avatar seed={h.avatarSeed} name={h.displayName} size={20} /><span>{h.displayName}</span>{h.symbol && <span className="num text-[11px] text-subtle">{h.symbol}</span>}<span className="ml-auto text-[10px] text-subtle">Human</span></> }));
    const coins = (res.data?.coins ?? []).map((c) => ({ key: `c:${c.mint}`, href: `/coins/${c.mint}`, node: <><TokenGlyph seed={c.imageSeed} symbol={c.symbol} size={20} /><span>{c.name}</span><span className="num text-[11px] text-subtle">{c.symbol}</span><span className="ml-auto text-[10px] text-subtle">Coin · {c.humanName}</span></> }));
    return [...humans, ...coins, ...pages];
  }, [res.data, debounced]);
  useEffect(() => setCursor(0), [items.length]);

  const go = (href: string) => { onOpenChange(false); router.push(href); };
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Search KINTRA" description="Humans, community coins and pages" size="md">
      <div className="-m-5">
        <div className="flex items-center gap-2 border-b border-line px-4">
          <Search className="size-4 text-subtle" aria-hidden />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(items.length - 1, c + 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(0, c - 1)); }
              if (e.key === 'Enter' && items[cursor]) go(items[cursor]!.href);
            }}
            placeholder="Search a person, a coin, a symbol…"
            aria-label="Search"
            role="combobox"
            aria-expanded
            aria-controls="cmd-list"
            className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-subtle"
          />
        </div>
        <ul id="cmd-list" role="listbox" className="max-h-80 overflow-y-auto p-1.5">
          {items.length === 0 && <li className="px-3 py-6 text-center text-xs text-muted">{res.isFetching ? 'Searching…' : 'No matches'}</li>}
          {items.map((it, i) => (
            <li key={it.key} role="option" aria-selected={i === cursor}>
              <button onMouseEnter={() => setCursor(i)} onClick={() => go(it.href)} className={cx('flex w-full items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-[13px]', i === cursor ? 'bg-surface-3 text-fg' : 'text-silver')}>
                {it.node}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

// ---------- wallet ----------

function ConnectDialog() {
  const w = useWallet();
  const ICONS = { trader: Zap, creator: Rocket, human: CircleUser, operator: ShieldCheck } as const;
  return (
    <Modal open={w.connectOpen} onOpenChange={(o) => (o ? w.openConnect() : w.closeConnect())} title="Connect a localnet wallet" description="Keys stay in this browser. The server never holds or uses your key.">
      <div className="eyebrow mb-2">Demo personas</div>
      <ul className="space-y-1.5">
        {DEMO_PERSONAS.map((p) => {
          const Icon = ICONS[p.id];
          return (
            <li key={p.id}>
              <button onClick={() => w.connectPersona(p.id)} className="panel-raised flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors hover:border-iris/50 hover:bg-surface-3">
                <Icon className="mt-0.5 size-4 shrink-0 text-iris-strong" aria-hidden />
                <span>
                  <span className="block text-[13px] font-medium">{p.label}</span>
                  <span className="block text-[11px] leading-relaxed text-muted">{p.description}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="hairline my-4" />
      <Button className="w-full" onClick={w.createBurner}><Sparkles className="size-3.5" aria-hidden /> Generate a fresh burner wallet</Button>
      <p className="mt-3 text-[11px] leading-relaxed text-subtle">
        Persona keys are derived from public labels and burner keys live in localStorage — both exist only on the simulated cluster and can never hold real assets.
      </p>
    </Modal>
  );
}

function WalletMenu() {
  const w = useWallet();
  const tx = useTxFlow();
  if (!w.ready) return <div className="skeleton h-9 w-32" />;
  if (!w.publicKey) return <Button variant="primary" onClick={w.openConnect}><Wallet className="size-3.5" aria-hidden /> Connect</Button>;
  const lamports = w.balances?.lamports;
  const faucet = () => void tx.run({ title: 'Localnet faucet', description: 'Credits 25 test SOL to your wallet on the simulated cluster.', instructions: [{ ix: 'faucet.airdrop', args: { lamports: String(25n * LAMPORTS_PER_SOL) } }], confirmLabel: 'Request 25 SOL' });
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="flex h-9 items-center gap-2 rounded-sm border border-line-strong bg-surface-2 pl-2 pr-2.5 text-[13px] transition-colors hover:bg-surface-3">
        <Avatar seed={w.publicKey} name={w.label ?? 'W'} size={20} />
        <span className="num hidden sm:inline">{lamports !== undefined ? `${sol(lamports, { maxFrac: 3 })} SOL` : '…'}</span>
        <span className="num text-muted">{shortKey(w.publicKey)}</span>
        <ChevronDown className="size-3.5 text-subtle" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="z-[60] w-64 rounded-md border border-line-strong bg-surface-2 p-1.5 text-[13px] shadow-pop animate-fade-in">
          <div className="px-2.5 py-2">
            <div className="font-medium">{w.label}</div>
            <div className="num mt-0.5 break-all text-[10.5px] text-subtle">{w.publicKey}</div>
            <div className="mt-2 flex items-center gap-1.5">
              {w.session ? <Badge tone="up" icon={<ShieldCheck />}>Signed in</Badge> : <Badge tone="neutral" dashed>Not signed in</Badge>}
              {w.isAdmin && <Badge tone="iris">Admin</Badge>}
            </div>
          </div>
          <DropdownMenu.Separator className="my-1 h-px bg-line" />
          {!w.session && <MenuItem onSelect={() => void w.signIn()} icon={<ShieldCheck />}>Sign in with wallet</MenuItem>}
          <MenuItem onSelect={faucet} icon={<Droplets />}>Faucet · 25 test SOL</MenuItem>
          <MenuItem onSelect={w.openConnect} icon={<CircleUser />}>Switch wallet</MenuItem>
          {w.session && <MenuItem onSelect={() => void w.signOut()} icon={<LogOut />}>Sign out</MenuItem>}
          <MenuItem onSelect={w.disconnect} icon={<X />}>Disconnect</MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function MenuItem({ children, onSelect, icon }: { children: ReactNode; onSelect: () => void; icon: ReactNode }) {
  return (
    <DropdownMenu.Item onSelect={onSelect} className="flex cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-silver outline-none data-[highlighted]:bg-surface-4 data-[highlighted]:text-fg [&_svg]:size-3.5 [&_svg]:text-subtle">
      {icon}{children}
    </DropdownMenu.Item>
  );
}

function LiveIndicator() {
  const rt = useRealtime();
  const label = rt.state === 'live' ? 'Realtime connected' : rt.state === 'connecting' ? 'Connecting to realtime gateway…' : 'Realtime offline — data may be delayed';
  return (
    <Tip content={label}>
      <Link href="/status" className="hidden items-center gap-1.5 rounded-sm px-2 py-1.5 text-[11px] text-muted hover:bg-surface-2 md:flex" aria-label={label}>
        <span className={cx('size-1.5 rounded-full', rt.state === 'live' ? 'bg-up animate-pulse-dot' : rt.state === 'connecting' ? 'bg-warn' : 'bg-down')} aria-hidden />
        <span>{rt.state === 'live' ? 'Live' : rt.state === 'connecting' ? 'Connecting' : 'Offline'}</span>
        {rt.slot != null && <span className="num text-subtle">{rt.slot.toLocaleString()}</span>}
      </Link>
    </Tip>
  );
}

function MotionToggle() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => { setReduced(localStorage.getItem('kintra.motion') === 'reduced'); }, []);
  useEffect(() => { document.documentElement.dataset.motion = reduced ? 'reduced' : 'full'; }, [reduced]);
  return (
    <button
      onClick={() => { const n = !reduced; setReduced(n); localStorage.setItem('kintra.motion', n ? 'reduced' : 'full'); }}
      aria-pressed={reduced}
      className="text-[11px] text-subtle underline-offset-2 hover:text-muted hover:underline"
    >
      {reduced ? 'Motion: reduced' : 'Reduce motion'}
    </button>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [palette, setPalette] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((o) => !o); }
      if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName ?? '')) { e.preventDefault(); setPalette(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-sm focus:bg-iris focus:px-3 focus:py-2 focus:text-ink">Skip to content</a>

      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[216px] border-r border-line bg-surface-1/60 lg:block"><Sidebar /></aside>

      {drawer && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button aria-label="Close menu" className="absolute inset-0 bg-black/70" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 w-[240px] border-r border-line bg-surface-1 animate-fade-in"><Sidebar onNavigate={() => setDrawer(false)} /></aside>
        </div>
      )}

      <div className="lg:pl-[216px]">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-ink/85 px-4 backdrop-blur-md sm:px-6">
          <button className="rounded-sm p-1.5 text-muted hover:bg-surface-2 lg:hidden" aria-label="Open menu" onClick={() => setDrawer(true)}><Menu className="size-5" /></button>
          <div className="lg:hidden"><Wordmark /></div>
          <button
            onClick={() => setPalette(true)}
            className="ml-auto flex h-9 w-9 items-center justify-center gap-2 rounded-sm border border-line bg-surface-1 text-[13px] text-subtle transition-colors hover:border-line-strong hover:text-muted sm:ml-0 sm:w-72 sm:justify-start sm:px-3"
            aria-label="Search (Ctrl K)"
          >
            <Search className="size-4" aria-hidden />
            <span className="hidden sm:inline">Search humans, coins…</span>
            <kbd className="num ml-auto hidden rounded-xs border border-line-strong px-1.5 py-0.5 text-[10px] sm:inline">Ctrl K</kbd>
          </button>
          <div className="flex items-center gap-2 sm:ml-auto">
            <LiveIndicator />
            <WalletMenu />
          </div>
        </header>

        <main id="main" ref={mainRef} className="backdrop-bloom min-h-[calc(100dvh-56px)]">
          <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 sm:py-8">{children}</div>
          <footer className="mx-auto mt-10 w-full max-w-[1400px] border-t border-line px-4 py-6 text-[11px] leading-relaxed text-subtle sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-3xl">
                KINTRA localnet build. A token linked to a profile is not an endorsement by that person — check each relationship label. Attention metrics are descriptive, not predictions. Community coins are high-risk and can lose all value.
              </p>
              <MotionToggle />
            </div>
          </footer>
        </main>
      </div>

      <CommandPalette open={palette} onOpenChange={setPalette} />
      <ConnectDialog />
    </div>
  );
}
