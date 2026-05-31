# Architecture

`ai-code-review-bot` is a NestJS service that reviews GitHub pull requests with
Claude. A GitHub webhook arrives on the hot path, work is handed to a BullMQ
queue, and a worker orchestrates the review pipeline off-request. Modules are
glued together with in-process domain events (`@nestjs/event-emitter`) at the
entry point, and by direct service calls inside the worker.

> This is the system-level overview. For module-by-module detail see
> [backend/](./backend/README.md); for the full doc index see
> [docs/README.md](./README.md).

## Module responsibilities

| Module | Responsibility |
|---|---|
| `webhook` | Verify the webhook signature, dedupe deliveries (Redis), parse `pull_request` / `issue_comment` payloads, emit `pr.review.requested`. Slash commands (`/review`) emit the same event with a `jobIdSuffix`. |
| `events` | The `EventBus` wrapper over `EventEmitter2` and the strongly-typed event taxonomy (`ReviewEvent` discriminated union). |
| `queue` | `ReviewProducer` turns `pr.review.requested` into a BullMQ job (deduped by `owner/repo:pr:headSha`). `ReviewWorker` consumes and orchestrates the pipeline. |
| `github` | App-auth Octokit (`GithubAuthService`), PR fetch + diff (`GithubPrService`, Redis-cached per head SHA), and review posting (`GithubReviewService`). |
| `review-engine` | Chunking, optional context resolution, optional incremental (delta) planning, and multi-persona review orchestration. |
| `claude` | `ClaudeService` — the Anthropic client with prompt caching, structured output, and cost accounting. |
| `guardrails` | Per-installation daily caps, per-review pre-flight cost ceiling, spend recording (Redis). |
| `persistence` | Prisma over Postgres — review rows, findings, feedback, and spend rollups. |
| `redis` | Shared ioredis client (dedupe, guardrail counters, PR cache). |
| `observability` | Structured logging (pino) and Prometheus metrics; `/metrics` + `/health`. |
| `feedback` | Capture author engagement on findings (replies, resolved threads) back into Postgres (#21). |
| `admin` | Bearer-gated `/admin/spend/:id` cost API and the Bull Board queue dashboard at `/admin/queues`. |

## Request → review flow

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant WH as WebhookController
    participant Bus as EventBus
    participant Prod as ReviewProducer
    participant Q as BullMQ (Redis)
    participant W as ReviewWorker
    participant GR as Guardrails
    participant PR as GithubPrService
    participant Eng as ReviewEngine
    participant CL as ClaudeService
    participant Post as GithubReviewService
    participant DB as Persistence

    GH->>WH: POST /webhooks/github (signed)
    WH->>WH: verify signature + dedupe delivery (Redis)
    WH-->>Bus: emit pr.review.requested
    Bus-->>Prod: @OnEvent(pr.review.requested)
    Prod->>Q: add job (jobId = owner/repo:pr:headSha)
    Q-->>W: process(job)
    W->>DB: findExistingCompleted? (idempotency short-circuit)
    W-->>Bus: emit pr.review.started
    W->>DB: createPending + markRunning
    W->>GR: checkInstallation (daily budget)
    W->>PR: fetchPr (Redis-cached per head SHA)
    W->>Eng: plan (incremental delta on synchronize)
    W->>GR: checkPreflight (per-review ceiling)
    W->>Eng: review(ctx)
    Eng->>CL: complete(...) per persona × chunk
    CL-->>Eng: findings + cost
    W->>GR: record(spend)
    W->>Post: postReview (inline comments + summary)
    W->>DB: markCompleted (+ findings)
    W-->>Bus: emit pr.review.completed
    Note over W,Bus: on error: markFailed + emit pr.review.failed
```

The worker performs persistence and posting **inline** (direct service calls),
not via event consumers — the events below are an observability and extension
surface.

## Event taxonomy

Defined in [`src/events/types.ts`](../src/events/types.ts) as a discriminated
union (`ReviewEvent`), so a `switch` over event names is exhaustiveness-checked
by the compiler.

| Event | Emitted by | Consumed by |
|---|---|---|
| `pr.review.requested` | `WebhookController`, `SlashCommandService` | `ReviewProducer` |
| `pr.review.started` | `ReviewWorker` | _none yet — reserved for metrics/notifiers_ |
| `pr.review.chunk.completed` | _reserved; not currently emitted_ | _none_ |
| `pr.review.completed` | `ReviewWorker` | _none yet — reserved for notifiers (e.g. Slack)_ |
| `pr.review.failed` | `ReviewWorker` | _none yet — reserved for a dead-letter handler_ |

`@nestjs/event-emitter` is in-process. Cross-process fan-out (multiple workers
reacting to one request) is BullMQ's job, not the emitter's — the two are not
interchangeable.

## Extending the pipeline

Adding a consumer (e.g. a Slack notifier on `pr.review.completed`) is a new
`@OnEvent` subscriber in a new module — no changes to the emitters. Modules
communicate through DTOs/event payloads and the queue, not by importing each
other's services, except where there is a genuine contract (shared types, the
engine's public methods the worker calls).
