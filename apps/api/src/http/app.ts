/**
 * App factory. `buildApp({ chain })` wires an in-process application (in-memory PGlite unless a
 * db handle is given) so tests need no network; `main.ts` uses the same factory.
 *
 * Routes are registered GENERICALLY from the shared route table: query/body validation, auth,
 * idempotency and response-schema validation all live here, not in handlers.
 */
import { randomUUID } from 'node:crypto';
import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { and, eq, lt } from 'drizzle-orm';
import type { Logger } from 'pino';
import { z } from 'zod';
import { API_PREFIX, WS_PATH, routes, type ApiErrorBody, type Meta, type RouteDef, type RouteName } from '@kintra/shared';
import { AttentionService } from '../attention/service';
import type { AttentionProvider } from '../attention/providers';
import { loadConfig, type AppConfig } from '../config';
import type { AppContext, IndexableChain } from '../context';
import { openDb, schema, type DbHandle } from '../db/client';
import { ApiError } from '../errors';
import { consentHandlers } from '../handlers/consent';
import { launchHandlers } from '../handlers/launch';
import { readHandlers } from '../handlers/read';
import { tradingHandlers } from '../handlers/trading';
import { Indexer } from '../indexer/indexer';
import { createLogger } from '../logger';
import { Metrics } from '../metrics';
import { SESSION_COOKIE, loadSession } from '../services/auth';
import { QuoteService } from '../services/quotes';
import { RewardService } from '../services/rewards';
import { WorldService } from '../services/world';
import { canonicalJson, iso, sha256Hex } from '../util';
import { Gateway, WS_LIMITS } from '../ws/gateway';
import { attachPublisher } from '../ws/publisher';
import { buildOpenApi } from './openapi';
import type { Handlers, Req, SessionInfo } from './types';

export const handlers: Handlers = { ...readHandlers, ...tradingHandlers, ...launchHandlers, ...consentHandlers };

export interface BuildAppOptions {
  chain: IndexableChain;
  config?: AppConfig;
  /** defaults to a fresh in-memory PGlite */
  db?: DbHandle;
  clock?: () => number;
  logger?: Logger;
  attentionProviders?: AttentionProvider[];
}

export interface App {
  ctx: AppContext;
  server: FastifyInstance;
  close(): Promise<void>;
}

const isNone = (s: z.ZodType | undefined) => !s || s instanceof z.ZodUndefined;
const PARAM_RULES: Record<string, RegExp> = {
  wallet: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, mint: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, marketId: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  slug: /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, humanId: /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, id: /^[A-Za-z0-9_-]{4,64}$/, signature: /^[1-9A-HJ-NP-Za-km-z]{64,100}$/,
};
const IDEMPOTENCY_KEY_RE = /^[\w.:-]{8,128}$/;

export async function createContext(opts: BuildAppOptions): Promise<AppContext> {
  const config = opts.config ?? loadConfig({ ...process.env, LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent', RATE_LIMIT_DISABLED: process.env.RATE_LIMIT_DISABLED ?? 'true' });
  if (opts.chain.cluster !== config.cluster) throw new Error(`chain adapter is for ${opts.chain.cluster} but the API is configured for ${config.cluster}`);
  if (opts.chain.operator !== config.operator.publicKey) throw new Error('chain operator does not match the configured operator key');
  const dbHandle = opts.db ?? await openDb({});
  const ctx = {
    config, db: dbHandle.db, dbHandle, chain: opts.chain, log: opts.logger ?? createLogger(config.logLevel), clock: opts.clock ?? Date.now, startedAt: Date.now(),
    metrics: new Metrics(), simulatedActivity: false, seeding: false,
  } as AppContext;
  ctx.indexer = new Indexer(ctx);
  ctx.world = new WorldService(ctx);
  ctx.gateway = new Gateway(ctx);
  ctx.quotes = new QuoteService(ctx);
  ctx.attention = new AttentionService(ctx, opts.attentionProviders);
  ctx.rewards = new RewardService(ctx);
  await ctx.indexer.init();
  attachPublisher(ctx);
  return ctx;
}

function originAllowed(config: AppConfig, origin: string | undefined): boolean {
  if (!origin) return true; // non-browser client (no ambient cookies to abuse)
  if (origin === config.webOrigin) return true;
  if (config.isLocalnet) {
    try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname); } catch { return false; }
  }
  return false;
}

export async function buildServer(ctx: AppContext): Promise<FastifyInstance> {
  const { config } = ctx;
  const app = Fastify({
    loggerInstance: ctx.log, logController: new LogController({ disableRequestLogging: true }), bodyLimit: 64 * 1024, trustProxy: config.isLocalnet ? false : true,
    genReqId: (req) => { const h = req.headers['x-request-id']; return typeof h === 'string' && /^[\w-]{8,64}$/.test(h) ? h : randomUUID(); },
    routerOptions: { maxParamLength: 128 },
  });

  const errorBody = (code: ApiErrorBody['error']['code'], message: string, requestId: string, details?: unknown): ApiErrorBody =>
    ({ error: { code, message, requestId, ...(details === undefined ? {} : { details }) } });

  app.addHook('onRequest', async (req, reply) => { reply.header('x-request-id', req.id); });
  app.addHook('onResponse', async (req, reply) => {
    ctx.log.debug({ requestId: req.id, method: req.method, url: req.routeOptions?.url ?? 'unmatched', status: reply.statusCode, ms: Math.round(reply.elapsedTime) }, 'request');
  });

  // tolerate an empty JSON body (POST routes without a body), reject malformed JSON with our envelope
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '' || body === undefined) return done(null, undefined);
    try { done(null, JSON.parse(body as string)); } catch { done(new ApiError('VALIDATION_FAILED', 'request body is not valid JSON')); }
  });

  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-site' } });
  await app.register(cors, {
    origin: (origin, cb) => cb(null, originAllowed(config, origin) ? (origin ?? false) : false),
    credentials: true, methods: ['GET', 'POST', 'DELETE', 'OPTIONS'], allowedHeaders: ['content-type', 'idempotency-key', 'x-request-id'], exposedHeaders: ['x-request-id', 'idempotent-replayed'], maxAge: 600,
  });
  await app.register(cookie, { secret: config.sessionSecret });
  if (!config.rateLimitDisabled) {
    await app.register(rateLimit, {
      global: false,
      keyGenerator: (req) => req.ip,
      errorResponseBuilder: (_req, c) => new ApiError('RATE_LIMITED', `rate limit exceeded; retry in ${Math.ceil(c.ttl / 1000)}s`, { retryAfterSec: Math.ceil(c.ttl / 1000) }),
    });
  }
  await app.register(websocket, { options: { maxPayload: WS_LIMITS.maxMessageBytes } });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, req, reply) => {
    if (err instanceof ApiError) return reply.status(err.status).send(errorBody(err.code, err.message, req.id, err.details));
    const status = err.statusCode ?? 500;
    if (status === 429) return reply.status(429).send(errorBody('RATE_LIMITED', 'rate limit exceeded', req.id));
    if (status >= 400 && status < 500) return reply.status(status === 404 ? 404 : 400).send(errorBody(status === 404 ? 'NOT_FOUND' : 'VALIDATION_FAILED', status === 413 ? 'request body is too large' : 'malformed request', req.id));
    ctx.log.error({ requestId: req.id, err: { name: err.name, message: err.message, stack: err.stack } }, 'unhandled error');
    return reply.status(500).send(errorBody('INTERNAL', 'internal error', req.id));
  });
  app.setNotFoundHandler((req, reply) => reply.status(404).send(errorBody('NOT_FOUND', 'route not found', req.id)));

  const meta = (req: FastifyRequest): Meta => ({ requestId: req.id, cluster: config.cluster, slot: ctx.indexer.lastSlot, asOf: iso(ctx.clock()) });

  // Rate limits: stricter on auth and mutations. Localnet limits are generous because the web
  // app proxies every browser through one address.
  const scale = config.isLocalnet ? 10 : 1;
  const limitFor = (name: RouteName, def: RouteDef) => {
    if (name.startsWith('auth') && def.method !== 'GET') return { max: 20 * scale, timeWindow: 60_000 };
    if (name === 'tradeQuote' || name === 'launchQuote' || name === 'rpcSimulate') return { max: 240 * scale, timeWindow: 60_000 };
    if (def.method !== 'GET') return { max: 60 * scale, timeWindow: 60_000 };
    return { max: 600 * scale, timeWindow: 60_000 };
  };

  const cookieOpts = { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: config.secureCookies, signed: true };

  async function sessionOf(req: FastifyRequest): Promise<SessionInfo | null> {
    const raw = req.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const un = req.unsignCookie(raw);
    return un.valid ? loadSession(ctx, un.value) : null;
  }

  for (const [n, def] of Object.entries(routes) as [RouteName, RouteDef][]) {
    const name = n;
    const handler = handlers[name] as (r: Req<RouteName>) => Promise<unknown>;
    app.route({
      method: def.method,
      url: API_PREFIX + def.path,
      config: config.rateLimitDisabled ? {} : { rateLimit: limitFor(name, def) },
      handler: async (req: FastifyRequest, reply: FastifyReply) => {
        // --- params
        const params = (req.params ?? {}) as Record<string, string>;
        for (const [k, v] of Object.entries(params)) {
          const rule = PARAM_RULES[k];
          if (rule && !rule.test(v)) throw new ApiError('VALIDATION_FAILED', `invalid path parameter "${k}"`);
        }
        // --- auth (RBAC)
        const session = await sessionOf(req);
        if (def.auth !== 'none' && !session) throw new ApiError('UNAUTHENTICATED', 'sign in with your wallet to use this endpoint');
        if (def.auth === 'admin' && !session!.roles.includes('ADMIN')) throw new ApiError('FORBIDDEN', 'this endpoint requires the ADMIN role');
        // --- schema validation
        let query: unknown, body: unknown;
        if (!isNone(def.query)) {
          const p = def.query!.safeParse(req.query ?? {});
          if (!p.success) throw new ApiError('VALIDATION_FAILED', 'invalid query parameters', { issues: p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
          query = p.data;
        }
        if (!isNone(def.body)) {
          const p = def.body!.safeParse(req.body);
          if (!p.success) throw new ApiError('VALIDATION_FAILED', 'invalid request body', { issues: p.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
          body = p.data;
        }
        const r: Req<RouteName> = {
          ctx, params, query: query as never, body: body as never, session, requestId: req.id, ip: req.ip,
          setSessionCookie: (token, expiresAt) => { void reply.setCookie(SESSION_COOKIE, token, { ...cookieOpts, expires: expiresAt }); },
          clearSessionCookie: () => { void reply.clearCookie(SESSION_COOKIE, cookieOpts); },
        };
        const respond = (data: unknown) => {
          if (config.validateResponses) {
            const p = def.response.safeParse(data);
            if (!p.success) {
              ctx.log.error({ requestId: req.id, route: name, issues: p.error.issues.slice(0, 10) }, 'RESPONSE CONTRACT VIOLATION');
              throw new ApiError('INTERNAL', `response for ${name} does not match the shared contract`, { issues: p.error.issues.slice(0, 10) });
            }
          }
          return { data, meta: meta(req) };
        };

        if (!def.idempotent) return respond(await handler(r));

        // --- idempotency (spec 05 §8)
        const key = req.headers['idempotency-key'];
        if (typeof key !== 'string' || key === '') throw new ApiError('IDEMPOTENCY_KEY_REQUIRED', 'this endpoint requires an Idempotency-Key header');
        if (!IDEMPOTENCY_KEY_RE.test(key)) throw new ApiError('VALIDATION_FAILED', 'Idempotency-Key must be 8-128 characters of [A-Za-z0-9_.:-]');
        const ik = schema.idempotencyKeys;
        const scope = session?.wallet ?? 'anonymous';
        const bodyHash = sha256Hex(canonicalJson({ params, body }));
        const where = and(eq(ik.key, key), eq(ik.route, name), eq(ik.scope, scope));
        const [claimed] = await ctx.db.insert(ik).values({ key, route: name, scope, bodyHash, state: 'PENDING' }).onConflictDoNothing().returning();
        if (!claimed) {
          const [prev] = await ctx.db.select().from(ik).where(where);
          if (!prev) throw new ApiError('CONFLICT', 'idempotent request state changed; retry');
          if (prev.bodyHash !== bodyHash) throw new ApiError('IDEMPOTENCY_KEY_REUSED', 'this Idempotency-Key was already used with a different request');
          if (prev.state !== 'DONE') throw new ApiError('CONFLICT', 'a request with this Idempotency-Key is still in progress');
          void reply.header('idempotent-replayed', 'true');
          return { data: prev.response, meta: meta(req) };
        }
        try {
          const out = respond(await handler(r));
          await ctx.db.update(ik).set({ state: 'DONE', response: out.data as never }).where(where);
          return out;
        } catch (e) {
          await ctx.db.delete(ik).where(where); // failed attempts may be retried with the same key
          throw e;
        }
      },
    });
  }

  const openapi = buildOpenApi(config.cluster);
  app.get(`${API_PREFIX}/openapi.json`, async () => openapi);
  app.get('/health', async () => ({ status: 'ok', cluster: config.cluster, slot: ctx.indexer.lastSlot, indexerLag: ctx.indexer.lag(), uptimeSec: Math.round((Date.now() - ctx.startedAt) / 1000) }));

  app.get(WS_PATH, { websocket: true }, (socket, req) => {
    if (!originAllowed(config, req.headers.origin)) { socket.close(1008, 'origin not allowed'); return; }
    ctx.gateway.accept(socket, req.ip);
  });

  return app as unknown as FastifyInstance;
}

/** Housekeeping for auth/idempotency tables. */
export async function pruneEphemeral(ctx: AppContext): Promise<void> {
  const now = ctx.clock();
  await ctx.db.delete(schema.idempotencyKeys).where(lt(schema.idempotencyKeys.createdAt, new Date(now - 24 * 3_600_000)));
  await ctx.db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date(now - 24 * 3_600_000)));
}

export async function buildApp(opts: BuildAppOptions): Promise<App> {
  const ctx = await createContext(opts);
  const server = await buildServer(ctx);
  await server.ready();
  return {
    ctx, server,
    close: async () => {
      await ctx.indexer.stop();
      ctx.gateway.stop();
      await server.close();
      if (!opts.db) await ctx.dbHandle.close();
    },
  };
}
