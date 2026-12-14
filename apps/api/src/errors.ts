import { API_ERROR_STATUS, ChainSendError, type ApiErrorCode, type TxErrorCode } from '@kintra/shared';

/** Thrown anywhere in a handler/service; rendered as `ApiErrorBody` by the HTTP layer. */
export class ApiError extends Error {
  readonly status: number;
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = API_ERROR_STATUS[code];
  }
}

export const notFound = (what: string) => new ApiError('NOT_FOUND', `${what} not found`);

/**
 * Chain error -> API error mapping (used by the RPC facade and every operator-signed send).
 * The original chain code is always preserved in `details.chainCode` so the client can run
 * `classifyFailure(details.chainCode)`.
 *
 *   BLOCKHASH_EXPIRED       -> QUOTE_EXPIRED (410)        rebuild the transaction
 *   INVALID_SIGNATURE       -> SIGNATURE_INVALID (401)
 *   DUPLICATE_TRANSACTION   -> CONFLICT (409)             already processed: verify, do not resend
 *   WRONG_CLUSTER           -> VALIDATION_FAILED (400)
 *   INSUFFICIENT_FUNDS      -> TRANSACTION_MISMATCH (422) fee payer cannot pay the network fee
 *   PAUSED                  -> MARKET_PAUSED (423)
 *   UNAUTHORIZED            -> FORBIDDEN (403)
 *   AUTHORIZATION_INVALID   -> AUTHORIZATION_INVALID (403)
 *   INSUFFICIENT_LIQUIDITY  -> INSUFFICIENT_LIQUIDITY (422)
 *   ZERO_AMOUNT             -> AMOUNT_TOO_SMALL (422)
 *   POOL_NOT_FOUND / INVALID_MINT / INVALID_ROUTE -> ROUTE_UNAVAILABLE (422)
 *   anything else           -> TRANSACTION_MISMATCH (422)
 */
export const CHAIN_ERROR_MAP: Partial<Record<TxErrorCode, ApiErrorCode>> = {
  BLOCKHASH_EXPIRED: 'QUOTE_EXPIRED',
  INVALID_SIGNATURE: 'SIGNATURE_INVALID',
  DUPLICATE_TRANSACTION: 'CONFLICT',
  WRONG_CLUSTER: 'VALIDATION_FAILED',
  INSUFFICIENT_FUNDS: 'TRANSACTION_MISMATCH',
  PAUSED: 'MARKET_PAUSED',
  UNAUTHORIZED: 'FORBIDDEN',
  AUTHORIZATION_INVALID: 'AUTHORIZATION_INVALID',
  INSUFFICIENT_LIQUIDITY: 'INSUFFICIENT_LIQUIDITY',
  ZERO_AMOUNT: 'AMOUNT_TOO_SMALL',
  POOL_NOT_FOUND: 'ROUTE_UNAVAILABLE',
  INVALID_MINT: 'ROUTE_UNAVAILABLE',
  INVALID_ROUTE: 'ROUTE_UNAVAILABLE',
};

export function chainErrorToApi(code: TxErrorCode, message: string): ApiError {
  return new ApiError(CHAIN_ERROR_MAP[code] ?? 'TRANSACTION_MISMATCH', message, { chainCode: code });
}

/** Run a chain call; translate ChainSendError and adapter outages into API errors. */
export async function withChain<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof ChainSendError) throw chainErrorToApi(e.code, e.message);
    throw new ApiError('CHAIN_UNAVAILABLE', 'the cluster could not be reached', { chainCode: 'CHAIN_UNAVAILABLE' });
  }
}
