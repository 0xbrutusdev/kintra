/**
 * Launch Studio wizard model: form state (human-unit strings), conversion to the raw-unit
 * LaunchInput contract (bigint only), step definitions and issue → step mapping.
 */
import {
  COIN_CURVE_BOUNDS, COIN_CURVE_PRESETS, DEFAULT_SLIPPAGE_BPS, SOL_DECIMALS, TOKEN_DECIMALS, formatUnits, parseUnits, zLaunchInput,
  type CoinCurvePreset, type LaunchInput,
} from '@kintra/shared';

export type Relationship = 'COMMUNITY_ASSOCIATED' | 'AUTHORIZED';
export type PresetChoice = CoinCurvePreset | 'custom';

export interface LaunchForm {
  humanSlug: string;
  relationship: Relationship;
  authorizationId: string | null;
  disclosureAccepted: boolean;
  name: string;
  symbol: string;
  description: string;
  imageSeed: string;
  links: { label: string; url: string }[];
  preset: PresetChoice;
  /** whole human-token units, decimal string */
  virtualReserve: string;
  /** whole human-token units, decimal string */
  graduationThreshold: string;
  feeBps: number;
  /** whole SOL, decimal string ('' = none) */
  initialBuySol: string;
  slippageBps: number;
}

export const randomSeed = () => Math.random().toString(36).slice(2, 12);

export function presetForm(p: CoinCurvePreset): Pick<LaunchForm, 'preset' | 'virtualReserve' | 'graduationThreshold'> {
  const c = COIN_CURVE_PRESETS[p];
  return { preset: p, virtualReserve: formatUnits(c.virtualQuoteReserve, TOKEN_DECIMALS), graduationThreshold: formatUnits(c.graduationThreshold, TOKEN_DECIMALS) };
}

export function defaultForm(humanSlug = ''): LaunchForm {
  return {
    humanSlug,
    relationship: 'COMMUNITY_ASSOCIATED',
    authorizationId: null,
    disclosureAccepted: false,
    name: '',
    symbol: '',
    description: '',
    // fixed on first render so server and client HTML match; the wizard randomises it after mount
    imageSeed: 'kintra-launch',
    links: [],
    ...presetForm('standard'),
    feeBps: COIN_CURVE_BOUNDS.allowedFeeBps.includes(100) ? 100 : COIN_CURVE_BOUNDS.allowedFeeBps[0]!,
    initialBuySol: '',
    slippageBps: DEFAULT_SLIPPAGE_BPS,
  };
}

/** Restore a form from a (partial, raw-unit) draft input. */
export function formFromDraft(input: Partial<LaunchInput>): LaunchForm {
  const f = defaultForm(input.humanSlug ?? '');
  if (input.relationship) f.relationship = input.relationship;
  if (input.authorizationId !== undefined) f.authorizationId = input.authorizationId;
  if (input.disclosureAccepted !== undefined) f.disclosureAccepted = input.disclosureAccepted;
  if (input.name !== undefined) f.name = input.name;
  if (input.symbol !== undefined) f.symbol = input.symbol;
  if (input.description !== undefined) f.description = input.description;
  if (input.imageSeed) f.imageSeed = input.imageSeed;
  if (input.links) f.links = input.links.map((l) => ({ ...l }));
  if (input.curve) {
    f.virtualReserve = formatUnits(input.curve.virtualQuoteReserve, TOKEN_DECIMALS);
    f.graduationThreshold = formatUnits(input.curve.graduationThreshold, TOKEN_DECIMALS);
    f.feeBps = input.curve.feeBps;
    const match = (Object.keys(COIN_CURVE_PRESETS) as CoinCurvePreset[]).find((k) =>
      COIN_CURVE_PRESETS[k].virtualQuoteReserve.toString() === input.curve!.virtualQuoteReserve
      && COIN_CURVE_PRESETS[k].graduationThreshold.toString() === input.curve!.graduationThreshold);
    f.preset = match ?? 'custom';
  }
  if (input.initialBuyLamports && input.initialBuyLamports !== '0') f.initialBuySol = formatUnits(input.initialBuyLamports, SOL_DECIMALS);
  if (input.slippageBps !== undefined) f.slippageBps = input.slippageBps;
  return f;
}

export interface FieldIssue { field: string; message: string }

function tryParse(v: string, decimals: number): bigint | null {
  try { return parseUnits(v, decimals); } catch { return null; }
}

/**
 * Build the contract input. Unit-conversion problems are reported as local issues;
 * schema problems (symbol pattern, lengths, URLs) come from the shared zod schema.
 */
export function buildInput(f: LaunchForm): { input: LaunchInput | null; partial: Partial<LaunchInput>; issues: FieldIssue[] } {
  const issues: FieldIssue[] = [];
  const vqr = tryParse(f.virtualReserve, TOKEN_DECIMALS);
  const thr = tryParse(f.graduationThreshold, TOKEN_DECIMALS);
  if (vqr === null) issues.push({ field: 'curve.virtualQuoteReserve', message: 'Enter a number of human tokens (up to 6 decimals).' });
  if (thr === null) issues.push({ field: 'curve.graduationThreshold', message: 'Enter a number of human tokens (up to 6 decimals).' });
  if (vqr !== null && (vqr < COIN_CURVE_BOUNDS.minVirtualQuoteReserve || vqr > COIN_CURVE_BOUNDS.maxVirtualQuoteReserve)) {
    issues.push({ field: 'curve.virtualQuoteReserve', message: `Must be between ${formatUnits(COIN_CURVE_BOUNDS.minVirtualQuoteReserve, TOKEN_DECIMALS)} and ${formatUnits(COIN_CURVE_BOUNDS.maxVirtualQuoteReserve, TOKEN_DECIMALS)} human tokens.` });
  }
  if (vqr !== null && thr !== null && (thr < vqr * COIN_CURVE_BOUNDS.minThresholdMultiple || thr > vqr * COIN_CURVE_BOUNDS.maxThresholdMultiple)) {
    issues.push({ field: 'curve.graduationThreshold', message: `Must be ${COIN_CURVE_BOUNDS.minThresholdMultiple}×–${COIN_CURVE_BOUNDS.maxThresholdMultiple}× the virtual reserve (${formatUnits(vqr * COIN_CURVE_BOUNDS.minThresholdMultiple, TOKEN_DECIMALS)} – ${formatUnits(vqr * COIN_CURVE_BOUNDS.maxThresholdMultiple, TOKEN_DECIMALS)}).` });
  }
  if (!COIN_CURVE_BOUNDS.allowedFeeBps.includes(f.feeBps)) issues.push({ field: 'curve.feeBps', message: 'Choose one of the allowed fee levels.' });
  const buy = f.initialBuySol.trim() === '' ? 0n : tryParse(f.initialBuySol, SOL_DECIMALS);
  if (buy === null) issues.push({ field: 'initialBuyLamports', message: 'Enter an amount of SOL (up to 9 decimals).' });
  if (f.relationship === 'COMMUNITY_ASSOCIATED' && !f.disclosureAccepted) {
    issues.push({ field: 'disclosureAccepted', message: 'Acknowledge the public disclosure to launch an unofficial coin.' });
  }
  if (f.relationship === 'AUTHORIZED' && !f.authorizationId) {
    issues.push({ field: 'authorizationId', message: 'An authorized launch needs a live TOKEN_ASSOCIATION authorization from this human.' });
  }
  if (!f.humanSlug) issues.push({ field: 'humanSlug', message: 'Select the human this coin is associated with.' });

  const links = f.links.filter((l) => l.label.trim() || l.url.trim()).map((l) => ({ label: l.label.trim(), url: l.url.trim() }));
  const partial: Partial<LaunchInput> = {
    humanSlug: f.humanSlug || undefined,
    relationship: f.relationship,
    authorizationId: f.relationship === 'AUTHORIZED' ? f.authorizationId : null,
    name: f.name,
    symbol: f.symbol,
    description: f.description,
    imageSeed: f.imageSeed,
    links,
    curve: vqr !== null && thr !== null ? { virtualQuoteReserve: vqr.toString(), graduationThreshold: thr.toString(), feeBps: f.feeBps } : undefined,
    initialBuyLamports: (buy ?? 0n).toString(),
    slippageBps: f.slippageBps,
    disclosureAccepted: f.disclosureAccepted,
  };

  const parsed = zLaunchInput.safeParse(partial);
  if (!parsed.success) {
    for (const iss of parsed.error.issues) {
      const field = iss.path.map(String).join('.');
      if (field === 'humanSlug' && !f.humanSlug) continue; // already reported in plain language
      if (field.startsWith('curve') && partial.curve === undefined) continue;
      issues.push({ field, message: friendly(field, iss.message) });
    }
  }
  return { input: parsed.success && issues.length === 0 ? parsed.data : null, partial, issues };
}

function friendly(field: string, msg: string): string {
  if (field === 'name') return 'Name is required (1–40 characters).';
  if (field === 'symbol') return 'Symbol must be 2–10 uppercase letters or digits.';
  if (field === 'description') return 'Description can be at most 600 characters.';
  if (field.startsWith('links') && field.endsWith('url')) return 'Enter a full URL, e.g. https://example.com (max 200 characters).';
  if (field.startsWith('links') && field.endsWith('label')) return 'Link label can be at most 30 characters.';
  return msg;
}

/**
 * Input used only to ask the server for a validation/preview quote before every field is filled in:
 * empty name/symbol are replaced with placeholders, and issues for those fields are ignored.
 */
export function previewInput(partial: Partial<LaunchInput>): { input: LaunchInput; placeholders: Set<string> } | null {
  const placeholders = new Set<string>();
  const p = { ...partial };
  if (!p.name) { p.name = 'Untitled coin'; placeholders.add('name'); }
  if (!p.symbol || !/^[A-Z0-9]{2,10}$/.test(p.symbol)) { p.symbol = 'DRAFT'; placeholders.add('symbol'); }
  const parsed = zLaunchInput.safeParse(p);
  return parsed.success ? { input: parsed.data, placeholders } : null;
}

// ---------- steps ----------

export const STEPS = [
  { n: 1, key: 'human', title: 'Human & relationship', short: 'Human' },
  { n: 2, key: 'identity', title: 'Token identity & metadata', short: 'Identity' },
  { n: 3, key: 'supply', title: 'Supply & allocation', short: 'Supply' },
  { n: 4, key: 'curve', title: 'Curve & pool', short: 'Curve' },
  { n: 5, key: 'fees', title: 'Fee configuration', short: 'Fees' },
  { n: 6, key: 'allocation', title: 'Community allocation', short: 'Allocation' },
  { n: 7, key: 'preview', title: 'Preview', short: 'Preview' },
  { n: 8, key: 'simulate', title: 'Simulate', short: 'Simulate' },
  { n: 9, key: 'sign', title: 'Sign & launch', short: 'Sign' },
  { n: 10, key: 'publish', title: 'Confirm & publish', short: 'Publish' },
] as const;
export type StepNo = (typeof STEPS)[number]['n'];

/** Which wizard step owns an issue `field` (server or local). Unknown fields land on Preview. */
export function stepForField(field: string): StepNo {
  const [head, sub] = field.split(/[.[\]]/).filter(Boolean);
  switch (head) {
    case 'humanSlug': case 'relationship': case 'authorizationId': case 'disclosureAccepted': case 'human': return 1;
    case 'name': case 'symbol': case 'description': case 'imageSeed': case 'links': case 'uri': return 2;
    case 'supply': case 'allocation': return 3;
    case 'curve': return sub === 'feeBps' ? 5 : 4;
    case 'feeBps': case 'feeSplit': return 5;
    case 'virtualQuoteReserve': case 'graduationThreshold': return 4;
    default: return 7;
  }
}

/** DOM id of the input that owns a field, used to focus the first invalid field. */
export function inputIdForField(field: string): string {
  const [head, sub, third] = field.split(/[.[\]]/).filter(Boolean);
  if (head === 'curve') return sub === 'feeBps' ? 'lf-fee' : sub === 'graduationThreshold' ? 'lf-threshold' : 'lf-vqr';
  if (head === 'links') return `lf-link-${sub ?? 0}-${third === 'label' ? 'label' : 'url'}`;
  if (head === 'humanSlug' || head === 'human') return 'lf-human-search';
  return `lf-${head}`;
}
