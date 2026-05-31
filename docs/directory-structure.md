# Directory structure

A map of the repository. Each `src/modules/*` folder is a NestJS module
(providers + controllers, co-located with their `.spec.ts` unit tests).

```
ai-code-review-bot/
├── src/
│   ├── main.ts                      # Bootstrap: NestFactory, rawBody, pino logger, listen
│   ├── app.module.ts                # Root module — wires every feature module + global config
│   │
│   ├── config/                      # Environment validation & inspection
│   │   ├── env.validation.ts        # Zod schema (fail-fast at boot) + decodeGithubPrivateKey
│   │   └── config-print.ts          # `config:print` script — masks secrets for bug reports
│   │
│   ├── events/                      # In-process domain events
│   │   ├── event-bus.service.ts     # Thin typed wrapper over EventEmitter2
│   │   ├── events.module.ts
│   │   └── types.ts                 # REVIEW_EVENTS + ReviewEvent discriminated union
│   │
│   ├── redis/                       # Shared ioredis client (@Global)
│   │   ├── redis.service.ts
│   │   └── redis.module.ts
│   │
│   ├── persistence/                 # Postgres via Prisma (@Global)
│   │   ├── prisma.service.ts        # PrismaClient lifecycle wrapper
│   │   ├── review.repository.ts     # Review/Finding/feedback reads+writes, spend rollups
│   │   ├── installation.repository.ts
│   │   └── persistence.module.ts
│   │
│   ├── observability/               # Logging + metrics
│   │   ├── logging.config.ts        # pino options: redaction, request-id, pretty-in-dev
│   │   ├── metrics.service.ts       # Prometheus counters/histogram
│   │   └── observability.module.ts  # registers metrics + /metrics endpoint
│   │
│   └── modules/
│       ├── webhook/                 # Inbound GitHub webhooks (the hot path)
│       │   ├── webhook.controller.ts
│       │   ├── github-signature.ts  # HMAC-SHA256 signature verification
│       │   ├── webhook-dedupe.service.ts
│       │   ├── command-parser.ts    # /review, /help grammar
│       │   └── slash-command.service.ts
│       │
│       ├── queue/                   # BullMQ producer + worker (the cold path)
│       │   ├── queue.constants.ts   # queue + job names
│       │   ├── review.producer.ts   # @OnEvent → enqueue
│       │   └── review.worker.ts     # @Processor → orchestrates the pipeline
│       │
│       ├── review-engine/           # The review brains
│       │   ├── chunker.ts           # Pre-filter + fit-decreasing chunking
│       │   ├── personas.ts          # generalist/security/performance/maintainability
│       │   ├── prompt.ts            # SYSTEM_PROMPT, renderUserPrompt, output schema
│       │   ├── context-resolver.ts  # Pulls imported files as read-only context
│       │   ├── import-parser.ts     # Relative-import extraction + candidate resolution
│       │   ├── incremental.service.ts # Delta-only re-review planning
│       │   ├── review-engine.service.ts # Orchestration: personas × chunks → merge
│       │   └── types.ts             # Zod finding/review schemas + ReviewArtifact
│       │
│       ├── claude/                  # Anthropic client
│       │   ├── claude.service.ts    # complete() with prompt caching + structured output
│       │   ├── pricing.ts           # MODEL_PRICING + computeCostUsd
│       │   └── types.ts
│       │
│       ├── github/                  # GitHub API surface
│       │   ├── github-auth.service.ts   # App-auth Octokit (cached per installation)
│       │   ├── github-pr.service.ts     # fetchPr (Redis-cached) + compareCommits
│       │   ├── github-review.service.ts # postReview / postNotice + prior-review dismissal
│       │   ├── github-content.service.ts # getFileContent (for context)
│       │   ├── hunk-parser.ts       # Maps finding lines to diff hunks
│       │   ├── rate-limit.tracker.ts # x-ratelimit awareness
│       │   └── types.ts             # PullRequestContext, ChangedFile
│       │
│       ├── guardrails/              # Cost + rate guardrails
│       │   └── guardrails.service.ts
│       │
│       ├── feedback/                # Author-engagement capture (#21)
│       │   └── feedback.service.ts
│       │
│       ├── admin/                   # Authenticated /admin surface
│       │   ├── admin-auth.guard.ts      # Bearer-token Nest guard
│       │   ├── admin-bearer.middleware.ts # Bearer-token Express middleware (Bull Board)
│       │   ├── admin.controller.ts      # GET /admin/spend/:installationId
│       │   └── queue-dashboard.module.ts # Bull Board at /admin/queues
│       │
│       └── health/                 # GET /health
│           └── health.controller.ts
│
├── prisma/
│   ├── schema.prisma                # Models, enums, indexes
│   └── migrations/                  # SQL migrations (prisma migrate)
│
├── test/
│   ├── jest.setup.ts                # Env defaults for tests
│   ├── jest-e2e.json                # e2e config (container-backed)
│   ├── jest-integration.json        # integration config (container-backed)
│   ├── app.e2e-spec.ts              # Boots AppModule against real containers
│   ├── fixtures/github/             # Sanitized PR fixtures
│   └── integration/
│       ├── support/                 # testcontainers helpers + fakes (Claude, Octokit)
│       ├── review-flow.integration-spec.ts
│       ├── review-repository.integration-spec.ts
│       └── golden-prompt.integration-spec.ts  # Live API, gated by RUN_LIVE_PROMPT_TESTS
│
├── docs/                            # You are here — backend/ database/ schema/ middleware/ frontend/ runbooks/
├── scripts/                         # print-config.ts (config:print)
├── Dockerfile                       # Multi-stage build → non-root runtime image
├── docker-compose.yml               # Local stack: app + redis + postgres
├── Makefile                         # dev/up/down/logs/shell wrappers
└── .env.example                     # Documented environment template
```

## Where things live, by question

| "Where is…" | File |
|---|---|
| the HTTP entrypoint? | `src/main.ts` |
| the webhook signature check? | `src/modules/webhook/github-signature.ts` |
| the job that runs a review? | `src/modules/queue/review.worker.ts` |
| the Claude prompt? | `src/modules/review-engine/prompt.ts` |
| the cost caps? | `src/modules/guardrails/guardrails.service.ts` + `src/config/env.validation.ts` |
| the DB schema? | `prisma/schema.prisma` |
| the data/API contracts? | [`docs/schema/`](./schema/README.md) (Claude I/O, events, job, DTOs, HTTP, env) |
| the env var list? | `.env.example` + `src/config/env.validation.ts` |
| the admin spend API? | `src/modules/admin/admin.controller.ts` |
