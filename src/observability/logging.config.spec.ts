import pino from 'pino';
import type { IncomingMessage, ServerResponse } from 'http';
import { buildLoggerOptions } from './logging.config';

type PinoHttpOptionsLike = {
  redact?: { paths: string[]; censor: string };
  genReqId?: (req: IncomingMessage, res: ServerResponse) => string;
};

function pinoHttpOpts(): PinoHttpOptionsLike {
  const params = buildLoggerOptions();
  return params.pinoHttp as PinoHttpOptionsLike;
}

describe('logging.config redaction', () => {
  it('redacts known secret keys recursively', () => {
    const opts = pinoHttpOpts();
    const lines: unknown[] = [];
    const stream = {
      write: (chunk: string) => {
        lines.push(JSON.parse(chunk));
      },
    };
    // Strip the dev-only transport when feeding our own stream.
    const logger = pino({ redact: opts.redact } as pino.LoggerOptions, stream);

    logger.info({
      ctx: { apiKey: 'sk-ant-real-1234' },
      authConfig: { privateKey: '-----BEGIN PRIVATE KEY-----' },
      env: { GITHUB_WEBHOOK_SECRET: 'topsecret' },
      regular: { keep: 'me' },
    });

    const out = JSON.stringify(lines[0]);
    expect(out).not.toContain('sk-ant-real-1234');
    expect(out).not.toContain('BEGIN PRIVATE KEY');
    expect(out).not.toContain('topsecret');
    expect(out).toContain('keep');
    expect(out).toContain('[Redacted]');
  });

  it('genReqId prefers X-GitHub-Delivery when present', () => {
    const opts = pinoHttpOpts();
    if (!opts.genReqId) throw new Error('expected genReqId');
    const req = { headers: { 'x-github-delivery': 'abc-123' } } as unknown as IncomingMessage;
    expect(opts.genReqId(req, {} as ServerResponse)).toBe('abc-123');
  });

  it('genReqId falls back to a UUID when no header is present', () => {
    const opts = pinoHttpOpts();
    if (!opts.genReqId) throw new Error('expected genReqId');
    const req = { headers: {} } as unknown as IncomingMessage;
    const id = opts.genReqId(req, {} as ServerResponse);
    expect(typeof id).toBe('string');
    expect(id.length).toBeGreaterThan(10);
  });
});
