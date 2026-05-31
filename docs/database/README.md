# Database

Postgres, accessed through **Prisma 6**. The database is the durable record of
every review: its status, cost, outcome, the findings it produced, and the
author feedback those findings later received. It also backs server-side
idempotency (never review the same head SHA twice) and the cost-by-day rollups.

- Schema: [`prisma/schema.prisma`](../../prisma/schema.prisma)
- Migrations: [`prisma/migrations/`](../../prisma/migrations/)
- Access layer: `src/persistence/` (Prisma service + repositories)

> Redis is the *other* datastore but holds only ephemeral state (dedupe keys,
> guardrail counters, PR-context cache). It is not modeled here — see
> [backend/guardrails-and-cost via claude-and-cost](../backend/claude-and-cost.md)
> and [ingestion](../backend/ingestion.md).

## Entity-relationship diagram

```mermaid
erDiagram
    Installation ||--o{ Review : "has many"
    Review ||--o{ Finding : "has many"
    Finding ||--o| FindingFeedback : "has zero or one"

    Installation {
        BigInt   id PK "GitHub installation id"
        String   account "owner login"
        String   plan "default 'free'"
        Int      dailyReviewCap "default 200"
        Decimal  dailyUsdCap "default 20.0"
        DateTime createdAt
        DateTime updatedAt
    }

    Review {
        String        id PK "cuid"
        BigInt        installationId FK
        String        owner
        String        repo
        Int           prNumber
        String        headSha
        String        promptVersion
        String        model
        ReviewStatus  status "pending|running|completed|failed|skipped"
        DateTime      startedAt
        DateTime      finishedAt
        Int           inputTokens
        Int           outputTokens
        Int           cacheReadTokens
        Int           cacheWriteTokens
        Decimal       costUsd
        ReviewOutcome outcome "approve|comment|request_changes"
        String        skipReason
        String        failureReason
        Json          personas "PersonaId[]"
        BigInt        githubReviewId
        DateTime      createdAt
        DateTime      updatedAt
    }

    Finding {
        String          id PK "cuid"
        String          reviewId FK
        String          filePath
        Int             lineNumber
        FindingSeverity severity "blocker|concern|nit"
        FindingCategory category "bug|security|perf|maintainability|tests|docs"
        PersonaId       persona "nullable"
        String          message
        String          suggestion "nullable"
        BigInt          githubCommentId "nullable, set when inline comment posted"
        DateTime        createdAt
    }

    FindingFeedback {
        String           findingId PK,FK
        FeedbackReaction reaction "addressed|acknowledged|dismissed|disputed"
        String           dismissedBy "GitHub login, nullable"
        String           dismissedReason "nullable"
        DateTime         createdAt
    }
```

## Tables

### `installations`
One row per GitHub App installation. Created lazily on the first review for that
installation (`InstallationRepository.ensure`). Holds per-installation cap
overrides (`dailyReviewCap`, `dailyUsdCap`) that can eventually supersede the
global env defaults.

- PK `id` is a **BigInt** — GitHub installation ids are 64-bit.

### `reviews`
One row per review attempt for a `(installation, owner, repo, prNumber, headSha)`.

| Constraint / index | Purpose |
|---|---|
| `@@unique([installationId, owner, repo, prNumber, headSha])` | **Idempotency.** A redelivered webhook on the same head SHA upserts the same row instead of starting a second review. |
| `@@index([installationId, createdAt])` | Powers the `spendByDay` rollup query efficiently. |

Lifecycle of `status`:

```mermaid
stateDiagram-v2
    [*] --> pending: createPending (worker start)
    pending --> running: markRunning
    running --> completed: markCompleted (+ findings)
    running --> failed: markFailed (failureReason)
    running --> skipped: markSkipped (skipReason)
    pending --> skipped: guardrail skip before run
    completed --> [*]
    failed --> [*]
    skipped --> [*]
```

Token + cost columns (`inputTokens`, `cacheReadTokens`, `costUsd`, …) are stamped
at completion. `costUsd` is `Decimal(10,6)`; `dailyUsdCap` is `Decimal(10,4)`.

### `findings`
One row per finding in a completed review. `githubCommentId` is set when the
finding was posted as an **inline** comment (null for findings demoted to the
summary because their line fell outside a diff hunk). That id is the join key the
feedback loop uses.

- `onDelete: Cascade` from `reviews` — deleting a review removes its findings.
- Indexed on `reviewId` and `githubCommentId`.

### `finding_feedback`
Zero-or-one per finding. The durable form of author engagement (#21): a reply, a
👍, a resolved thread, or a dismissal. Kept in a separate table so a dismissal can
carry an actor (`dismissedBy`) and reason without denormalizing the finding.

## Enums

| Enum | Values |
|---|---|
| `ReviewStatus` | `pending`, `running`, `completed`, `failed`, `skipped` |
| `ReviewOutcome` | `approve`, `comment`, `request_changes` |
| `FindingSeverity` | `blocker`, `concern`, `nit` |
| `FindingCategory` | `bug`, `security`, `perf`, `maintainability`, `tests`, `docs` |
| `PersonaId` | `generalist`, `security`, `performance`, `maintainability` |
| `FeedbackReaction` | `addressed`, `acknowledged`, `dismissed`, `disputed` |

## Access layer (repositories)

All DB access goes through repositories in `src/persistence/` — service code
never touches `PrismaClient` directly. `PersistenceModule` is `@Global`, so
`ReviewRepository` and `InstallationRepository` are injectable anywhere.

### `PrismaService`
`PrismaClient` subclass with Nest lifecycle: `onModuleInit` → `$connect()`
(logs "Postgres connection pool ready"), `onModuleDestroy` → `$disconnect()`.
Single shared connection pool per process.

### `ReviewRepository`

| Method | Purpose |
|---|---|
| `createPending(input)` | Upsert the `pending` row for the coordinates (idempotent across BullMQ retries). |
| `markRunning(reviewId)` | `running` + `startedAt`. |
| `markCompleted(input)` | Transactional: update the review **and** replace its findings. |
| `markFailed(reviewId, reason)` | `failed` + `failureReason` + `finishedAt`. |
| `markSkipped(reviewId, reason)` | `skipped` + `skipReason` + `finishedAt`. |
| `findExistingCompleted(coords)` | Idempotency short-circuit — a completed review for these exact coordinates. |
| `findByCoordinates(coords)` | Latest review (with findings) for the coordinates. |
| `findMostRecentForPr(installationId, owner, repo, prNumber)` | Most recent completed review across all head SHAs — used by incremental re-review. |
| `recordFeedbackByCommentId(commentId, reaction, dismissedBy?, dismissedReason?)` | Upsert feedback by GitHub comment id; returns `null` if the comment maps to no finding. |
| `spendByDay(installationId, days = 30)` | Per-day USD + review-count rollup. |

`spendByDay` is a raw query (Prisma `groupBy` can't `date_trunc`):

```sql
SELECT date_trunc('day', "createdAt") AS day,
       SUM("costUsd")::TEXT          AS total_usd,
       COUNT(*)                       AS review_count
FROM reviews
WHERE "installationId" = $1 AND "createdAt" >= $2
GROUP BY day ORDER BY day DESC
```

→ `SpendByDay { day: Date; totalUsd: number; reviewCount: number }`.

### `InstallationRepository`

| Method | Purpose |
|---|---|
| `ensure(id, account)` | Upsert the installation row (called before the first persisted review). |
| `findById(id)` | Look up an installation. |

## Migrations

Prisma migrations live in `prisma/migrations/` (initial: `20260530210741_init`).

| Command | When |
|---|---|
| `npm run db:migrate` | Apply pending migrations (`prisma migrate deploy`) — production/CI and container start. |
| `npm run db:migrate:dev` | Create + apply a migration from schema changes — local dev. |
| `npm run db:generate` | Regenerate the Prisma client after editing the schema. |
| `npm run db:studio` | Open Prisma Studio to browse data locally. |

> Integration tests run `prisma migrate deploy` against a throwaway Postgres
> container before the suite (see `test/integration/support/containers.ts`).

## Testing the persistence layer

`test/integration/review-repository.integration-spec.ts` exercises the real
repository against a container Postgres (idempotent `createPending`,
transactional `markCompleted`, `spendByDay` aggregation, etc.). It is **not** in
the unit suite — `npm test` stays DB-free; these run under `npm run test:integration`.
