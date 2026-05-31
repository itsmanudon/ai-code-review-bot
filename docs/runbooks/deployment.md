# Runbook: Deployment

Build, configure, and run the bot in production.

## Image

Multi-stage `Dockerfile` → a small, non-root runtime image:

```mermaid
flowchart LR
    deps[deps stage<br/>npm ci --omit=dev] --> rt
    build[build stage<br/>npm ci + nest build] --> rt[runtime stage<br/>node:22-alpine, USER app]
    rt --> out[CMD node dist/main.js<br/>EXPOSE 3000]
```

```bash
docker build -t ai-code-review-bot:<tag> .
make image-size   # report runtime image size
```

Runtime image contains only prod `node_modules` + compiled `dist` + `package.json`,
runs as non-root `app`, `NODE_ENV=production`.

## Required services

- **Redis** — queue, dedupe, guardrail counters, PR cache.
- **Postgres** — review history; run migrations before/at startup.

## Configuration (production)

Set the full environment (see [configuration](../backend/configuration.md)).
Production must-haves:

| Var | Why |
|---|---|
| `DATABASE_URL`, `REDIS_URL` | point at managed services |
| `GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | App identity |
| `ANTHROPIC_API_KEY` | the worker |
| `ADMIN_TOKEN` | enable `/admin/*` (else 503) |
| guardrail caps | tune to your budget |
| `NODE_ENV=production` | JSON logs, no pretty transport |

Validate before rollout: the app **fails fast** at boot on bad config.

## Migrations

Apply migrations as a release step (or init container) before the app serves:

```bash
npm run db:migrate     # prisma migrate deploy
```

Never let two versions with incompatible schema serve simultaneously; gate the
rollout on migration success.

## GitHub App setup

1. Create a GitHub App. Permissions:
   - **Pull requests**: Read & write (fetch PRs, post reviews)
   - **Contents**: Read (context files)
   - **Metadata**: Read
2. Subscribe to events: `pull_request`, `issue_comment`,
   `pull_request_review_comment`, `pull_request_review_thread`.
3. Webhook URL → `https://<host>/webhooks/github`; secret → `GITHUB_WEBHOOK_SECRET`.
4. Generate a private key (.pem) → `GITHUB_APP_PRIVATE_KEY` (raw, escaped-`\n`, or
   base64 — all accepted).
5. Install the App on the target org/repos.

## Scaling

The HTTP server and BullMQ worker run **in one process**. To scale:

```mermaid
flowchart TB
    LB[Load balancer] --> A1[replica 1<br/>HTTP + worker]
    LB --> A2[replica 2<br/>HTTP + worker]
    LB --> A3[replica N]
    A1 & A2 & A3 --> R[(shared Redis)]
    A1 & A2 & A3 --> P[(shared Postgres)]
```

- Run **multiple replicas of the same image**. BullMQ distributes jobs across all
  workers connected to the same Redis; jobs are processed once (no double-processing).
- Per-replica throughput is `BULL_CONCURRENCY`; total ≈ `replicas × concurrency`.
- Graceful shutdown: in-flight jobs finish before exit (Nest lifecycle + BullMQ).
- Idempotency (jobId dedupe + DB `findExistingCompleted`) makes restarts/retries safe.

## Health & probes

- Liveness: `GET /health` (also the compose healthcheck).
- Metrics: scrape `GET /metrics` with Prometheus (see
  [observability](../backend/observability.md)).

## Post-deploy smoke check

1. `GET /health` → 200.
2. `GET /metrics` returns exposition text.
3. `GET /admin/spend/<id>` with the bearer token → 200 JSON (confirms DB + Redis).
4. Open a test PR → expect a review within seconds; check Bull Board for the job.
