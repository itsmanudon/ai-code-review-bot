# Runbook: Local development

Get the bot running on your machine and iterate on it.

## Prerequisites

- Node.js 22+, npm
- Docker (for the local stack and for integration tests)
- A GitHub App (for real webhooks) — optional for most local work; you can drive
  the pipeline from integration tests without one.

## 1. Install & configure

```bash
npm install
cp .env.example .env
```

Fill in `.env` (see [configuration](../backend/configuration.md) for the full
list). Minimum to boot the HTTP app: the datastore URLs and
`GITHUB_WEBHOOK_SECRET`. To actually run reviews you also need `GITHUB_APP_ID`,
`GITHUB_APP_PRIVATE_KEY`, and `ANTHROPIC_API_KEY`.

Verify what the app will see (secrets masked):

```bash
npm run config:print
```

## 2. Bring up the stack

```bash
make dev      # docker compose up -d --build, then tails app logs
```

This starts **app + redis + postgres**. Compose overrides `REDIS_URL` and
`DATABASE_URL` to the in-network service names regardless of your `.env`. Health:

```bash
curl localhost:3000/health
```

Other helpers: `make up` (background), `make down` (stop), `make nuke` (stop +
delete volumes incl. Postgres data), `make logs`, `make shell`.

### Running without Docker

```bash
# point REDIS_URL / DATABASE_URL at local services, then:
npm run db:migrate     # apply schema
npm run start:dev      # watch mode
```

## 3. Database

```bash
npm run db:migrate       # apply migrations (prisma migrate deploy)
npm run db:migrate:dev   # create+apply a migration after editing schema.prisma
npm run db:generate      # regenerate the Prisma client
npm run db:studio        # browse data
```

## 4. Exercising the pipeline locally

You have three options, easiest first:

1. **Integration tests** (recommended) — spin up real Redis+Postgres in
   containers, drive a full webhook→review→post flow with a fake Claude and fake
   GitHub. No credentials needed:
   ```bash
   npm run test:integration
   ```
2. **Replay a webhook** against the running app: `POST /webhooks/github` with a
   valid `X-Hub-Signature-256` (HMAC-SHA256 of the body with
   `GITHUB_WEBHOOK_SECRET`), `X-GitHub-Event: pull_request`, and an
   `X-GitHub-Delivery` id. See the signing helper in
   `test/integration/review-flow.integration-spec.ts`.
3. **Real GitHub App** pointed at a tunnel (e.g. smee/ngrok) → most realistic,
   needs App + Anthropic credentials and incurs real cost.

## 5. Tests & quality gates

```bash
npm test                 # unit (fast, no Docker; ~6s)
npm run test:cov         # unit + coverage (enforces thresholds)
npm run test:integration # container-backed pipeline + repository tests
npm run test:e2e         # container-backed app boot + /health
npm run lint             # eslint + prettier
npm run build            # nest build (typecheck)
```

> Live prompt tests (real Anthropic) are gated:
> `RUN_LIVE_PROMPT_TESTS=1 ANTHROPIC_API_KEY=… npm run test:integration`.

## Common gotchas

| Symptom | Cause / fix |
|---|---|
| App won't boot, Zod error list | Missing/invalid env — fix the listed keys. |
| Boot error mentioning `pino-pretty` | Dev logging transport; ensure deps installed (`npm install`). |
| Integration tests "no terminal review" | Docker not running, or stale containers — restart Docker. |
| `prisma` version mismatch errors | Use the local binary (`npm run db:*`), not a global `prisma`. |
| Feature flags seem ignored in a test | `ConfigModule` snapshots env at import — set env before importing `AppModule`. |
