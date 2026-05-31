# Backend

The service is a single NestJS application. The HTTP server and the BullMQ worker
run **in the same process** today (scale by running more replicas of the same
image — see [deployment](../runbooks/deployment.md)). Modules are wired together
in `src/app.module.ts`; cross-module communication at the entrypoint is via
in-process domain events, and inside the worker via direct service calls.

## Module map

```mermaid
flowchart TB
    subgraph Global["Global modules"]
      CFG[ConfigModule<br/>env.validation]
      REDIS[RedisModule]
      PERS[PersistenceModule<br/>Prisma]
      OBS[ObservabilityModule<br/>logging + metrics]
      EVT[EventsModule<br/>EventBus]
    end

    subgraph Intake
      WH[WebhookModule]
      Q[QueueModule]
    end

    subgraph Pipeline
      RE[ReviewEngineModule]
      CL[ClaudeModule]
      GH[GithubModule]
      GR[GuardrailsModule]
    end

    subgraph Side
      FB[FeedbackModule]
      ADM[AdminModule]
      QD[QueueDashboardModule]
      HC[HealthModule]
    end

    WH --> EVT
    WH --> GH
    WH --> FB
    Q --> RE & GH & GR & PERS
    RE --> CL & GH
    GR --> REDIS
    GH --> REDIS
    ADM --> PERS & GR
    FB --> PERS
```

## Module responsibilities

| Module | Doc | Responsibility |
|---|---|---|
| `WebhookModule` | [ingestion](./ingestion.md) | Verify, dedupe, and translate GitHub webhooks into `pr.review.requested`; handle slash commands. |
| `QueueModule` | [worker-and-pipeline](./worker-and-pipeline.md) | Producer (event → BullMQ job) + worker (job → review pipeline). |
| `ReviewEngineModule` | [worker-and-pipeline](./worker-and-pipeline.md) | Chunking, persona selection, context resolution, incremental planning, merge. |
| `ClaudeModule` | [claude-and-cost](./claude-and-cost.md) | Anthropic client with prompt caching + cost accounting. |
| `GuardrailsModule` | [claude-and-cost](./claude-and-cost.md) | Per-installation caps, per-review ceiling, global breaker. |
| `GithubModule` | [github-integration](./github-integration.md) | App auth, PR fetch (cached), review posting, content, rate-limit tracking. |
| `PersistenceModule` | [persistence-and-feedback](./persistence-and-feedback.md) + [database](../database/README.md) | Prisma + repositories. |
| `FeedbackModule` | [persistence-and-feedback](./persistence-and-feedback.md) | Capture author engagement on findings. |
| `ObservabilityModule` | [observability](./observability.md) | pino logging + Prometheus metrics + `/metrics`. |
| `AdminModule` / `QueueDashboardModule` | [admin](./admin.md) | Bearer-gated spend API + Bull Board. |
| `ConfigModule` | [configuration](./configuration.md) | Validated environment. |
| `EventsModule` | [architecture](../architecture.md) | Typed `EventBus` over EventEmitter2. |
| `HealthModule` | — | `GET /health`. |

## Request lifecycle (end to end)

```mermaid
sequenceDiagram
    autonumber
    participant GH as GitHub
    participant WH as WebhookController
    participant Bus as EventBus
    participant Prod as ReviewProducer
    participant Q as BullMQ (Redis)
    participant W as ReviewWorker
    participant GR as Guardrails
    participant PR as GithubPrService
    participant Inc as Incremental
    participant Eng as ReviewEngine
    participant CL as Claude
    participant Post as GithubReviewService
    participant DB as Postgres

    GH->>WH: POST /webhooks/github (signed)
    WH->>WH: verify HMAC + dedupe delivery
    WH-->>Bus: emit pr.review.requested
    Bus-->>Prod: @OnEvent
    Prod->>Q: add job (jobId=owner/repo:pr:headSha)
    Q-->>W: process(job)
    W->>DB: findExistingCompleted? short-circuit if done
    W-->>Bus: emit pr.review.started
    W->>DB: createPending + markRunning
    W->>GR: checkInstallation (daily caps + global breaker)
    W->>PR: fetchPr (Redis-cached per head SHA)
    W->>Inc: plan (delta-only on synchronize)
    W->>GR: checkPreflight (per-review ceiling)
    W->>Eng: review(ctx) — personas × chunks
    Eng->>CL: complete() per task (prompt-cached)
    W->>GR: record(spend)
    W->>Post: postReview (inline comments + summary)
    W->>DB: markCompleted (+ findings)
    W-->>Bus: emit pr.review.completed
    Note over W,DB: any throw → markFailed + emit pr.review.failed (BullMQ retries)
```

## Cross-cutting principles

- **Idempotency everywhere.** BullMQ jobId dedupe, Redis delivery dedupe, and the
  DB `findExistingCompleted` short-circuit all protect against duplicate reviews.
- **Fail-open caches, fail-closed money.** Redis cache misses/errors fall back to
  live fetches; guardrail checks block work when budgets are exhausted.
- **Everything costs money, so everything is measured.** Each Claude call records
  tokens + USD; the worker records spend before posting.

Read the per-area pages next:
[ingestion](./ingestion.md) ·
[worker-and-pipeline](./worker-and-pipeline.md) ·
[claude-and-cost](./claude-and-cost.md) ·
[github-integration](./github-integration.md) ·
[persistence-and-feedback](./persistence-and-feedback.md) ·
[observability](./observability.md) ·
[admin](./admin.md) ·
[configuration](./configuration.md)
