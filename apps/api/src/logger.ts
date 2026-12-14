import { pino, type Logger } from 'pino';

/**
 * Structured logs. Request id, signature and slot are logged; secrets, signed payloads and
 * evidence references are redacted at the logger so no call site can leak them by accident.
 */
export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'kintra-api' },
    redact: {
      paths: [
        'secretKey', '*.secretKey', 'operator.secretKey', 'config.operator', 'sessionSecret', '*.sessionSecret',
        'evidenceRef', '*.evidenceRef', 'body', 'req.body', 'req.headers.cookie', 'req.headers.authorization', 'headers.cookie',
        'signature_payload', 'signBytesBase64', '*.signBytesBase64', 'message', 'contact', '*.contact',
      ],
      censor: '[redacted]',
    },
    messageKey: 'msg',
  });
}
