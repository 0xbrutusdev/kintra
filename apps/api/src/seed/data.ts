/**
 * Seed catalogue. EVERY person here is FICTIONAL — invented names and biographies for the
 * simulated localnet. They do not represent, and must not be mistaken for, real people.
 */
import type { CoinCurvePreset, HumanCategory } from '@kintra/shared';

export type SeedIdentity = 'VERIFIED' | 'UNCLAIMED' | 'REVIEW_PENDING' | 'CLAIM_REQUESTED' | 'DISPUTED';

export interface SeedHuman {
  slug: string; name: string; symbol: string; category: HumanCategory; identity: SeedIdentity; bio: string;
  /** relative trading popularity */
  weight: number;
}

export const SEED_HUMANS: SeedHuman[] = [
  { slug: 'mira-okafor', name: 'Mira Okafor', symbol: 'MIRA', category: 'musician', identity: 'VERIFIED', weight: 3, bio: 'Fictional afro-fusion vocalist and producer known for stadium-sized live loops and a fiercely loyal street team.' },
  { slug: 'dax-renner', name: 'Dax Renner', symbol: 'DAX', category: 'gamer', identity: 'VERIFIED', weight: 2.4, bio: 'Fictional speedrunner turned variety streamer who breaks one game a week and documents every glitch.' },
  { slug: 'ilse-varga', name: 'Ilse Varga', symbol: 'ILSE', category: 'scientist', identity: 'VERIFIED', weight: 1.4, bio: 'Fictional glaciologist who live-posts ice-core expeditions and explains climate data in plain language.' },
  { slug: 'tomas-quill', name: 'Tomas Quill', symbol: 'QUILL', category: 'writer', identity: 'VERIFIED', weight: 1.2, bio: 'Fictional serial novelist publishing a chapter every Friday, with plot votes decided by readers.' },
  { slug: 'juno-brask', name: 'Juno Brask', symbol: 'JUNO', category: 'creator', identity: 'VERIFIED', weight: 2, bio: 'Fictional workshop creator building absurd machines from scrapyard parts and open-sourcing every plan.' },
  { slug: 'noor-haddad', name: 'Noor Haddad', symbol: 'NOOR', category: 'chef', identity: 'UNCLAIMED', weight: 1.5, bio: 'Fictional pop-up chef reviving forgotten Levantine street recipes in borrowed kitchens.' },
  { slug: 'kenji-arlo', name: 'Kenji Arlo', symbol: 'KENJI', category: 'athlete', identity: 'UNCLAIMED', weight: 1.8, bio: 'Fictional ultra-trail runner chasing every fastest-known-time on the Pacific rim.' },
  { slug: 'sable-finch', name: 'Sable Finch', symbol: 'SABLE', category: 'artist', identity: 'UNCLAIMED', weight: 1.1, bio: 'Fictional muralist whose city-block paintings are planned in public and finished overnight.' },
  { slug: 'ravi-castell', name: 'Ravi Castell', symbol: 'RAVI', category: 'founder', identity: 'REVIEW_PENDING', weight: 1.3, bio: 'Fictional hardware founder shipping repairable phones and publishing the full bill of materials.' },
  { slug: 'odette-marlow', name: 'Odette Marlow', symbol: 'ODET', category: 'filmmaker', identity: 'DISPUTED', weight: 1, bio: 'Fictional documentary director filming a decade-long portrait of a single harbour town.' },
  { slug: 'leif-sandoval', name: 'Leif Sandoval', symbol: 'LEIF', category: 'athlete', identity: 'UNCLAIMED', weight: 0.9, bio: 'Fictional freediver and ocean-cleanup organiser logging every dive in the open.' },
  { slug: 'pia-lindqvist', name: 'Pia Lindqvist', symbol: 'PIA', category: 'musician', identity: 'CLAIM_REQUESTED', weight: 0.8, bio: 'Fictional modular-synth composer scoring silent films live in small cinemas.' },
];

/**
 * How the coin's relationship evolves:
 *  UNOFFICIAL            launched COMMUNITY_ASSOCIATED, stays that way
 *  AUTHORIZED            launched AUTHORIZED under a live grant
 *  OFFICIAL              launched unofficial, later authority grants + sets OFFICIAL_PARTNERSHIP
 *  REVOKED               launched AUTHORIZED, the authorization is later revoked
 *  EXPIRED               launched AUTHORIZED under a grant that lapses during the seeded week
 *  PENDING               unofficial with an open association request
 */
export type SeedRelationship = 'UNOFFICIAL' | 'AUTHORIZED' | 'OFFICIAL' | 'REVOKED' | 'EXPIRED' | 'PENDING';

export interface SeedCoin {
  symbol: string; name: string; human: string; creator: string; relationship: SeedRelationship; preset: CoinCurvePreset; feeBps: 50 | 100 | 200;
  /** launch time as a fraction of the seeded week */
  at: number; weight: number; description: string; pump?: boolean;
}

export const SEED_COINS: SeedCoin[] = [
  { symbol: 'LOOP', name: 'Loop Station', human: 'mira-okafor', creator: 'demo:creator', relationship: 'AUTHORIZED', preset: 'standard', feeBps: 100, at: 0.02, weight: 3, description: 'Fan collective for the live-loop sets. Launched under a scoped authorization from the profile authority.' },
  { symbol: 'STREET', name: 'Street Team', human: 'mira-okafor', creator: 'seed:creator:1', relationship: 'PENDING', preset: 'standard', feeBps: 100, at: 0.1, weight: 2, description: 'Community street-team token. The creator has asked for authorization; until granted it is unofficial.' },
  { symbol: 'ENCORE', name: 'Encore Club', human: 'mira-okafor', creator: 'seed:creator:2', relationship: 'UNOFFICIAL', preset: 'tight', feeBps: 200, at: 0.3, weight: 1.6, description: 'Unofficial encore-request club run by concert regulars.' },
  { symbol: 'GLITCH', name: 'Glitch Hunters', human: 'dax-renner', creator: 'seed:creator:1', relationship: 'OFFICIAL', preset: 'deep', feeBps: 100, at: 0.03, weight: 2.6, description: 'Bounty pool for newly documented glitches. Declared an official partnership by the profile authority.' },
  { symbol: 'FRAME', name: 'Frame Perfect', human: 'dax-renner', creator: 'seed:creator:3', relationship: 'UNOFFICIAL', preset: 'tight', feeBps: 100, at: 0.05, weight: 2.2, description: 'Unofficial speedrun-watch-party token.', pump: true },
  { symbol: 'RNG', name: 'Bad RNG', human: 'dax-renner', creator: 'seed:creator:2', relationship: 'UNOFFICIAL', preset: 'standard', feeBps: 50, at: 0.55, weight: 1.2, description: 'A community joke about terrible luck. Unofficial.' },
  { symbol: 'CORE', name: 'Ice Core', human: 'ilse-varga', creator: 'seed:creator:3', relationship: 'REVOKED', preset: 'standard', feeBps: 100, at: 0.04, weight: 1.4, description: 'Expedition supporters token. Its authorization was later revoked by the profile authority.' },
  { symbol: 'DRIFT', name: 'Drift Station', human: 'ilse-varga', creator: 'seed:creator:4', relationship: 'UNOFFICIAL', preset: 'standard', feeBps: 100, at: 0.4, weight: 1, description: 'Unofficial reading group for polar field notes.' },
  { symbol: 'CHAPTER', name: 'Friday Chapter', human: 'tomas-quill', creator: 'seed:creator:4', relationship: 'EXPIRED', preset: 'standard', feeBps: 100, at: 0.04, weight: 1.3, description: 'Reader circle token. Launched under a time-limited authorization that has since expired.' },
  { symbol: 'PLOT', name: 'Plot Twist', human: 'tomas-quill', creator: 'seed:creator:5', relationship: 'UNOFFICIAL', preset: 'tight', feeBps: 100, at: 0.5, weight: 1, description: 'Unofficial fan-theory token.' },
  { symbol: 'SCRAP', name: 'Scrapyard Guild', human: 'juno-brask', creator: 'seed:creator:5', relationship: 'AUTHORIZED', preset: 'standard', feeBps: 100, at: 0.06, weight: 1.9, description: 'Builders guild sharing parts lists. Launched under a scoped authorization.' },
  { symbol: 'BOLT', name: 'Loose Bolt', human: 'juno-brask', creator: 'seed:creator:1', relationship: 'UNOFFICIAL', preset: 'standard', feeBps: 200, at: 0.62, weight: 1.1, description: 'Unofficial token for build-fail compilations.' },
  { symbol: 'ZAATAR', name: 'Zaatar Table', human: 'noor-haddad', creator: 'seed:creator:2', relationship: 'UNOFFICIAL', preset: 'standard', feeBps: 100, at: 0.08, weight: 1.5, description: 'Unofficial supper-club token. Nobody has claimed this profile.' },
  { symbol: 'POPUP', name: 'Pop-Up Line', human: 'noor-haddad', creator: 'seed:creator:6', relationship: 'UNOFFICIAL', preset: 'tight', feeBps: 100, at: 0.7, weight: 1, description: 'Unofficial queue-tracker community for pop-up nights.' },
  { symbol: 'FKT', name: 'Fastest Known', human: 'kenji-arlo', creator: 'seed:creator:6', relationship: 'UNOFFICIAL', preset: 'standard', feeBps: 100, at: 0.07, weight: 1.7, description: 'Unofficial trail-record tracking community.' },
  { symbol: 'VERT', name: 'Vert Gain', human: 'kenji-arlo', creator: 'seed:creator:3', relationship: 'UNOFFICIAL', preset: 'deep', feeBps: 50, at: 0.45, weight: 1.1, description: 'Unofficial elevation-challenge token.' },
  { symbol: 'MURAL', name: 'Overnight Mural', human: 'sable-finch', creator: 'seed:creator:4', relationship: 'UNOFFICIAL', preset: 'standard', feeBps: 100, at: 0.12, weight: 1.1, description: 'Unofficial wall-spotting community.' },
  { symbol: 'REPAIR', name: 'Right To Repair', human: 'ravi-castell', creator: 'seed:creator:5', relationship: 'UNOFFICIAL', preset: 'standard', feeBps: 100, at: 0.15, weight: 1.2, description: 'Unofficial repair-guide community. The profile claim is still under review.' },
  { symbol: 'HARBOR', name: 'Harbour Reel', human: 'odette-marlow', creator: 'seed:creator:6', relationship: 'UNOFFICIAL', preset: 'standard', feeBps: 100, at: 0.2, weight: 0.9, description: 'Unofficial screening-club token. Control of this profile is disputed.' },
  { symbol: 'DEPTH', name: 'One Breath', human: 'leif-sandoval', creator: 'seed:creator:2', relationship: 'UNOFFICIAL', preset: 'tight', feeBps: 100, at: 0.25, weight: 0.8, description: 'Unofficial dive-log community.' },
  { symbol: 'PATCH', name: 'Patch Cable', human: 'pia-lindqvist', creator: 'seed:creator:1', relationship: 'UNOFFICIAL', preset: 'standard', feeBps: 100, at: 0.82, weight: 0.8, description: 'Unofficial live-score listening club.' },
];

export const SEED_COLLABORATIONS = [
  { a: 'dax-renner', b: 'juno-brask', approve: true, note: 'Joint build-and-break stream: Juno builds a controller, Dax speedruns with it.' },
  { a: 'tomas-quill', b: 'mira-okafor', approve: false, note: 'Proposed: an audio chapter scored live. Awaiting approval from the second profile.' },
];

export const SEED_REPORTS = [
  { type: 'UNAUTHORIZED_ASSOCIATION', humanSlug: 'noor-haddad', symbol: 'POPUP', details: 'This token page implies the chef runs it. The description should make clear it is a fan project.' },
  { type: 'IDENTITY_DISPUTE', humanSlug: 'odette-marlow', symbol: null, details: 'Two representatives both state they manage this profile. Please review the approved claim.' },
];
