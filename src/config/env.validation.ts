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
  /** Multi-persona review (#19). When enabled, runs security/perf/maintainability critics in parallel. */
  MULTI_PERSONA_REVIEW_ENABLED: z.enum(['true', 'false']).default('true'),
  /** Incremental re-review (#23). When enabled, synchronize events review only the delta. */
  INCREMENTAL_REVIEW_ENABLED: z.enum(['true', 'false']).default('true'),
  // Context-aware review (#20). When enabled, the bot fetches imported files at
  // head_sha and feeds them to Claude as read-only reference material.
  CONTEXT_AWARE_REVIEW_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  CONTEXT_FILES_MAX: z.coerce.number().int().min(0).max(20).default(5),
  ANTHROPIC_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
  GITHUB_API_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
  // Guardrails — per-installation daily caps.
  MAX_REVIEWS_PER_INSTALLATION_PER_DAY: z.coerce.number().int().positive().default(200),
  MAX_USD_PER_INSTALLATION_PER_DAY: z.coerce.number().positive().default(20),
  MAX_USD_PER_REVIEW: z.coerce.number().positive().default(0.5),
  // Global circuit breaker — hourly cap across all installations.
  GLOBAL_HOURLY_USD_CAP: z.coerce.number().positive().default(100),
  // Bearer token for the /admin/* surface (spend endpoint, Bull Board). When
  // unset, admin routes are disabled (503) — there is no unauthenticated access.
  ADMIN_TOKEN: z.string().min(16, 'ADMIN_TOKEN must be at least 16 characters').optional(),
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
