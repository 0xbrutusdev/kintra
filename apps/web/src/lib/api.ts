/**
 * Typed API client generated from the shared route table. Usage:
 *
 *   const human = await api('getHuman', { params: { slug } });
 *   const page  = await api('listCoins', { query: { sort: 'volume', limit: 20 } });
 *   const quote = await api('tradeQuote', { body: { ... } });
 *
 * With react-query:  useApi('getHuman', { params: { slug } })
 */
'use client';

import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import {
  API_PREFIX, buildPath, routes, type ApiErrorCode, type Meta, type RouteBody, type RouteName, type RouteQuery, type RouteResponse,
} from '@kintra/shared';

export class ApiError extends Error {
  constructor(public code: ApiErrorCode | 'NETWORK', message: string, public status: number, public details?: unknown, public requestId?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface CallOptions<N extends RouteName> {
  params?: Record<string, string>;
  query?: RouteQuery<N>;
  body?: RouteBody<N>;
  /** required by routes marked `idempotent`; generated automatically when omitted */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

function qs(query: unknown): string {
  if (!query || typeof query !== 'object') return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query as Record<string, unknown>)) {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

export async function apiWithMeta<N extends RouteName>(name: N, opts: CallOptions<N> = {}): Promise<{ data: RouteResponse<N>; meta: Meta }> {
  const route = routes[name];
  const url = `${API_PREFIX}${buildPath(route.path, opts.params)}${qs(opts.query)}`;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if ('idempotent' in route && route.idempotent) headers['idempotency-key'] = opts.idempotencyKey ?? crypto.randomUUID();

  let res: Response;
  try {
    res = await fetch(url, {
      method: route.method,
      headers,
      credentials: 'same-origin',
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
      cache: 'no-store',
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError('NETWORK', 'Could not reach the KINTRA API. Is it running on :4000?', 0);
  }
  let json: any = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  if (!res.ok || !json || json.error) {
    const err = json?.error;
    // Next's dev proxy answers 500/502 when the API is down
    if (!err) throw new ApiError(res.status >= 500 ? 'NETWORK' : 'INTERNAL', res.status >= 500 ? 'The KINTRA API is unreachable.' : `Unexpected response (${res.status})`, res.status);
    throw new ApiError(err.code, err.message, res.status, err.details, err.requestId);
  }
  return json;
}

export async function api<N extends RouteName>(name: N, opts: CallOptions<N> = {}): Promise<RouteResponse<N>> {
  return (await apiWithMeta(name, opts)).data;
}

export const qk = <N extends RouteName>(name: N, opts?: Pick<CallOptions<N>, 'params' | 'query' | 'body'>) =>
  [name, opts?.params ?? null, opts?.query ?? null, opts?.body ?? null] as const;

/** react-query wrapper around a GET route. Keyed with `qk(name, opts)` for invalidation. */
export function useApi<N extends RouteName>(
  name: N,
  opts: Pick<CallOptions<N>, 'params' | 'query'> = {},
  queryOpts: Omit<UseQueryOptions<RouteResponse<N>, ApiError>, 'queryKey' | 'queryFn'> = {},
) {
  return useQuery<RouteResponse<N>, ApiError>({
    queryKey: qk(name, opts),
    queryFn: ({ signal }) => api(name, { ...opts, signal } as CallOptions<N>),
    ...queryOpts,
  });
}

/** Same as useApi but also returns response meta (slot / asOf) for freshness indicators. */
export function useApiMeta<N extends RouteName>(
  name: N,
  opts: Pick<CallOptions<N>, 'params' | 'query'> = {},
  queryOpts: Omit<UseQueryOptions<{ data: RouteResponse<N>; meta: Meta }, ApiError>, 'queryKey' | 'queryFn'> = {},
) {
  return useQuery<{ data: RouteResponse<N>; meta: Meta }, ApiError>({
    queryKey: [...qk(name, opts), 'meta'],
    queryFn: ({ signal }) => apiWithMeta(name, { ...opts, signal } as CallOptions<N>),
    ...queryOpts,
  });
}
