# Configuration

All configuration is environment variables, validated **at boot** with Zod
(`src/config/env.validation.ts`). Misconfiguration fails fast with a list of
problems rather than surfacing as a runtime error later.

- Template: [`.env.example`](../../.env.example)
- Schema + key decoding: `src/config/env.validation.ts`
- Safe inspection: `npm run config:print` (`src/config/config-print.ts`)

## Environment variables

### Runtime

| Var | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `development` \| `test` \| `production`. Drives pretty-vs-JSON logs. |
| `PORT` | `3000` | HTTP port. |
| `LOG_LEVEL` | `info` | `fatal`…`trace`. |

### Datastores

| Var | Default | Notes |
|---|---|---|
| `REDIS_URL` | `redis://localhost:6379` | BullMQ + dedupe + guardrail counters + PR cache. |
| `DATABASE_URL` | `postgresql://app:app@localhost:5432/ai_code_review_bot?schema=public` | Postgres (Prisma). **Required** (no default in prod — set it). |

### Queue & dedupe

| Var | Default | Notes |
|---|---|---|
| `BULL_CONCURRENCY` | `5` | Worker concurrency (jobs in flight per process). |
| `WEBHOOK_DEDUPE_TTL_SECONDS` | `86400` | Delivery-dedupe window (24h). |

### GitHub App (required)

| Var | Default | Notes |
|---|---|---|
| `GITHUB_WEBHOOK_SECRET` | — | ≥ 16 chars. Verifies `X-Hub-Signature-256`. |
| `GITHUB_APP_ID` | — | Numeric App id. |
| `GITHUB_APP_PRIVATE_KEY` | — | PEM in any of three forms (see below). |
| `GITHUB_API_RETRIES` | `3` | Octokit retry plugin attempts. |

### Anthropic (required for the worker)

| Var | Default | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Claude API key. |
| `ANTHROPIC_DEFAULT_MODEL` | `claude-sonnet-4-6` | Default model; per-call override allowed. |
| `ANTHROPIC_MAX_RETRIES` | `3` | SDK retries. |

### Cost guardrails

| Var | Default | Enforced by |
|---|---:|---|
| `MAX_REVIEWS_PER_INSTALLATION_PER_DAY` | `200` | `checkInstallation` |
| `MAX_USD_PER_INSTALLATION_PER_DAY` | `20` | `checkInstallation` |
| `MAX_USD_PER_REVIEW` | `0.5` | `checkPreflight` |
| `GLOBAL_HOURLY_USD_CAP` | `100` | `checkInstallation` (breaker) |

See [claude-and-cost](./claude-and-cost.md).

### Feature flags

| Var | Default | Effect |
|---|---|---|
| `MULTI_PERSONA_REVIEW_ENABLED` | `true` | Run security/perf/maintainability critics in parallel vs one generalist (~2× cost, better signal). |
| `CONTEXT_AWARE_REVIEW_ENABLED` | `true` | Feed imported files at head SHA as read-only context. |
| `CONTEXT_FILES_MAX` | `5` | Max context files (0–20). |
| `INCREMENTAL_REVIEW_ENABLED` | `true` | On `synchronize`, review only the delta since the prior reviewed SHA. |

### Admin

| Var | Default | Notes |
|---|---|---|
| `ADMIN_TOKEN` | _unset_ | Bearer token for `/admin/*`. ≥ 16 chars. **Unset → admin disabled (503).** |

## Boot-time validation

`validateEnv(process.env)` runs inside `ConfigModule.forRoot({ validate })`. On
failure it throws with every issue listed (`path: message`), so the process won't
start half-configured.

> **Gotcha (for tests/tooling):** `ConfigModule.forRoot()` reads `process.env`
> when `app.module.ts` is first imported. Code that needs to set env before the
> module loads must do so before importing `AppModule` (the integration tests
> `require('app.module')` lazily for this reason).

## GitHub private key normalization

`decodeGithubPrivateKey(raw)` accepts the key in three shapes and normalizes to a
valid PEM, then asserts it contains `-----BEGIN` and `PRIVATE KEY-----`:

| Input form | Handling |
|---|---|
| Raw multi-line PEM | used as-is |
| PEM with escaped `\n` | `\n` → real newlines |
| Base64-encoded PEM | base64-decoded |

This makes it painless to store the key in a single-line secret manager value.

## Inspecting config safely (`config:print`)

`npm run config:print` prints the resolved config with **secrets masked**, for
pasting into bug reports.

- Secret-ish keys (matching `/KEY|SECRET|TOKEN|PASSWORD|PRIVATE|CREDENTIAL/i`) are
  masked: `<unset>`, `<empty>`, `<masked, N chars>`, or
  `<masked, N chars, starts "XX…">`.
- Everything else prints verbatim, key-aligned.
