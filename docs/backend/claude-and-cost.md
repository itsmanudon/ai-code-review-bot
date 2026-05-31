# Claude client & cost control

Everything that costs money lives here: the Anthropic client (with prompt
caching and structured output), the pricing model, and the guardrails that cap
spend per installation and globally.

Modules: `ClaudeModule` (`src/modules/claude/`), `GuardrailsModule`
(`src/modules/guardrails/`).

## Claude client (`ClaudeService.complete`)

A thin, typed wrapper over `@anthropic-ai/sdk` that every Claude call goes
through.

```ts
complete({ systemPrompt, userMessage, model?, maxTokens?, outputSchema? })
```

| Concern | Behavior |
|---|---|
| Model | `model` override, else `ANTHROPIC_DEFAULT_MODEL` (default `claude-sonnet-4-6`). |
| Max tokens | `maxTokens` override, else `DEFAULT_MAX_TOKENS = 16_000`. |
| **Prompt caching** | The system prompt is sent as a `text` block with `cache_control: { type: 'ephemeral' }`. The persona system prompt is stable, so repeated calls hit the cache (cheap reads). |
| **Structured output** | When `outputSchema` is given, `output_config.format = { type: 'json_schema', schema }` forces JSON; the text is `JSON.parse`d into `parsed`. |
| Retries | `ANTHROPIC_MAX_RETRIES` (default 3), handled by the SDK. |
| Errors | `RateLimitError` / `APIError` are logged with status/type and rethrown (the worker's retry/backoff handles transients). Non-JSON output despite a schema → typed error. |
| Cost accounting | Every call computes `costUsd` from usage and records token metrics. |

`CompleteResult = { model, text, parsed, usage, costUsd, stopReason }` where
`usage = { inputTokens, cacheCreationInputTokens, cacheReadInputTokens, outputTokens }`.

### Why caching matters

The system prompt (persona instructions + rubric) is large and identical across
chunks and across PRs. With ephemeral caching, the first call pays
`cacheCreation` and subsequent calls pay the much cheaper `cacheRead` rate — see
the pricing table below.

## Pricing (`pricing.ts`)

`MODEL_PRICING` — USD per **million** tokens:

| Model | Input | Cache write | Cache read | Output |
|---|---:|---:|---:|---:|
| `claude-opus-4-7` | 5 | 6.25 | 0.5 | 25 |
| `claude-opus-4-6` | 5 | 6.25 | 0.5 | 25 |
| `claude-sonnet-4-6` | 3 | 3.75 | 0.3 | 15 |
| `claude-haiku-4-5` | 1 | 1.25 | 0.1 | 5 |

Unknown models fall back to Sonnet-4.6 pricing.

`computeCostUsd(model, usage)`:

```
cost = input·inputPM/1e6
     + cacheCreation·cacheWritePM/1e6
     + cacheRead·cacheReadPM/1e6
     + output·outputPM/1e6
```

## Guardrails (`GuardrailsService`)

Three layers of cost control, all backed by Redis counters. Money is stored as
**micro-USD** integers (`round(usd * 1e6)`) to avoid float drift.

```mermaid
flowchart TD
    subgraph "before fetch (per job)"
      A[checkInstallation] --> A1{daily reviews ≥ cap?}
      A1 -- yes --> SKIP[skip + notice]
      A --> A2{daily USD ≥ cap?}
      A2 -- yes --> SKIP
      A --> A3{global hourly USD ≥ cap?}
      A3 -- yes --> SKIP
    end
    subgraph "after chunking (per job)"
      B[checkPreflight estimatedUsd] --> B1{> per-review ceiling?}
      B1 -- yes --> SKIP
    end
    subgraph "after review"
      C[record costUsd] --> C1[bump daily count + daily USD + hourly USD]
    end
```

### Caps (env)

| Env | Default | Enforced by |
|---|---:|---|
| `MAX_REVIEWS_PER_INSTALLATION_PER_DAY` | 200 | `checkInstallation` |
| `MAX_USD_PER_INSTALLATION_PER_DAY` | 20 | `checkInstallation` |
| `GLOBAL_HOURLY_USD_CAP` | 100 | `checkInstallation` (circuit breaker) |
| `MAX_USD_PER_REVIEW` | 0.5 | `checkPreflight` |

### Redis counters

| Key | Tracks | TTL |
|---|---|---|
| `guard:inst:<id>:reviews:<YYYY-MM-DD>` | daily review count | 48h |
| `guard:inst:<id>:micro_usd:<YYYY-MM-DD>` | daily spend (micro-USD) | 48h |
| `guard:global:micro_usd:<YYYY-MM-DD-HH>` | global hourly spend (micro-USD) | 2h |

`record()` bumps all three with `INCRBY` then `EXPIRE … NX` (sets TTL only when
the key is new). TTLs are generously longer than the window so a counter never
expires mid-window.

### Methods

| Method | Purpose |
|---|---|
| `checkInstallation(id)` → `GuardrailDecision` | Daily count, daily USD, then global hourly — first breach wins. Returns `{ ok:false, reason }` with an author-friendly message, else `{ ok:true }`. |
| `checkPreflight(estimatedUsd)` → `GuardrailDecision` | Synchronous; rejects if over the per-review ceiling. |
| `record(id, costUsd)` | Bump the three counters after a successful review. |
| `getInstallationSpendToday(id)` → USD | Read the daily USD counter (used by the [admin spend API](./admin.md)). |

A blocked check is a **soft fail**: the worker calls `markSkipped` and posts a
plain PR comment explaining why (budget exhausted / PR too large), never an
exception. See [cost-and-guardrails runbook](../runbooks/cost-and-guardrails.md).
