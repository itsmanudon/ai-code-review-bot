# ai-code-review-bot — Documentation

A NestJS service that reviews GitHub pull requests with Claude. A GitHub App
webhook fires on PR activity, the work is queued, and a background worker runs a
chunked, multi-persona review through Claude and posts inline comments back to
the PR — under per-installation cost guardrails, with results persisted to
Postgres.

## Tech stack

| Concern | Choice |
|---|---|
| Runtime | Node.js 22, TypeScript 5 |
| Framework | NestJS 11 (Express platform) |
| Queue | BullMQ on Redis |
| Datastore | Postgres via Prisma 6 |
| Cache / counters | Redis (ioredis) |
| LLM | Anthropic Claude (`@anthropic-ai/sdk`) with prompt caching |
| GitHub | GitHub App auth via `@octokit/rest` + `@octokit/auth-app` |
| Logging | `nestjs-pino` (structured JSON) |
| Metrics | Prometheus via `@willsoto/nestjs-prometheus` |
| Tests | Jest (unit) + testcontainers (integration/e2e) |

## How to navigate these docs

| Section | What's inside |
|---|---|
| [architecture.md](./architecture.md) | The end-to-end system flow and the domain-event taxonomy. **Start here.** |
| [directory-structure.md](./directory-structure.md) | Annotated map of every directory and file. |
| [backend/](./backend/README.md) | The service internals, module by module. |
| [middleware/](./middleware/README.md) | The HTTP request-path cross-cutting layer (rawBody, signature, logging, guards). |
| [database/](./database/README.md) | Postgres schema, ER diagram, repositories, migrations. |
| [schema/](./schema/README.md) | Data & API contracts: Claude I/O, events, the job, GitHub DTOs, HTTP, env. |
| [frontend/](./frontend/README.md) | UI surfaces (there is no first-party SPA — read this to understand why). |
| [runbooks/](./runbooks/README.md) | Operational guides: local dev, deploy, cost, queue ops, incidents. |

Working in this repo with an AI agent? The repo-root [CLAUDE.md](../CLAUDE.md)
(plus [`src/CLAUDE.md`](../src/CLAUDE.md) and [`test/CLAUDE.md`](../test/CLAUDE.md))
distills the conventions and gotchas these docs cover.

## Common commands

| Command | What it does |
|---|---|
| `make dev` | Docker stack (app + redis + postgres), tails app logs |
| `npm run start:dev` | Watch mode on host Node (needs Redis + Postgres reachable) |
| `npm test` | Unit tests — DB-free, 80% coverage gate |
| `npm run test:integration` | Integration tests against throwaway testcontainers |
| `npm run lint` / `npm run format` | ESLint / Prettier |
| `npm run db:migrate:dev` | Create + apply a Prisma migration |
| `npm run config:print` | Print validated config with secrets masked |

Full local-dev setup: [runbooks/local-development.md](./runbooks/local-development.md).

## The 30-second mental model

```mermaid
flowchart LR
    GH[GitHub PR event] -->|webhook| WH[Webhook controller]
    WH -->|pr.review.requested| Q[(BullMQ / Redis)]
    Q --> W[Review worker]
    W --> GR{Guardrails}
    W --> ENG[Review engine]
    ENG --> CL[Claude]
    W --> POST[Post review to GitHub]
    W --> DB[(Postgres)]
```

- **Hot path** (the webhook) does as little as possible: verify, dedupe, enqueue.
- **Cold path** (the worker) does the expensive work off-request: budget checks,
  PR fetch, chunking, the Claude calls, posting, and persistence.
- Everything the worker touches is guarded by **cost controls** and recorded for
  **idempotency** (never review the same head SHA twice).

## Conventions

- Issue references like `(#19)` in code/docs point at the original GitHub issues
  that introduced a feature.
- Redis keys are namespaced by purpose (`webhook:dedupe:*`, `guard:*`, `pr:ctx:*`).
- All money is tracked internally in **micro-USD** (integer) to avoid float drift,
  and surfaced as USD at the edges.
