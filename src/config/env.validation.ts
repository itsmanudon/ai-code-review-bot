import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  REDIS_URL: z.string().url().default('redis://localhost:6379'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required (Postgres connection string)'),
  BULL_CONCURRENCY: z.coerce.number().int().positive().default(5),
  WEBHOOK_DEDUPE_TTL_SECONDS: z.coerce.number().int().positive().default(86_400),
  GITHUB_WEBHOOK_SECRET: z.string().min(16, 'GITHUB_WEBHOOK_SECRET must be at least 16 characters'),
  GITHUB_APP_ID: z.coerce.number().int().positive(),
  GITHUB_APP_PRIVATE_KEY: z
    .string()
    .min(1, 'GITHUB_APP_PRIVATE_KEY is required (PEM or base64-encoded PEM)'),
  ANTHROPIC_API_KEY: z.string().min(1, 'ANTHROPIC_API_KEY is required'),
  ANTHROPIC_DEFAULT_MODEL: z.string().min(1).default('claude-sonnet-4-6'),
  /** Incremental re-review (#23). When enabled, synchronize events review only the delta. */
  INCREMENTAL_REVIEW_ENABLED: z.enum(['true', 'false']).default('true'),
});

export type AppEnv = z.infer<typeof schema>;

export function validateEnv(raw: Record<string, unknown>): AppEnv {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

/**
 * Normalize the private key: PEM with literal "\n" sequences (common when
 * a multi-line key gets squashed into a single env var) is restored;
 * base64-encoded PEM is decoded. Validates the result starts with the
 * PEM header so a mangled value fails fast at boot, not at first API call.
 */
export function decodeGithubPrivateKey(raw: string): string {
  const candidate = raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
  const pem = candidate.includes('-----BEGIN')
    ? candidate
    : Buffer.from(candidate, 'base64').toString('utf8');
  if (!pem.includes('-----BEGIN') || !pem.includes('PRIVATE KEY-----')) {
    throw new Error('GITHUB_APP_PRIVATE_KEY is not a valid PEM');
  }
  return pem;
}
