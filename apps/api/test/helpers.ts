import type { SimChain } from '@kintra/chain-sim';
import { keypairFromSeed, routes, signBytes, signTx, buildPath, API_PREFIX, type Keypair, type RouteName, type UnsignedTx } from '@kintra/shared';
import { loadConfig } from '../src/config';
import { createLocalChain } from '../src/chain/local';
import { buildApp, type App } from '../src/http/app';
import { seed, type SeedOptions } from '../src/seed/seed';

export interface TestApp extends App { chain: SimChain }

export async function makeApp(opts: { seed?: SeedOptions | false; env?: Record<string, string> } = {}): Promise<TestApp> {
  const config = loadConfig({ LOG_LEVEL: 'silent', RATE_LIMIT_DISABLED: 'true', ENABLE_ACTIVITY_SIM: 'false', ...opts.env });
  const chain = createLocalChain(config);
  const app = await buildApp({ chain, config });
  if (opts.seed !== false) await seed(app.ctx, chain, { trades: 160, attentionDays: 9, ...(opts.seed ?? {}) });
  return { ...app, chain };
}

export interface Res<T = any> { status: number; body: { data: T; meta: any; error?: any }; headers: Record<string, any> }

export class Client {
  cookie: string | null = null;
  constructor(private app: App, public kp: Keypair | null = null) {}

  async call<T = any>(name: RouteName, o: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown; headers?: Record<string, string> } = {}): Promise<Res<T>> {
    const def = routes[name];
    const qs = o.query ? '?' + new URLSearchParams(Object.entries(o.query).filter(([, v]) => v !== undefined).map(([k, v]): [string, string] => [k, String(v)])).toString() : '';
    const res = await this.app.server.inject({
      method: def.method, url: API_PREFIX + buildPath(def.path, o.params) + qs,
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(o.headers ?? {}) },
      payload: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
    const set = res.headers['set-cookie'];
    if (set) { const c = (Array.isArray(set) ? set[0]! : set).split(';')[0]!; this.cookie = c.endsWith('=') ? null : c; }
    return { status: res.statusCode, body: res.json(), headers: res.headers };
  }

  /** call and assert 200 */
  async ok<T = any>(name: RouteName, o: Parameters<Client['call']>[1] = {}): Promise<T> {
    const r = await this.call<T>(name, o);
    if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data;
  }

  async signIn(): Promise<void> {
    const kp = this.kp!;
    const n = await this.ok('authNonce', { body: { wallet: kp.publicKey } });
    await this.ok('authVerify', { body: { wallet: kp.publicKey, nonce: n.nonce, signature: signBytes(new TextEncoder().encode(n.message), kp.secretKey) } });
  }

  /** sign an UnsignedTx with this client's wallet and submit through the RPC facade */
  async signAndSend(u: UnsignedTx): Promise<string> {
    const r = await this.ok('rpcSend', { body: signTx(u.tx, this.kp!) });
    return r.signature;
  }
}

export async function funded(app: TestApp, label: string, sol = 20): Promise<Client> {
  const kp = keypairFromSeed(label);
  const { blockhash } = await app.chain.getLatestBlockhash();
  await app.chain.send(signTx({ version: 1, cluster: 'kintra-localnet', feePayer: kp.publicKey, recentBlockhash: blockhash, instructions: [{ ix: 'faucet.airdrop', args: { lamports: String(BigInt(sol) * 1_000_000_000n) } }] }, kp));
  return new Client(app, kp);
}

let n = 0;
export const idem = () => ({ 'idempotency-key': `test-key-${Date.now()}-${++n}` });
