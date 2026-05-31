# test/ — testing guide

Three suites with different configs and infrastructure needs. See the root
[CLAUDE.md](../CLAUDE.md) for the commands.

## The three suites

| Suite | Command | Config | Infra | Speed |
|---|---|---|---|---|
| Unit | `npm test` | `jest` block in `package.json` (`rootDir: src`) | none | fast |
| Integration | `npm run test:integration` | `test/jest-integration.json` (`--runInBand --forceExit`) | Postgres + Redis via testcontainers | slow |
| E2E | `npm run test:e2e` | `test/jest-e2e.json` | containers | slow |

- **Unit** specs are co-located in `src/` as `*.spec.ts`. No DB, no Redis, no
  network. They enforce an **80% line/statement** coverage gate (73% branches,
  75% functions) — keep new code covered. `.module.ts` and `main.ts` are excluded.
- **Integration** specs live in `test/integration/*.integration-spec.ts` and use
  real Postgres/Redis containers (`support/containers.ts`) with **faked Claude and
  Octokit** (`support/fakes.ts`). They self-skip when Docker is unavailable, so a
  laptop without Docker still gets a green unit run.
- **E2E** (`test/app.e2e-spec.ts`) boots the whole `AppModule` against containers.

`test/jest.setup.ts` seeds PEM-shaped/min-length env stubs so `validateEnv` passes
without real credentials.

## Gotchas (these have bitten before)

- **`ConfigService` snapshots `process.env` at module-import time.** When booting
  `AppModule` in a test, set the container `DATABASE_URL` / `REDIS_URL` (and
  `NODE_ENV=production` where the test needs prod behavior) **before** the app
  boots — mutating env after import has no effect. The container helper wires the
  URLs into `process.env` before Nest starts for exactly this reason.
- **Use the pinned Prisma binary**, not `npx prisma`. `support/containers.ts`
  calls `node_modules/.bin/prisma migrate deploy`; `npx` can resolve a newer
  major with a different schema dialect against the throwaway DB.
- **Integration tests run `--runInBand`.** They share Docker resources and are not
  safe to parallelize; don't remove the flag.
- **Fakes are deterministic by design.** `FakeClaudeService` returns a fixed,
  schema-valid review whose finding is anchored to a line inside the fixture PR's
  diff hunk, so the poster produces a real inline comment. If you change the
  fixture diff, keep the finding's `line` inside a hunk or the inline-comment
  assertions break.
- **`golden-prompt.integration-spec.ts` hits the live Anthropic API** and is gated
  by `RUN_LIVE_PROMPT_TESTS` — it stays off by default and needs a real key.

## Adding tests

- Bug fix or new branch in `src/` → add/extend the co-located unit spec.
- New cross-component behavior (DB writes, queue flow, posting) → an integration
  spec using the container + fake helpers in `test/integration/support/`.
- Reuse `test/fixtures/github/` PR fixtures rather than hand-rolling payloads.
