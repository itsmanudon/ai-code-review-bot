# Runbook: Cost & guardrails

How spend is capped, how to see it, and what to do when a cap trips. Background:
[backend/claude-and-cost](../backend/claude-and-cost.md).

## The three caps

```mermaid
flowchart TD
    J[review job] --> I{daily review count<br/>≥ MAX_REVIEWS_PER_INSTALLATION_PER_DAY?}
    I -- yes --> SKIP[skip + PR notice]
    J --> U{daily spend<br/>≥ MAX_USD_PER_INSTALLATION_PER_DAY?}
    U -- yes --> SKIP
    J --> G{global hourly spend<br/>≥ GLOBAL_HOURLY_USD_CAP?}
    G -- yes --> SKIP
    J --> P{estimated cost<br/>> MAX_USD_PER_REVIEW?}
    P -- yes --> SKIP
    I & U & G & P -- all ok --> RUN[run review → record spend]
```

| Cap | Env | Default | Scope |
|---|---|---:|---|
| Daily reviews / install | `MAX_REVIEWS_PER_INSTALLATION_PER_DAY` | 200 | per installation, per day |
| Daily USD / install | `MAX_USD_PER_INSTALLATION_PER_DAY` | 20 | per installation, per day |
| Per-review ceiling | `MAX_USD_PER_REVIEW` | 0.5 | per review (pre-flight estimate) |
| Global hourly breaker | `GLOBAL_HOURLY_USD_CAP` | 100 | all installations, per hour |

A tripped cap is a **soft fail**: the review is `skipped`, and the bot posts a PR
comment explaining why. No exception, no retry storm.

## Checking spend

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
     https://<host>/admin/spend/<installationId>
# → { installationId, todayUsd, daily: [{ day, totalUsd, reviewCount }, …] }
```

- `todayUsd` is the live Redis daily counter.
- `daily` is the 30-day history from Postgres.
- Also watch `claude_cost_usd_total{installation=…}` in Prometheus.

## Scenario: an installation hit its daily cap

**Symptom:** PRs in one org get a "Review skipped — daily … cap reached" comment.

1. Confirm via `/admin/spend/<id>` (today's count/USD vs caps).
2. Decide: legitimate volume or runaway?
   - **Legitimate:** raise that install's caps. Per-install overrides live on the
     `installations` row (`dailyReviewCap`, `dailyUsdCap`); or raise the global
     env defaults and redeploy.
   - **Runaway:** investigate the source (a script opening many PRs? a sync loop?).
     The cap is doing its job — leave it.
3. Counters auto-reset at the day boundary (keys are date-stamped, 48h TTL). To
   reset immediately, delete the Redis keys:
   ```
   guard:inst:<id>:reviews:<YYYY-MM-DD>
   guard:inst:<id>:micro_usd:<YYYY-MM-DD>
   ```

## Scenario: the global hourly breaker tripped

**Symptom:** reviews across *all* installations get "Global hourly spend cap
reached".

1. This is the fleet-wide circuit breaker — total spend in the current hour ≥
   `GLOBAL_HOURLY_USD_CAP`. Something is driving unusual volume/cost.
2. Find the culprit: compare `claude_cost_usd_total` by installation, or
   `/admin/spend` for suspect installs.
3. Options:
   - Wait — the breaker self-clears at the next hour boundary (key
     `guard:global:micro_usd:<YYYY-MM-DD-HH>`, 2h TTL).
   - Raise `GLOBAL_HOURLY_USD_CAP` and redeploy if the volume is legitimate.
   - Clear the key to lift it now (only if you understand the cause).

## Tuning levers for cost

| Lever | Effect |
|---|---|
| `MULTI_PERSONA_REVIEW_ENABLED=false` | ~½ the Claude calls (one generalist instead of 3 critics) — cheaper, less signal. |
| `ANTHROPIC_DEFAULT_MODEL=claude-haiku-4-5` | Much cheaper per token (see pricing table) — lower quality. |
| `CONTEXT_AWARE_REVIEW_ENABLED=false` | Drops context-file tokens. |
| `INCREMENTAL_REVIEW_ENABLED=true` (default) | Re-reviews only the delta on pushes — big savings on active PRs. |
| Lower `MAX_USD_PER_REVIEW` | Rejects expensive (huge) PRs pre-flight. |

Prompt caching already cuts cost substantially (the system prompt is cached) —
verify it's working via `claude_tokens_total{kind="cache_read"}` being non-trivial.
