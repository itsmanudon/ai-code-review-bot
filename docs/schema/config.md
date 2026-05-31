# Configuration schema

The environment contract: the Zod schema in
[`src/config/env.validation.ts`](../../src/config/env.validation.ts) that every
process boots through. This page is the **type/validation** reference — for what
each variable *means operationally* and how to set it, see
[backend/configuration](../backend/configuration.md); for the copy-paste template,
see [`.env.example`](../../.env.example).

## How validation works

```mermaid
flowchart LR
    ENV[process.env] -->|validateEnv| Z[Zod schema.safeParse]
    Z -->|success| APP[AppEnv — typed, coerced, defaulted]
    Z -->|failure| BOOM[throw — app refuses to start]
```

- **Fail-fast.** `validateEnv` runs at boot via `ConfigModule`. Invalid or missing
  required env throws with a per-field list (`  - FIELD: message`); the app never
  starts in a half-configured state.
- **Coercion.** Numeric vars use `z.coerce.number()` — env strings become numbers.
  Booleans are modeled as the string enum `'true' | 'false'` (env vars are strings);
  `CONTEXT_AWARE_REVIEW_ENABLED` additionally `.transform()`s to a real boolean.
- **Defaults.** Most vars have a default, so a minimal `.env` only needs the
  genuinely required secrets.
- **Typed output.** `AppEnv = z.infer<typeof schema>` is the type `ConfigService`
  hands back — add a var here and it's typed everywhere.
- **Snapshot caveat.** `ConfigService` reads `process.env` at import time; tests that
  boot `AppModule` must set env **before** import (see [test/CLAUDE.md](../../test/CLAUDE.md)).

## The schema

**Required** (no default — boot fails without them):

| Variable | Type / constraint |
|---|---|
| `DATABASE_URL` | string, non-empty (Postgres connection string) |
| `GITHUB_WEBHOOK_SECRET` | string, **≥ 16 chars** |
| `GITHUB_APP_ID` | coerced positive integer |
| `GITHUB_APP_PRIVATE_KEY` | string, non-empty (PEM / escaped-PEM / base64 — see below) |
| `ANTHROPIC_API_KEY` | string, non-empty |

**Optional** (defaulted):

| Variable | Type / constraint | Default |
|---|---|---|
| `NODE_ENV` | `development \| test \| production` | `development` |
| `PORT` | coerced positive int | `3000` |
| `LOG_LEVEL` | `fatal \| error \| warn \| info \| debug \| trace` | `info` |
| `REDIS_URL` | url | `redis://localhost:6379` |
| `BULL_CONCURRENCY` | coerced positive int | `5` |
| `WEBHOOK_DEDUPE_TTL_SECONDS` | coerced positive int | `86400` |
| `ANTHROPIC_DEFAULT_MODEL` | string, non-empty | `claude-sonnet-4-6` |
| `ANTHROPIC_MAX_RETRIES` | coerced int, 0–10 | `3` |
| `GITHUB_API_RETRIES` | coerced int, 0–10 | `3` |
| `MULTI_PERSONA_REVIEW_ENABLED` | `'true' \| 'false'` | `'true'` |
| `INCREMENTAL_REVIEW_ENABLED` | `'true' \| 'false'` | `'true'` |
| `CONTEXT_AWARE_REVIEW_ENABLED` | `'true' \| 'false'` → boolean | `true` |
| `CONTEXT_FILES_MAX` | coerced int, 0–20 | `5` |
| `MAX_REVIEWS_PER_INSTALLATION_PER_DAY` | coerced positive int | `200` |
| `MAX_USD_PER_INSTALLATION_PER_DAY` | coerced positive number | `20` |
| `MAX_USD_PER_REVIEW` | coerced positive number | `0.5` |
| `GLOBAL_HOURLY_USD_CAP` | coerced positive number | `100` |
| `ADMIN_TOKEN` | string, ≥ 16 chars, **optional** — unset disables `/admin/*` | — |

> The four guardrail money/rate vars feed the cost controls in
> [runbooks/cost-and-guardrails](../runbooks/cost-and-guardrails.md). The three
> `*_ENABLED` flags gate optional pipeline stages — see [review-output](./review-output.md)
> and [backend/worker-and-pipeline](../backend/worker-and-pipeline.md).

## Private-key decoding (`decodeGithubPrivateKey`)

`GITHUB_APP_PRIVATE_KEY` accepts a PEM in three shapes, because env vars mangle
multi-line values differently across platforms:

1. **Raw PEM** — used as-is.
2. **Escaped PEM** — literal `\n` sequences are restored to real newlines.
3. **Base64-encoded PEM** — decoded to UTF-8.

The result is validated to contain `-----BEGIN` and `PRIVATE KEY-----`, so a mangled
key **fails at boot**, not at the first GitHub API call.

## Adding a variable

Two edits, always together, or the app fails fast / types drift:

1. Add the field to the Zod schema in `env.validation.ts` (with a default unless
   it's a required secret).
2. Add it to `.env.example` with a comment.

Then document it on the relevant page ([backend/configuration](../backend/configuration.md)
for ops meaning; here if it defines a new contract). Verify with
`npm run config:print` (prints the validated config with secrets masked).
