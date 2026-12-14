/**
 * Local watchlist (spec 07 §3). Stored in localStorage only — never sent to the API.
 *
 *   const { items, has, toggle } = useWatchlist();
 *   <StarButton item={{ kind: 'human', key: slug, label, seed }} />
 */
'use client';

import { Star } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { cx, Tip } from '@/components/ui';

const KEY = 'kintra.watchlist.v1';
const EVENT = 'kintra:watchlist';

export interface WatchItem {
  kind: 'human' | 'coin';
  /** human slug or coin mint */
  key: string;
  label: string;
  seed: string;
  symbol?: string | null;
  addedAt?: string;
}

function read(): WatchItem[] {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as WatchItem[]) : [];
    return Array.isArray(v) ? v.filter((x) => x && (x.kind === 'human' || x.kind === 'coin') && typeof x.key === 'string') : [];
  } catch {
    return [];
  }
}

function write(items: WatchItem[]) {
  try { localStorage.setItem(KEY, JSON.stringify(items)); } catch { /* quota / private mode */ }
  window.dispatchEvent(new Event(EVENT));
}

export function useWatchlist() {
  const [items, setItems] = useState<WatchItem[]>([]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const sync = () => setItems(read());
    sync();
    setReady(true);
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(EVENT, sync); window.removeEventListener('storage', sync); };
  }, []);
  const has = useCallback((kind: WatchItem['kind'], key: string) => items.some((i) => i.kind === kind && i.key === key), [items]);
  const toggle = useCallback((item: WatchItem) => {
    const cur = read();
    const exists = cur.some((i) => i.kind === item.kind && i.key === item.key);
    write(exists ? cur.filter((i) => !(i.kind === item.kind && i.key === item.key)) : [{ ...item, addedAt: new Date().toISOString() }, ...cur].slice(0, 60));
  }, []);
  const remove = useCallback((kind: WatchItem['kind'], key: string) => write(read().filter((i) => !(i.kind === kind && i.key === key))), []);
  return { items, ready, has, toggle, remove };
}

export function StarButton({ item, className, size = 'sm' }: { item: WatchItem; className?: string; size?: 'sm' | 'md' }) {
  const { has, toggle } = useWatchlist();
  const on = has(item.kind, item.key);
  const label = on ? `Remove ${item.label} from watchlist` : `Add ${item.label} to watchlist`;
  return (
    <Tip content={on ? 'On your watchlist' : 'Add to watchlist'}>
      <button
        type="button"
        aria-pressed={on}
        aria-label={label}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggle(item); }}
        className={cx('inline-flex items-center justify-center rounded-sm transition-colors hover:bg-surface-3',
          size === 'md' ? 'size-8' : 'size-7', on ? 'text-warn' : 'text-subtle hover:text-fg', className)}
      >
        <Star className={size === 'md' ? 'size-4' : 'size-3.5'} fill={on ? 'currentColor' : 'none'} aria-hidden />
      </button>
    </Tip>
  );
}
