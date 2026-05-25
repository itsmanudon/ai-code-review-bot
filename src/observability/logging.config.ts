import type { Params } from 'nestjs-pino';
import type { IncomingMessage } from 'http';
import { randomUUID } from 'crypto';

/**
 * Keys to redact at every depth. Anything matching these paths is replaced
 * with `[Redacted]` in log output. Pino requires explicit path patterns;
 * we list both the canonical SDK casing and the env-var casing.
 */
const REDACT_PATHS = [
  '*.apiKey',
  '*.api_key',
  '*.ANTHROPIC_API_KEY',
  '*.GITHUB_APP_PRIVATE_KEY',
  '*.GITHUB_WEBHOOK_SECRET',
  '*.privateKey',
  '*.private_key',
  '*.token',
  '*.authorization_token',
  '*.password',
  '*.secret',
  'req.headers.authorization',
  'req.headers["x-hub-signature-256"]',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

export function buildLoggerOptions(): Params {
  const level = process.env.LOG_LEVEL ?? 'info';
  const prettyInDev = process.env.NODE_ENV !== 'production';
  return {
    pinoHttp: {
      level,
      redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
      // Prefer the GitHub delivery id when available so a webhook → worker
      // flow correlates across log lines.
      genReqId: (req: IncomingMessage) => {
        const delivery = req.headers['x-github-delivery'];
        if (typeof delivery === 'string' && delivery.length > 0) return delivery;
        const existing = req.headers['x-request-id'];
        if (typeof existing === 'string' && existing.length > 0) return existing;
        return randomUUID();
      },
      ...(prettyInDev && {
        transport: {
          target: 'pino-pretty',
          options: { translateTime: 'SYS:standard', singleLine: false, colorize: true },
        },
      }),
    },
  };
}
