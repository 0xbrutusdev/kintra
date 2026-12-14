/**
 * LOCALNET demo personas. Their keys are derived from public labels with `keypairFromSeed`,
 * so they are NOT secret and must never exist on any real cluster. The web app offers them
 * in the localnet wallet switcher so every role can be exercised end to end.
 */
export const OPERATOR_SEED = 'operator';
export const humanAuthoritySeed = (slug: string) => `human:${slug}`;

/** A seeded, identity-verified human whose authority wallet is the 'human' demo persona. */
export const DEMO_VERIFIED_HUMAN_SLUG = 'mira-okafor';

export const DEMO_PERSONAS = [
  { id: 'trader', label: 'Demo trader', seed: 'demo:trader', description: 'Funded wallet for buying and selling.' },
  { id: 'creator', label: 'Demo launcher', seed: 'demo:creator', description: 'Community launcher holding a live TOKEN_ASSOCIATION authorization from Mira Okafor.' },
  { id: 'human', label: 'Mira Okafor (verified authority)', seed: humanAuthoritySeed(DEMO_VERIFIED_HUMAN_SLUG), description: 'Verified profile authority: approve associations, revoke, claim human-vault rewards.' },
  { id: 'operator', label: 'Platform operator', seed: OPERATOR_SEED, description: 'Admin console: claim review, moderation, pause.' },
] as const;
export type DemoPersonaId = (typeof DEMO_PERSONAS)[number]['id'];
