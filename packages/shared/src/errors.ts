/** Stable API error codes (spec 05 §8). The web app maps these to user-facing copy. */
export const API_ERROR_CODES = [
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_KEY_REUSED',
  'NONCE_INVALID',
  'SIGNATURE_INVALID',
  'QUOTE_EXPIRED',
  'QUOTE_NOT_FOUND',
  'ROUTE_UNAVAILABLE',
  'INSUFFICIENT_LIQUIDITY',
  'AMOUNT_TOO_SMALL',
  'SLIPPAGE_OUT_OF_RANGE',
  'TRADING_DISABLED',
  'MARKET_PAUSED',
  'AUTHORIZATION_REQUIRED',
  'AUTHORIZATION_INVALID',
  'HUMAN_NOT_ELIGIBLE',
  'LAUNCH_CONFIG_INVALID',
  'SYMBOL_TAKEN',
  'TRANSACTION_NOT_FOUND',
  'TRANSACTION_MISMATCH',
  'CHAIN_UNAVAILABLE',
  'FEATURE_DISABLED',
  'INTERNAL',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const API_ERROR_STATUS: Record<ApiErrorCode, number> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  IDEMPOTENCY_KEY_REUSED: 409,
  NONCE_INVALID: 401,
  SIGNATURE_INVALID: 401,
  QUOTE_EXPIRED: 410,
  QUOTE_NOT_FOUND: 404,
  ROUTE_UNAVAILABLE: 422,
  INSUFFICIENT_LIQUIDITY: 422,
  AMOUNT_TOO_SMALL: 422,
  SLIPPAGE_OUT_OF_RANGE: 400,
  TRADING_DISABLED: 403,
  MARKET_PAUSED: 423,
  AUTHORIZATION_REQUIRED: 403,
  AUTHORIZATION_INVALID: 403,
  HUMAN_NOT_ELIGIBLE: 422,
  LAUNCH_CONFIG_INVALID: 422,
  SYMBOL_TAKEN: 409,
  TRANSACTION_NOT_FOUND: 404,
  TRANSACTION_MISMATCH: 422,
  CHAIN_UNAVAILABLE: 503,
  FEATURE_DISABLED: 403,
  INTERNAL: 500,
};

/**
 * Failure classes shown to the trader (spec 08 §5). `retry` says what a safe retry looks like:
 * 'requote' = rebuild quote + transaction; 'same' = resubmitting is safe; 'none' = do not auto-retry.
 */
export const FAILURE_CLASSES = {
  STALE_QUOTE: { title: 'Quote expired', retry: 'requote', hint: 'Prices moved on. Get a fresh quote.' },
  INSUFFICIENT_FUNDS: { title: 'Insufficient funds', retry: 'none', hint: 'Your balance does not cover the amount plus the network fee.' },
  SLIPPAGE_EXCEEDED: { title: 'Slippage exceeded', retry: 'requote', hint: 'The route would return less than your minimum. Nothing was swapped.' },
  POOL_STATE_CHANGED: { title: 'Pool state changed', retry: 'requote', hint: 'The pool changed (for example it graduated). Re-quote to continue.' },
  MISSING_ACCOUNT: { title: 'Account not found', retry: 'none', hint: 'A pool or token account in this route does not exist.' },
  INVALID_MINT: { title: 'Invalid token', retry: 'none', hint: 'This token or route is not valid.' },
  RPC_UNAVAILABLE: { title: 'Network unavailable', retry: 'same', hint: 'Could not reach the cluster. Nothing was sent.' },
  SIMULATION_ERROR: { title: 'Simulation failed', retry: 'requote', hint: 'The transaction would fail, so it was not sent for signature.' },
  USER_REJECTED: { title: 'Signature declined', retry: 'same', hint: 'You declined the signature. Nothing was sent.' },
  BLOCKHASH_EXPIRED: { title: 'Transaction expired', retry: 'requote', hint: 'It was not submitted in time and can no longer land. Rebuild it.' },
  PROGRAM_ERROR: { title: 'Program error', retry: 'none', hint: 'The program rejected the transaction.' },
  CONFIRMATION_TIMEOUT: { title: 'Confirmation unknown', retry: 'none', hint: 'We could not confirm the outcome yet. Do NOT resubmit — it is being reconciled.' },
  MARKET_PAUSED: { title: 'Market paused', retry: 'none', hint: 'Trading on this market is paused.' },
  UNAUTHORIZED: { title: 'Not authorized', retry: 'none', hint: 'This wallet is not allowed to perform that action.' },
} as const;
export type FailureClass = keyof typeof FAILURE_CLASSES;

/** Map a chain TxErrorCode or API error code to a trader-facing failure class. */
export function classifyFailure(code: string): FailureClass {
  switch (code) {
    case 'QUOTE_EXPIRED':
    case 'QUOTE_NOT_FOUND': return 'STALE_QUOTE';
    case 'INSUFFICIENT_FUNDS': return 'INSUFFICIENT_FUNDS';
    case 'SLIPPAGE_EXCEEDED': return 'SLIPPAGE_EXCEEDED';
    case 'INSUFFICIENT_LIQUIDITY':
    case 'INVALID_ROUTE':
    case 'ROUTE_UNAVAILABLE': return 'POOL_STATE_CHANGED';
    case 'POOL_NOT_FOUND': return 'MISSING_ACCOUNT';
    case 'INVALID_MINT': return 'INVALID_MINT';
    case 'CHAIN_UNAVAILABLE': return 'RPC_UNAVAILABLE';
    case 'USER_REJECTED': return 'USER_REJECTED';
    case 'BLOCKHASH_EXPIRED': return 'BLOCKHASH_EXPIRED';
    case 'CONFIRMATION_TIMEOUT': return 'CONFIRMATION_TIMEOUT';
    case 'PAUSED':
    case 'MARKET_PAUSED':
    case 'TRADING_DISABLED': return 'MARKET_PAUSED';
    case 'UNAUTHORIZED':
    case 'AUTHORIZATION_INVALID':
    case 'AUTHORIZATION_REQUIRED':
    case 'FORBIDDEN': return 'UNAUTHORIZED';
    case 'SIMULATION_ERROR': return 'SIMULATION_ERROR';
    default: return 'PROGRAM_ERROR';
  }
}

/** Client-side transaction lifecycle (spec 08 §4). */
export const TX_LIFECYCLE = [
  'DRAFT', 'QUOTED', 'SIMULATING', 'SIMULATION_FAILED', 'AWAITING_SIGNATURE', 'SUBMITTED',
  'CONFIRMING', 'CONFIRMED', 'FAILED', 'EXPIRED', 'UNKNOWN',
] as const;
export type TxLifecycle = (typeof TX_LIFECYCLE)[number];
