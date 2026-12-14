/**
 * Attention providers. `sim:*` providers are SIMULATED: deterministic seeded noise per human,
 * clearly labelled as such everywhere they surface. The only real provider is Wikimedia
 * Pageviews (public REST API), used solely for humans that have `wikipediaArticle` set and
 * only when ENABLE_WIKIMEDIA=true.
 */
import { hash01 } from '../util';
import type { ComponentKey } from './model';

export interface AttentionHuman { slug: string; category: string; wikipediaArticle: string | null }
export interface ProviderReading { value: number; sourceTimestamp: Date }

export interface AttentionProvider {
  id: string;
  metric: string;
  unit: string;
  simulated: boolean;
  component: ComponentKey;
  weight: number;
  /** false when this provider is not expected to report for the human (does not count against coverage) */
  appliesTo(human: AttentionHuman): boolean;
  /** null = the source did not report (a "miss"); coverage and confidence drop accordingly */
  fetch(human: AttentionHuman, at?: Date): Promise<ProviderReading | null>;
}

const HOUR = 3_600_000;

function smoothNoise(seed: string, x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = hash01(`${seed}|${i}`) * 2 - 1;
  const b = hash01(`${seed}|${i + 1}`) * 2 - 1;
  const s = f * f * (3 - 2 * f);
  return a + (b - a) * s;
}

/** Deterministic multi-octave walk: same (provider, human, time) -> same value, so history can be backfilled. */
export function simulatedValue(providerId: string, slug: string, tMs: number): number {
  const seed = `${providerId}|${slug}`;
  const base = 10 ** (3 + 3 * hash01(`${seed}|base`));
  const days = tMs / 86_400_000;
  const n = 0.6 * smoothNoise(`${seed}|30d`, days / 30) + 0.45 * smoothNoise(`${seed}|7d`, days / 7) + 0.3 * smoothNoise(`${seed}|1d`, days) + 0.1 * smoothNoise(`${seed}|3h`, days * 8);
  return Math.max(1, Math.round(base * Math.exp(n)));
}

export const SIM_MISS_RATE = 0.06;

function simProvider(id: string, metric: string, unit: string, weight: number): AttentionProvider {
  return {
    id, metric, unit, simulated: true, component: 'attention', weight,
    appliesTo: () => true,
    async fetch(human, at = new Date()) {
      const t = at.getTime();
      // occasionally "miss" for an hour so coverage and confidence vary like a real feed
      if (hash01(`${id}|${human.slug}|miss|${Math.floor(t / HOUR)}`) < SIM_MISS_RATE) return null;
      return { value: simulatedValue(id, human.slug, t), sourceTimestamp: new Date(Math.floor(t / 60_000) * 60_000) };
    },
  };
}

export function wikimediaProvider(fetchImpl: typeof fetch = fetch): AttentionProvider {
  const cache = new Map<string, { at: number; reading: ProviderReading | null }>();
  return {
    id: 'wikimedia:pageviews', metric: 'encyclopedia-pageviews', unit: 'views/day', simulated: false, component: 'attention', weight: 0.15,
    appliesTo: (h) => !!h.wikipediaArticle,
    async fetch(human) {
      if (!human.wikipediaArticle) return null;
      const hit = cache.get(human.wikipediaArticle);
      if (hit && Date.now() - hit.at < HOUR) return hit.reading;
      const day = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '');
      const end = new Date(Date.now() - 86_400_000), start = new Date(Date.now() - 4 * 86_400_000);
      const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${encodeURIComponent(human.wikipediaArticle)}/daily/${day(start)}/${day(end)}`;
      let reading: ProviderReading | null = null;
      try {
        // generic client identification only — no user or project details leave the process
        const res = await fetchImpl(url, { headers: { 'user-agent': 'attention-pipeline/0.1 (generic client)', accept: 'application/json' }, signal: AbortSignal.timeout(5_000) });
        if (res.ok) {
          const body = (await res.json()) as { items?: { views: number; timestamp: string }[] };
          const last = body.items?.[body.items.length - 1];
          if (last && Number.isFinite(last.views)) {
            const ts = last.timestamp;
            reading = { value: last.views, sourceTimestamp: new Date(`${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T00:00:00Z`) };
          }
        }
      } catch { reading = null; }
      cache.set(human.wikipediaArticle, { at: Date.now(), reading });
      return reading;
    },
  };
}

export function defaultProviders(opts: { enableWikimedia: boolean; allowSimulated: boolean }): AttentionProvider[] {
  const out: AttentionProvider[] = [];
  if (opts.allowSimulated) {
    out.push(
      simProvider('sim:search-interest', 'search-interest', 'index', 0.35),
      simProvider('sim:video-views', 'video-views', 'views/day', 0.25),
      simProvider('sim:social-mentions', 'social-mentions', 'mentions/day', 0.25),
      simProvider('sim:encyclopedia-pageviews', 'encyclopedia-pageviews', 'views/day', 0.15),
    );
  }
  if (opts.enableWikimedia) out.push(wikimediaProvider());
  return out;
}

/** In-platform sources (always real: they come from indexed chain data). */
export const INTERNAL_SOURCES = [
  { id: 'kintra:ecosystem-coins', metric: 'linked-coins', unit: 'coins', component: 'community' as const },
  { id: 'kintra:traders-24h', metric: 'distinct-traders-24h', unit: 'wallets', component: 'community' as const },
  { id: 'kintra:holders', metric: 'holders', unit: 'wallets', component: 'community' as const },
  { id: 'kintra:volume-24h', metric: 'volume-24h', unit: 'SOL', component: 'market' as const },
  { id: 'kintra:liquidity', metric: 'liquidity', unit: 'SOL', component: 'market' as const },
];
