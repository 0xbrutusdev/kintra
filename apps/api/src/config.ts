/**
 * Environment configuration. Parsed and validated once at boot; anything unsafe fails fast
 * (spec 12 §2). Localnet-only capabilities can never be switched on for another cluster.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  CLUSTERS, OPERATOR_SEED, TRADING_ENABLED_CLUSTERS, base58, keypairFromSecret, keypairFromSeed,
  type Cluster, type Keypair,
} from '@kintra/shared';

const bool = (def: boolean) =>
  z.preprocess((v) => (v === undefined || v === '' ? def : v === true || v === 'true' || v === '1'), z.boolean());
const optStr = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());

const zEnv = z.object({
  KINTRA_CLUSTER: z.preprocess((v) => (v === '' || v === undefined ? 'kintra-localnet' : v), z.enum(CLUSTERS)),
  PORT: z.preprocess((v) => (v === '' || v === undefined ? 4000 : v), z.coerce.number().int().min(0).max(65535)),
  HOST: z.preprocess((v) => (v === '' || v === undefined ? '127.0.0.1' : v), z.string()),
  DATABASE_URL: optStr,
  SESSION_SECRET: optStr,
  ADMIN_WALLETS: optStr,
  WEB_ORIGIN: z.preprocess((v) => (v === '' || v === undefined ? 'http://localhost:3000' : v), z.string().url()),
  ENABLE_ACTIVITY_SIM: bool(true).optional(),
  ENABLE_DEV_TOOLS: bool(true).optional(),
  ENABLE_WIKIMEDIA: bool(false),
  OPERATOR_SECRET_KEY: optStr,
  DATA_DIR: optStr,
  LOG_LEVEL: z.preprocess((v) => (v === '' || v === undefined ? 'info' : v), z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])),
  RATE_LIMIT_DISABLED: bool(false),
  NODE_ENV: optStr,
});

export const LOCALNET: Cluster = 'kintra-localnet';
const LOCALNET_SESSION_SECRET = 'kintra-localnet-insecure-session-secret-do-not-reuse';

export interface AppConfig {
  cluster: Cluster;
  isLocalnet: boolean;
  port: number;
  host: string;
  databaseUrl: string | null;
  dataDir: string;
  sessionSecret: string;
  adminWallets: string[];
  webOrigin: string;
  /** host of WEB_ORIGIN — the `domain` bound into the sign-in message */
  signInDomain: string;
  tradingEnabled: boolean;
  faucetEnabled: boolean;
  enableActivitySim: boolean;
  enableDevTools: boolean;
  enableWikimedia: boolean;
  secureCookies: boolean;
  logLevel: string;
  rateLimitDisabled: boolean;
  /** validate every success payload against the route's response schema (dev/test) */
  validateResponses: boolean;
  /** The only server-held key. Never serialised, never logged. */
  operator: Keypair;
}

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = zEnv.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(`Invalid environment: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const e = parsed.data;
  const cluster = e.KINTRA_CLUSTER;
  const isLocalnet = cluster === LOCALNET;

  // Localnet-only switches: explicit `true` on another cluster is a boot failure, not a silent ignore.
  const rawSim = env.ENABLE_ACTIVITY_SIM;
  const rawDev = env.ENABLE_DEV_TOOLS;
  const truthy = (v: string | undefined) => v === 'true' || v === '1';
  if (!isLocalnet) {
    if (truthy(rawSim)) throw new ConfigError(`ENABLE_ACTIVITY_SIM cannot be enabled on cluster "${cluster}" (localnet only)`);
    if (truthy(rawDev)) throw new ConfigError(`ENABLE_DEV_TOOLS cannot be enabled on cluster "${cluster}" (localnet only)`);
    if (!e.SESSION_SECRET || e.SESSION_SECRET.length < 32) throw new ConfigError('SESSION_SECRET (>= 32 chars) is required outside localnet');
    if (e.SESSION_SECRET === LOCALNET_SESSION_SECRET) throw new ConfigError('SESSION_SECRET must not be the localnet default');
    if (!e.OPERATOR_SECRET_KEY) throw new ConfigError('OPERATOR_SECRET_KEY is required outside localnet');
    if (!e.ADMIN_WALLETS) throw new ConfigError('ADMIN_WALLETS is required outside localnet');
  }

  let operator: Keypair;
  if (isLocalnet && !e.OPERATOR_SECRET_KEY) {
    operator = keypairFromSeed(OPERATOR_SEED);
  } else {
    try {
      operator = keypairFromSecret(base58.decode(e.OPERATOR_SECRET_KEY!));
    } catch {
      throw new ConfigError('OPERATOR_SECRET_KEY is not a valid base58 32-byte secret key');
    }
    if (!isLocalnet && operator.publicKey === keypairFromSeed(OPERATOR_SEED).publicKey) {
      throw new ConfigError('the localnet demo operator key must never be used outside localnet');
    }
  }
  // keep the secret out of JSON.stringify / pino serialisation of the config object
  Object.defineProperty(operator, 'secretKey', { enumerable: false, value: operator.secretKey });

  const adminWallets = (e.ADMIN_WALLETS ?? (isLocalnet ? operator.publicKey : '')).split(',').map((s) => s.trim()).filter(Boolean);
  const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dataDir = path.resolve(apiRoot, e.DATA_DIR ?? '.data');

  return {
    cluster,
    isLocalnet,
    port: e.PORT,
    host: e.HOST,
    databaseUrl: e.DATABASE_URL ?? null,
    dataDir,
    sessionSecret: e.SESSION_SECRET ?? LOCALNET_SESSION_SECRET,
    adminWallets,
    webOrigin: e.WEB_ORIGIN.replace(/\/$/, ''),
    signInDomain: new URL(e.WEB_ORIGIN).host,
    tradingEnabled: TRADING_ENABLED_CLUSTERS.includes(cluster),
    faucetEnabled: isLocalnet,
    enableActivitySim: isLocalnet && (e.ENABLE_ACTIVITY_SIM ?? true),
    enableDevTools: isLocalnet && (e.ENABLE_DEV_TOOLS ?? true),
    enableWikimedia: e.ENABLE_WIKIMEDIA,
    secureCookies: !isLocalnet,
    logLevel: e.LOG_LEVEL,
    rateLimitDisabled: e.RATE_LIMIT_DISABLED,
    validateResponses: e.NODE_ENV !== 'production',
    operator,
  };
}

/** The simulated cluster may only ever back the localnet. */
export function assertSimAllowed(cfg: Pick<AppConfig, 'cluster'>): void {
  if (cfg.cluster !== LOCALNET) {
    throw new ConfigError(`the simulated chain adapter cannot run on cluster "${cfg.cluster}"; provide a real ChainAdapter`);
  }
}
