/**
 * The API route table: one entry per endpoint under API_PREFIX (`/api/v1`).
 * The API registers handlers from this table and the web client is typed from it, so the two
 * cannot drift. Success responses are `{ data: <response>, meta: Meta }`; errors are `ApiErrorBody`.
 *
 * auth: 'none' = public · 'session' = signed-in wallet · 'admin' = session with ADMIN role
 * idempotent: mutation that requires an `Idempotency-Key` header (spec 05 §8)
 */
import { z } from 'zod';
import * as d from './dto';
import { zSignedTransaction } from './tx';

type Method = 'GET' | 'POST' | 'DELETE';
export interface RouteDef<Q extends z.ZodType = z.ZodType, B extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> {
  method: Method;
  path: string;
  query?: Q;
  body?: B;
  response: R;
  auth: 'none' | 'session' | 'admin';
  idempotent?: boolean;
  summary: string;
}
const r = <Q extends z.ZodType, B extends z.ZodType, R extends z.ZodType>(def: RouteDef<Q, B, R>) => def;
const none = z.undefined();

export const routes = {
  // --- auth
  authNonce: r({ method: 'POST', path: '/auth/nonce', query: none, body: d.zNonceRequest, response: d.zNonceResponse, auth: 'none', summary: 'Issue a single-use, expiring sign-in nonce and the exact message to sign.' }),
  authVerify: r({ method: 'POST', path: '/auth/verify', query: none, body: d.zAuthVerifyRequest, response: d.zSession, auth: 'none', summary: 'Verify the signed nonce message and start a session (httpOnly cookie).' }),
  authSession: r({ method: 'GET', path: '/auth/session', query: none, body: none, response: d.zSessionState, auth: 'none', summary: 'Current session, if any.' }),
  authLogout: r({ method: 'POST', path: '/auth/logout', query: none, body: none, response: d.zOk, auth: 'none', summary: 'End the session.' }),

  // --- overview / search
  overview: r({ method: 'GET', path: '/overview', query: none, body: none, response: d.zOverview, auth: 'none', summary: 'Dashboard aggregate.' }),
  search: r({ method: 'GET', path: '/search', query: z.object({ q: z.string().min(1).max(80) }), body: none, response: d.zSearchResults, auth: 'none', summary: 'Search humans and coins.' }),

  // --- humans
  listHumans: r({ method: 'GET', path: '/humans', query: d.zHumanListQuery, body: none, response: d.paginated(d.zHumanSummary), auth: 'none', summary: 'Paginated human profiles.' }),
  getHuman: r({ method: 'GET', path: '/humans/:slug', query: none, body: none, response: d.zHumanDetail, auth: 'none', summary: 'Profile, claim status, human market, linked coins, attention and disclosures.' }),
  createClaim: r({ method: 'POST', path: '/humans/:slug/claims', query: none, body: d.zClaimInput, response: d.zClaimView, auth: 'session', idempotent: true, summary: 'Submit a claim request with evidence references.' }),
  appealClaim: r({ method: 'POST', path: '/claims/:id/appeal', query: none, body: z.object({ statement: z.string().min(10).max(1000) }), response: d.zClaimView, auth: 'session', summary: 'Appeal a rejected claim.' }),
  listAuthorizations: r({ method: 'GET', path: '/humans/:slug/authorizations', query: none, body: none, response: z.array(d.zAuthorizationView), auth: 'none', summary: 'Public authorization history for a human (including revoked).' }),
  createAuthorization: r({ method: 'POST', path: '/humans/:slug/authorizations', query: none, body: d.zAuthorizationInput, response: d.zPreparedAuthorization, auth: 'session', summary: 'Build the unsigned registry.authorize transaction. Only the human authority may sign it.' }),
  revokeAuthorization: r({ method: 'DELETE', path: '/humans/:slug/authorizations/:id', query: none, body: none, response: d.zPreparedTx, auth: 'session', summary: 'Build the unsigned revocation transaction. History is preserved.' }),
  setRelationship: r({ method: 'POST', path: '/humans/:slug/relationships', query: none, body: z.object({ mint: d.zCoinSummary.shape.mint, status: z.enum(['AUTHORIZED', 'OFFICIAL_PARTNERSHIP', 'REVOKED', 'COMMUNITY_ASSOCIATED']), authorizationId: z.string().nullable() }), response: d.zPreparedTx, auth: 'session', summary: 'Build the unsigned ecosystem.set_relationship transaction (human authority).' }),
  createAssociationRequest: r({ method: 'POST', path: '/humans/:slug/association-requests', query: none, body: d.zAssociationRequestInput, response: d.zAssociationRequest, auth: 'session', idempotent: true, summary: 'Coin creator asks the human to authorize an association.' }),
  decideAssociationRequest: r({ method: 'POST', path: '/association-requests/:id/decision', query: none, body: z.object({ decision: z.enum(['APPROVE', 'REJECT', 'WITHDRAW']) }), response: z.object({ request: d.zAssociationRequest, authorizationId: z.string().nullable(), unsigned: d.zUnsignedTx.nullable() }), auth: 'session', summary: 'Human authority approves (returns an atomic authorize + set_relationship transaction to sign) or rejects; requester may withdraw.' }),
  createReport: r({ method: 'POST', path: '/reports', query: none, body: d.zReportInput, response: d.zReportView, auth: 'none', idempotent: true, summary: 'Impersonation / unauthorized association / rights complaint / dispute report.' }),

  // --- coins & market data
  listCoins: r({ method: 'GET', path: '/coins', query: d.zCoinListQuery, body: none, response: d.paginated(d.zCoinSummary), auth: 'none', summary: 'Paginated community coins.' }),
  getCoin: r({ method: 'GET', path: '/coins/:mint', query: none, body: none, response: d.zCoinDetail, auth: 'none', summary: 'Token metadata, pool state, price, liquidity, holders, creator, relationship and graduation.' }),
  getCandles: r({ method: 'GET', path: '/markets/:mint/candles', query: d.zCandleQuery, body: none, response: d.zCandleSeries, auth: 'none', summary: 'OHLCV for a human token or community coin.' }),
  getMarket: r({ method: 'GET', path: '/markets/:mint', query: none, body: none, response: d.zMarketSnapshot, auth: 'none', summary: 'Market snapshot by base mint.' }),
  listTrades: r({ method: 'GET', path: '/trades', query: d.zTradeListQuery, body: none, response: d.paginated(d.zTrade), auth: 'none', summary: 'Confirmed trades, newest first.' }),

  // --- trading
  tradeQuote: r({ method: 'POST', path: '/trades/quote', query: none, body: d.zQuoteRequest, response: d.zQuote, auth: 'none', summary: 'Route-aware exact-in quote across 1 or 2 pools.' }),
  tradeTransaction: r({ method: 'POST', path: '/trades/transaction', query: none, body: d.zTradeTransactionRequest, response: d.zUnsignedTx, auth: 'none', summary: 'Revalidate the quote and return an unsigned, pre-simulated transaction.' }),
  tradeVerify: r({ method: 'POST', path: '/trades/verify', query: none, body: d.zVerifyRequest, response: d.zTradeVerification, auth: 'none', summary: 'Verify a signature against chain data. Idempotent.' }),
  getTrade: r({ method: 'GET', path: '/trades/:signature', query: none, body: none, response: d.zTradeVerification, auth: 'none', summary: 'Transaction lifecycle and indexed details.' }),

  // --- rpc facade (the web app talks to the cluster through these on localnet)
  rpcStatus: r({ method: 'GET', path: '/rpc/status', query: none, body: none, response: d.zRpcStatus, auth: 'none', summary: 'Slot, latest blockhash and cluster flags.' }),
  rpcSimulate: r({ method: 'POST', path: '/rpc/simulate', query: none, body: d.zRpcSimulateRequest, response: d.zSimulationView, auth: 'none', summary: 'Dry-run a transaction.' }),
  rpcSend: r({ method: 'POST', path: '/rpc/send', query: none, body: zSignedTransaction, response: d.zRpcSendResult, auth: 'none', summary: 'Submit a signed transaction.' }),
  rpcSignature: r({ method: 'GET', path: '/rpc/signatures/:signature', query: none, body: none, response: d.zRpcSignatureStatus, auth: 'none', summary: 'Signature status with decoded effects.' }),
  rpcAccounts: r({ method: 'GET', path: '/rpc/accounts/:wallet', query: none, body: none, response: d.zWalletAccounts, auth: 'none', summary: 'SOL and token balances read from the chain.' }),

  // --- launch
  createLaunchDraft: r({ method: 'POST', path: '/launches/drafts', query: none, body: z.object({ id: z.string().optional(), input: d.zLaunchInput.partial() }), response: d.zLaunchDraft, auth: 'session', summary: 'Create or update a non-authoritative launch draft.' }),
  getLaunchDraft: r({ method: 'GET', path: '/launches/drafts/:id', query: none, body: none, response: d.zLaunchDraft, auth: 'session', summary: 'Read a draft (owner only).' }),
  launchQuote: r({ method: 'POST', path: '/launches/quote', query: none, body: d.zLaunchQuoteRequest, response: d.zLaunchQuote, auth: 'none', summary: 'Validate a launch configuration and preview costs, curve and fee recipients.' }),
  launchTransaction: r({ method: 'POST', path: '/launches/transaction', query: none, body: d.zLaunchTransactionRequest, response: d.zLaunchTransaction, auth: 'session', summary: 'Return the unsigned, pre-simulated launch transaction.' }),
  launchVerify: r({ method: 'POST', path: '/launches/verify', query: none, body: d.zVerifyRequest, response: d.zLaunchVerification, auth: 'none', summary: 'Verify launch creation from chain data and publish. Idempotent.' }),

  // --- ecosystems
  listEcosystems: r({ method: 'GET', path: '/ecosystems', query: z.object({ limit: z.coerce.number().int().min(1).max(100).optional() }), body: none, response: z.array(d.zEcosystemSummary), auth: 'none', summary: 'Ecosystem rankings.' }),
  getEcosystem: r({ method: 'GET', path: '/ecosystems/:humanId', query: none, body: none, response: d.zEcosystemSummary, auth: 'none', summary: 'Ecosystem metrics (humanId accepts id or slug).' }),
  getEcosystemGraph: r({ method: 'GET', path: '/ecosystems/:humanId/graph', query: none, body: none, response: d.zEcosystemGraph, auth: 'none', summary: 'Nodes and typed edges, including revoked ones.' }),
  getEcosystemActivity: r({ method: 'GET', path: '/ecosystems/:humanId/activity', query: d.zPageQuery, body: none, response: d.paginated(d.zActivityItem), auth: 'none', summary: 'Ecosystem activity feed.' }),
  listCollaborations: r({ method: 'GET', path: '/collaborations', query: z.object({ humanId: z.string().optional() }), body: none, response: z.array(d.zCollaborationView), auth: 'none', summary: 'Human-to-human collaborations.' }),
  createCollaboration: r({ method: 'POST', path: '/collaborations', query: none, body: d.zCollaborationInput, response: d.zPreparedCollaboration, auth: 'session', summary: 'Build the unsigned proposal transaction (authority of human A).' }),
  approveCollaboration: r({ method: 'POST', path: '/collaborations/:id/approve', query: none, body: none, response: d.zPreparedTx, auth: 'session', summary: 'Build the unsigned approval transaction (authority of human B).' }),
  revokeCollaboration: r({ method: 'POST', path: '/collaborations/:id/revoke', query: none, body: none, response: d.zPreparedTx, auth: 'session', summary: 'Build the unsigned revocation transaction (either authority).' }),

  // --- attention
  attentionLeaderboard: r({ method: 'GET', path: '/attention/leaderboard', query: d.zLeaderboardQuery, body: none, response: d.zLeaderboard, auth: 'none', summary: 'Leaderboard by a single transparent component.' }),
  attentionHuman: r({ method: 'GET', path: '/attention/humans/:humanId', query: none, body: none, response: d.zAttentionSnapshot, auth: 'none', summary: 'Latest snapshot with per-source attribution.' }),
  attentionHistory: r({ method: 'GET', path: '/attention/humans/:humanId/history', query: z.object({ window: z.enum(['24h', '7d', '30d']).optional() }), body: none, response: d.zAttentionHistory, auth: 'none', summary: 'Historical component values.' }),
  attentionModel: r({ method: 'GET', path: '/attention/model', query: none, body: none, response: d.zAttentionModel, auth: 'none', summary: 'Published formula, version, safeguards and limitations.' }),

  // --- rewards
  getRewards: r({ method: 'GET', path: '/rewards/:wallet', query: none, body: none, response: d.zRewardsView, auth: 'none', summary: 'Reward read model, reconciled against on-chain entitlement.' }),
  getRewardHistory: r({ method: 'GET', path: '/rewards/:wallet/history', query: d.zPageQuery, body: none, response: d.paginated(d.zRewardLedgerEntry), auth: 'none', summary: 'Append-only ledger entries for a wallet.' }),
  rewardClaimTransaction: r({ method: 'POST', path: '/rewards/claim-transaction', query: none, body: d.zClaimTransactionRequest, response: d.zUnsignedTx, auth: 'none', summary: 'Build the unsigned claim transaction from on-chain entitlement.' }),
  getDistribution: r({ method: 'GET', path: '/rewards/distributions/:marketId', query: none, body: none, response: d.zDistribution, auth: 'none', summary: 'Fee distribution configuration for a pool, before and after graduation.' }),

  // --- portfolio / studio
  getPortfolio: r({ method: 'GET', path: '/portfolio/:wallet', query: none, body: none, response: d.zPortfolio, auth: 'none', summary: 'Chain balances valued at current effective SOL prices.' }),
  getStudio: r({ method: 'GET', path: '/studio', query: none, body: none, response: d.zStudio, auth: 'session', summary: 'Everything the signed-in wallet manages.' }),

  // --- admin
  adminListClaims: r({ method: 'GET', path: '/admin/claims', query: z.object({ status: z.string().optional() }), body: none, response: z.array(d.zClaimView), auth: 'admin', summary: 'Claim review queue.' }),
  adminDecideClaim: r({ method: 'POST', path: '/admin/claims/:id/decision', query: none, body: d.zClaimDecision, response: d.zClaimView, auth: 'admin', idempotent: true, summary: 'Record a review decision with reason; APPROVE sets the on-chain claim state.' }),
  adminListReports: r({ method: 'GET', path: '/admin/reports', query: z.object({ status: z.string().optional() }), body: none, response: z.array(d.zReportView), auth: 'admin', summary: 'Abuse and dispute reports.' }),
  adminResolveReport: r({ method: 'POST', path: '/admin/reports/:id/resolve', query: none, body: d.zReportResolution, response: d.zReportView, auth: 'admin', summary: 'Resolve or dismiss a report.' }),
  adminModerateCoin: r({ method: 'POST', path: '/admin/coins/:mint/moderate', query: none, body: d.zModerationInput, response: d.zCoinSummary, auth: 'admin', idempotent: true, summary: 'Flag/hide a coin, revoke its relationship or pause its market.' }),
  adminListActions: r({ method: 'GET', path: '/admin/actions', query: d.zPageQuery, body: none, response: d.paginated(d.zAdminAction), auth: 'admin', summary: 'Append-only admin audit log.' }),

  // --- ops
  opsStatus: r({ method: 'GET', path: '/status', query: none, body: none, response: d.zOpsStatus, auth: 'none', summary: 'Operational metrics: indexer lag, quote latency, failures by code, reconciliation.' }),

  // --- localnet developer tools (404 on every other cluster)
  devOperatorSession: r({ method: 'POST', path: '/dev/operator-session', query: none, body: none, response: d.zSession, auth: 'session', summary: 'LOCALNET ONLY: grant the current session the ADMIN role to exercise the review console.' }),
} as const;

export type RouteName = keyof typeof routes;
export type RouteQuery<N extends RouteName> = z.input<NonNullable<(typeof routes)[N]['query']>>;
export type RouteBody<N extends RouteName> = z.input<NonNullable<(typeof routes)[N]['body']>>;
export type RouteResponse<N extends RouteName> = z.infer<(typeof routes)[N]['response']>;

/** Fill `:param` placeholders. Throws when a parameter is missing. */
export function buildPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z]+)/g, (_, k: string) => {
    const v = params[k];
    if (v === undefined) throw new Error(`missing path param ${k}`);
    return encodeURIComponent(v);
  });
}
