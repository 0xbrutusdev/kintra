import type { z } from 'zod';
import type { RouteName, RouteResponse, routes } from '@kintra/shared';
import type { AppContext } from '../context';

export interface SessionInfo {
  /** sha256 of the cookie token */
  id: string;
  wallet: string;
  roles: ('USER' | 'ADMIN')[];
  expiresAt: Date;
}

type Out<S> = S extends z.ZodType ? z.output<S> : undefined;

export interface Req<N extends RouteName> {
  ctx: AppContext;
  params: Record<string, string>;
  query: Out<NonNullable<(typeof routes)[N]['query']>>;
  body: Out<NonNullable<(typeof routes)[N]['body']>>;
  session: SessionInfo | null;
  requestId: string;
  ip: string;
  setSessionCookie(token: string, expiresAt: Date): void;
  clearSessionCookie(): void;
}

export type Handler<N extends RouteName> = (req: Req<N>) => Promise<RouteResponse<N>>;
export type Handlers = { [N in RouteName]: Handler<N> };

/** `session` is guaranteed by the router for auth: 'session' | 'admin' routes. */
export function wallet(req: { session: SessionInfo | null }): string {
  return req.session!.wallet;
}
