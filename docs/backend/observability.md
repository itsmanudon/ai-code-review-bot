# Observability

Structured logging, Prometheus metrics, and the health endpoint. Module:
`ObservabilityModule` (`src/observability/`), plus `HealthModule`.

## Logging

`nestjs-pino`, configured in `logging.config.ts`. Full details (redaction list,
request-id derivation, pretty-in-dev) are in
[middleware/README.md](../middleware/README.md#2-structured-request-logging-nestjs-pino).

In short:
- JSON in production, `pino-pretty` otherwise; level from `LOG_LEVEL`.
- Request id = `x-github-delivery` → `x-request-id` → `randomUUID()`, so a webhook
  correlates with the worker log lines it spawns.
- Secrets and auth headers are redacted to `[Redacted]`.

## Metrics

Registered via `@willsoto/nestjs-prometheus` and exposed at **`GET /metrics`**
in Prometheus exposition format. Recorded through `MetricsService`.

| Metric | Type | Labels | Recorded when |
|---|---|---|---|
| `reviews_total` | Counter | `outcome` | a review reaches a terminal outcome (`recordReview`) |
| `review_duration_seconds` | Histogram | — | per review; buckets `[1, 5, 10, 30, 60, 120, 300, 600]` |
| `claude_tokens_total` | Counter | `kind` (`input`/`output`/`cache_creation`/`cache_read`) | per Claude call (`recordClaudeUsage`) |
| `claude_cost_usd_total` | Counter | `installation` | per Claude call / review (`recordClaudeCost`) |

```mermaid
flowchart LR
    W[Worker] -->|recordReview outcome,ms| RT[reviews_total + review_duration_seconds]
    CL[ClaudeService] -->|recordClaudeUsage| TT[claude_tokens_total]
    W -->|recordClaudeCost| CC[claude_cost_usd_total]
    PROM[Prometheus] -->|scrape /metrics| EXP[(exposition)]
```

These give you, at a glance: review throughput and outcome mix, review latency
distribution, token consumption by kind (so cache effectiveness is visible), and
spend per installation.

## Health

`GET /health` → `200`:

```json
{ "status": "ok", "uptime": 1234.5, "timestamp": "2026-05-31T12:00:00.000Z" }
```

Used by the Docker/compose healthcheck and any external liveness probe. It does
not check Redis/Postgres connectivity — it's a process-liveness signal, not a
deep readiness check.

## Suggested dashboards / alerts

| Signal | Source | Why |
|---|---|---|
| Review failure rate | `reviews_total{outcome=...}` + `pr.review.failed` logs | catch systemic breakage |
| p95 review latency | `review_duration_seconds` | detect slow Claude / GitHub |
| Spend per installation/day | `claude_cost_usd_total` or `/admin/spend/:id` | cost runaway |
| Cache hit ratio | `claude_tokens_total{kind="cache_read"}` vs `input` | prompt-cache effectiveness |
| GitHub quota low | "low on GitHub rate limit" warn logs | throttling risk (#12) |
