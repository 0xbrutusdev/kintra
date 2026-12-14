/**
 * Pulse attention model — pure functions (spec 10). Four SEPARATE components, each 0–100:
 * attention (external), momentum (rate of change), community (in-platform participation),
 * market (on-chain activity). Nothing here is a price signal and nothing feeds pools or fees.
 */
import { ATTENTION_MODEL_VERSION, type AttentionModel } from '@kintra/shared';
import { clamp } from '../util';

export type ComponentKey = 'attention' | 'momentum' | 'community' | 'market';

/** No single source may carry more than this share of a component. */
export const MAX_SOURCE_WEIGHT = 0.5;
/** Weight a capped/missing source leaves behind is filled with this neutral score. */
export const NEUTRAL_SCORE = 50;
/** A category needs at least this many profiles before it is used as the normalisation baseline. */
export const MIN_CATEGORY_SIZE = 3;
export const COMPOSITE_WEIGHTS: Record<ComponentKey, number> = { attention: 0.4, momentum: 0.2, community: 0.2, market: 0.2 };
export const COMPOSITE_MIN_COVERAGE = 0.5;
export const COMPOSITE_FORMULA = 'composite = 0.40·attention + 0.20·momentum + 0.20·community + 0.20·market (published only when external source coverage ≥ 50%)';

export function median(values: number[]): number {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length === 0) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

/** Baseline for a raw metric: the category median when the category is large enough, else the global median. */
export function baselineFor(category: string, byCategory: Map<string, number[]>, all: number[]): number {
  const own = byCategory.get(category) ?? [];
  const b = own.length >= MIN_CATEGORY_SIZE ? median(own) : median(all);
  return b > 0 ? b : 1;
}

/** Saturating 0–100 score of a raw value against its baseline: value == baseline -> 50. */
export function normalise(value: number, baseline: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const b = baseline > 0 ? baseline : 1;
  return clamp((100 * value) / (value + b), 0, 100);
}

/**
 * Combine per-source scores into one component value.
 * Weights of the sources that reported are renormalised, then each is capped at
 * MAX_SOURCE_WEIGHT; the weight removed by the cap is given to NEUTRAL_SCORE. So a profile
 * with one reporting source can never score outside [25, 75] on that component.
 */
export function combineSources(present: { score: number; weight: number }[], expectedCount: number): { value: number; coverage: number; effectiveWeights: number[] } {
  if (present.length === 0) return { value: NEUTRAL_SCORE, coverage: 0, effectiveWeights: [] };
  const total = present.reduce((s, p) => s + p.weight, 0) || 1;
  const eff = present.map((p) => Math.min(p.weight / total, MAX_SOURCE_WEIGHT));
  const used = eff.reduce((s, w) => s + w, 0);
  const value = present.reduce((s, p, i) => s + eff[i]! * p.score, 0) + (1 - used) * NEUTRAL_SCORE;
  return { value: clamp(value, 0, 100), coverage: clamp(present.length / Math.max(1, expectedCount), 0, 1), effectiveWeights: eff };
}

/** 50 = attention unchanged versus its trailing baseline; saturates smoothly towards 0 / 100. */
export function momentumScore(recentMean: number | null, baselineMean: number | null): number {
  if (recentMean === null || baselineMean === null || baselineMean <= 0) return 50;
  return clamp(50 + 50 * Math.tanh(2 * (recentMean / baselineMean - 1)), 0, 100);
}

export function compositeScore(c: Record<ComponentKey, number>, externalCoverage: number): number | null {
  if (externalCoverage < COMPOSITE_MIN_COVERAGE) return null;
  return clamp(COMPOSITE_WEIGHTS.attention * c.attention + COMPOSITE_WEIGHTS.momentum * c.momentum + COMPOSITE_WEIGHTS.community * c.community + COMPOSITE_WEIGHTS.market * c.market, 0, 100);
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

export const ATTENTION_DISCLAIMER =
  'Attention metrics describe public interest and platform activity. They are not predictions, recommendations or price signals, and they never change pool prices, fees or execution.';

export function modelDescription(providers: { id: string; component: ComponentKey; simulated: boolean }[]): AttentionModel {
  const src = (k: ComponentKey) => providers.filter((p) => p.component === k).map((p) => `${p.id}${p.simulated ? ' (SIMULATED)' : ''}`);
  return {
    version: ATTENTION_MODEL_VERSION,
    formula: COMPOSITE_FORMULA,
    components: [
      { key: 'attention', label: 'Attention', definition: 'External public interest, 0–100.', sources: src('attention'), normalization: 'Each source: 100·v/(v+b), b = median of the source across the profile\'s category (global median when the category has fewer than 3 profiles). Sources are combined with published weights (search 0.35, video 0.25, social 0.25, encyclopedia 0.15), renormalised over the sources that reported.' },
      { key: 'momentum', label: 'Momentum', definition: 'Rate of change of attention versus its own trailing baseline; 50 = flat.', sources: ['derived from attention history'], normalization: '50 + 50·tanh(2·(mean attention last 24h ÷ mean attention trailing 7d − 1)).' },
      { key: 'community', label: 'Community activity', definition: 'Participation inside KINTRA: linked coins, distinct traders (24h) and holders, 0–100.', sources: src('community'), normalization: 'Each metric: 100·v/(v+b), b = median across all profiles; equal weights.' },
      { key: 'market', label: 'Market activity', definition: 'On-chain 24h volume and liquidity across the ecosystem, 0–100. Reported separately from attention.', sources: src('market'), normalization: 'Each metric: 100·v/(v+b), b = median across all profiles; equal weights.' },
    ],
    safeguards: [
      `Single-source cap: no source carries more than ${MAX_SOURCE_WEIGHT * 100}% of a component; the capped remainder is filled with a neutral ${NEUTRAL_SCORE}.`,
      'Saturating normalisation: a 10× spike in one raw metric cannot move its score by more than the distance to 100.',
      'Coverage and confidence are published with every snapshot; the composite is withheld when external coverage is below 50%.',
      'Components are published separately; the composite is optional and its formula and version are public.',
      'Attention never feeds prices, fees, routing or execution.',
      'Every stored snapshot keeps its model version, so historical values are never silently restated.',
    ],
    limitations: [
      'On kintra-localnet every external source is a SIMULATED, deterministic random walk — it measures nothing real.',
      'No spam/bot detection is implemented yet; in-platform metrics can be inflated by wash activity.',
      'Categories with fewer than 3 profiles fall back to the global baseline.',
      'Backfilled history approximates in-platform components from hourly trade aggregates.',
      'Weights are hypotheses that have not been backtested for manipulation or unintended incentives.',
    ],
    changelog: [{ version: ATTENTION_MODEL_VERSION, date: '2026-12-13', note: 'Initial transparent component model with optional composite.' }],
  };
}
