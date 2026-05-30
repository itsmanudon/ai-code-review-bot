process.env.NODE_ENV = process.env.NODE_ENV ?? 'test';
process.env.GITHUB_WEBHOOK_SECRET =
  process.env.GITHUB_WEBHOOK_SECRET ?? 'test-secret-at-least-16-chars';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgresql://app:app@localhost:5432/ai_code_review_bot?schema=public';
process.env.GITHUB_APP_ID = process.env.GITHUB_APP_ID ?? '1';
// Minimal but PEM-shaped fixture so env validation passes; tests never call GitHub.
process.env.GITHUB_APP_PRIVATE_KEY =
  process.env.GITHUB_APP_PRIVATE_KEY ??
  '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----';
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY ?? 'sk-ant-test-stub';
