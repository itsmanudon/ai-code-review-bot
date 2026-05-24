process.env.NODE_ENV = process.env.NODE_ENV ?? 'test';
process.env.GITHUB_WEBHOOK_SECRET =
  process.env.GITHUB_WEBHOOK_SECRET ?? 'test-secret-at-least-16-chars';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
