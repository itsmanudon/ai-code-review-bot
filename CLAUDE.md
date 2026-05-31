# CLAUDE.md

Guidance for Claude Code (and other AI agents) working in this repository. Keep
this file accurate when behavior changes; humans read it too.

## What this is

A single NestJS 11 application — a GitHub App that reviews pull requests with
Claude. **Not a monorepo.** The HTTP server and the BullMQ worker run in the
**same process**; you scale by running more replicas of the one Docker image.

Full prose docs live in [`docs/`](./docs/README.md) and are kept in sync with the
code — prefer reading the relevant `docs/` page over re-deriving behavior from
scratch. This file is the orientation layer; `docs/` is the depth.

## Mental model (read before changing the pipeline)

```
GitHub webhook ──▶ WebhookController ──▶ emit pr.review.requested
                   (verify HMAC, dedupe)        │
                                                 ▼
                                  ReviewProducer (@OnEvent) ──▶ BullMQ job
                                                                    │
                                                                    ▼
                                                            ReviewWorker.process()
```

- **Hot path** = `src/modules/webhook` + `src/modules/queue/review.producer.ts`.
  Do the minimum: verify signature, dedupe the delivery, enqueue. No GitHub or
  Claude calls here.
- **Cold path** = `src/modules/queue/review.worker.ts` — the orchestration heart.
  Read it first when touching review behavior. It is a linear sequence:
  idempotency short-circuit → `createPending`/`markRunning` → installation
  budget check → fetch PR → incremental plan → pre-flight cost check → engine
  review → record spend → post to GitHub → `markCompleted`. Any throw →
  `markFailed` + `pr.review.failed` + rethrow (BullMQ retries).
- The worker does persistence and GitHub posting **inline via direct service
  calls**, not via event consumers. The `pr.review.*` events
  (`src/events/types.ts`) are an observability/extension surface — most have no
  consumer yet.

## Where things live

| Task | Start at |
|---|---|
| Webhook intake / signature / slash commands | `src/modules/webhook/` |
| Enqueue logic | `src/modules/queue/review.producer.ts` |
| The review orchestration | `src/modules/queue/review.worker.ts` |
| Chunking / personas / prompts / incremental | `src/modules/review-engine/` |
| The Claude client + cost accounting | `src/modules/claude/claude.service.ts`, `pricing.ts` |
| Cost caps & circuit breaker | `src/modules/guardrails/guardrails.service.ts` |
| GitHub API (auth, PR fetch, posting) | `src/modules/github/` |
| DB access | `src/persistence/*.repository.ts` (never use `PrismaClient` directly) |
| DB schema | `prisma/schema.prisma` |
| Data/API contracts (Claude I/O, events, job, DTOs, HTTP, env) | [docs/schema/](./docs/schema/README.md) |
| Env vars | `src/config/env.validation.ts` + `.env.example` |
| Logging / metrics | `src/observability/` |
| Admin spend API + Bull Board | `src/modules/admin/` |

A fuller annotated map is in [docs/directory-structure.md](./docs/directory-structure.md).

## Commands

```bash
make dev                     # docker compose up (app + redis + postgres), tail app logs
npm run start:dev            # watch mode on host Node (needs Redis + Postgres reachable)
npm test                     # unit tests — DB-free, enforces 80% line/statement coverage
npm run test:integration     # integration tests against throwaway testcontainers (runInBand)
npm run test:e2e             # boots AppModule against real containers
npm run lint                 # eslint
npm run format               # prettier --write
npm run db:migrate:dev       # create + apply a Prisma migration from schema changes
npm run db:generate          # regenerate the Prisma client after editing the schema
npm run config:print         # print validated config with secrets masked
```

After editing `prisma/schema.prisma`, run `npm run db:generate` (and
`db:migrate:dev` for a migration) or types won't match.

## Conventions that aren't obvious from the code

- **Money is integer micro-USD internally**, surfaced as USD only at the edges —
  avoids float drift. Don't introduce float USD arithmetic in the hot loop.
- **Repositories only.** Service code never touches `PrismaClient` directly; go
  through `ReviewRepository` / `InstallationRepository` (`PersistenceModule` is
  `@Global`).
- **Fail-open caches, fail-closed money.** Redis cache misses fall back to live
  fetches; guardrail checks *block* work when budgets are exhausted. Preserve
  this asymmetry.
- **Idempotency is layered** — BullMQ jobId (`owner/repo:pr:headSha`), Redis
  delivery-id dedupe, and the DB `findExistingCompleted` short-circuit. Don't
  remove one assuming another covers it; they cover different failure modes.
- **Redis keys are namespaced by purpose** (`webhook:dedupe:*`, `guard:*`,
  `pr:ctx:*`). Follow the prefix convention for new keys.
- **Config is validated at boot** with Zod (`validateEnv`). Add new settings to
  `env.validation.ts` *and* `.env.example`; the app fails fast on invalid env.
- **Issue refs like `(#19)` in code/docs** point at the GitHub issue that
  introduced a feature — useful for archaeology, leave them in place.
- **Feature flags** gate optional pipeline stages: `MULTI_PERSONA_REVIEW_ENABLED`,
  `INCREMENTAL_REVIEW_ENABLED`, `CONTEXT_AWARE_REVIEW_ENABLED`. New optional
  behavior should be flag-gated the same way.

## Adding things

- **A new pipeline stage** → add it to the worker sequence in `review.worker.ts`,
  guard it behind a flag if optional, and keep it within the try/catch so
  failures mark the review failed.
- **A new reaction to review lifecycle** (e.g. a Slack notifier) → add an
  `@OnEvent('pr.review.completed')` subscriber in a new module. Don't edit the
  emitters; events are the extension seam.
- **A new module** → wire it into `src/app.module.ts`. Modules talk via
  DTOs/event payloads and the queue, not by importing each other's services,
  except for genuine contracts (shared types, the engine's public methods).
- **A new env var** → `env.validation.ts` + `.env.example` + the relevant
  `docs/` page.
- **A new Claude model** → add its pricing to `MODEL_PRICING` in
  `src/modules/claude/pricing.ts` (unknown models fall back to Sonnet pricing).

## Testing

Three suites — see [test/CLAUDE.md](./test/CLAUDE.md) for the gotchas:

- `npm test` — unit, co-located `*.spec.ts`, no DB/Redis, **80% coverage gate**.
- `npm run test:integration` — real Postgres/Redis via testcontainers; Claude and
  Octokit are faked.
- `npm run test:e2e` — boots the whole `AppModule` against containers.

Add unit specs next to the code you change. Don't let coverage drop below the
gate, and don't reach for the network in unit tests.

## Subtree guides

- [`src/CLAUDE.md`](./src/CLAUDE.md) — module structure and code conventions.
- [`test/CLAUDE.md`](./test/CLAUDE.md) — the unit/integration/e2e split and env pitfalls.
- [`src/modules/queue/CLAUDE.md`](./src/modules/queue/CLAUDE.md) — the worker spine + idempotency/guardrail ordering.
- [`src/modules/review-engine/CLAUDE.md`](./src/modules/review-engine/CLAUDE.md) — chunking, personas, context, prompt/versioning.
- [`src/modules/github/CLAUDE.md`](./src/modules/github/CLAUDE.md) — DTO boundary, fail-open caches, rate limits.
- [`prisma/CLAUDE.md`](./prisma/CLAUDE.md) — schema-change + migration workflow.
- [`docs/CLAUDE.md`](./docs/CLAUDE.md) — how the docs are organized and when to update them.

## House rules

- Match the surrounding code's style; comments explain *why*, not *what*.
- Commits follow Conventional Commits (`commitlint` enforces it via Husky).
- Run `npm run lint` and `npm test` before declaring a change done.
- Don't commit or push unless asked.
