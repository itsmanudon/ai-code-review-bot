# prisma/ — schema & migrations

The Postgres schema (`schema.prisma`) and its SQL migrations (`migrations/`). This
is the durable record of every review, its findings, and the feedback they receive.
Full prose + ER diagram: [docs/database/README.md](../docs/database/README.md). The
type-contract view: [docs/schema/](../docs/schema/README.md).

## The change workflow (don't skip a step)

```bash
# 1. edit prisma/schema.prisma
npm run db:migrate:dev   # create + apply a migration locally (names it; writes migrations/)
npm run db:generate      # regenerate the Prisma client so TS types match
# 3. update the access layer (src/persistence/*.repository.ts) and the docs
```

- **Editing the schema without `db:generate` desyncs the types** — the client won't
  know about your new field and TS will lie. Always regenerate.
- **`db:migrate:dev` (dev) vs `db:migrate` (deploy).** `:dev` creates migrations from
  schema diffs locally; plain `db:migrate` = `prisma migrate deploy`, applies pending
  migrations only — that's what CI, the container start, and integration tests run.
  Never hand-edit a migration that's already been deployed.
- **Migrations are immutable history.** To change something, add a new migration;
  don't rewrite `20260530210741_init` or any committed migration.

## Schema invariants to preserve

- **`Review` is keyed by `(installationId, owner, repo, prNumber, headSha)`** —
  this `@@unique` is server-side idempotency. A redelivered webhook on the same SHA
  must upsert the same row, not create a second review. Don't drop or loosen it.
- **`installationId` is `BigInt`** — GitHub installation ids are 64-bit. Keep
  BigInt; the same applies to `githubReviewId` / `githubCommentId`.
- **Money columns are `Decimal`, not float** — `costUsd` is `Decimal(10,6)`,
  `dailyUsdCap` is `Decimal(10,4)`. Don't switch to `Float`. (Internally the app
  tracks micro-USD integers; Decimal is the at-rest form.)
- **`@@index([installationId, createdAt])`** backs the `spendByDay` rollup — keep it
  if you touch the reviews table.
- **Enums are shared contracts.** `ReviewOutcome`, `FindingSeverity`,
  `FindingCategory`, `PersonaId`, `FeedbackReaction` line up 1:1 with the engine's
  TS enums (`src/modules/review-engine/types.ts`, `personas.ts`). Adding a value
  means changing **both** sides + the docs, or the mapping breaks at write time.
- **Cascades are intentional.** `Finding` and `FindingFeedback` cascade-delete from
  their parents — deleting a review cleans up its findings and feedback.

## Access only through repositories

Nothing outside `src/persistence/` touches `PrismaClient`. Feature code injects
`ReviewRepository` / `InstallationRepository` (`PersistenceModule` is `@Global`).
If you add a query, add a repository method — don't inject `PrismaService` into a
feature module.

## Testing schema changes

The integration suite runs `node_modules/.bin/prisma migrate deploy` (the **pinned**
binary, not `npx`) against a throwaway Postgres container before the tests. After a
schema change, run `npm run test:integration` to confirm migrations apply cleanly and
the repositories still pass. See [test/CLAUDE.md](../test/CLAUDE.md).
