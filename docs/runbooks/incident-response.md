# Runbook: Incident response

Triage guide for "the bot is misbehaving." Each scenario lists the symptom, how
to confirm, and how to remediate.

## Triage flow

```mermaid
flowchart TD
    S[Reports: reviews not appearing / wrong] --> A{/health 200?}
    A -- no --> P[process down → check logs, restart, check crashloop]
    A -- yes --> B{webhooks arriving?<br/>GitHub App → Recent Deliveries}
    B -- no --> WH[webhook/App config: URL, secret, events]
    B -- yes --> C{jobs in queue?<br/>Bull Board}
    C -- no --> EM[emit/producer issue: signature 401? dedupe? draft/ignored?]
    C -- yes, stuck --> Q[queue ops runbook]
    C -- yes, failing --> F{failureReason pattern}
    F -- Anthropic 5xx/429 --> AN[Anthropic incident]
    F -- GitHub error --> GH[GitHub auth/limit]
    F -- DB error --> DB[Postgres]
    F -- skipped, not failed --> COST[guardrail cap → cost runbook]
```

## Reviews aren't appearing

1. **`/health`** — process up? If not, check logs for a boot/crash loop (often a
   config error; `npm run config:print`).
2. **GitHub App → Advanced → Recent Deliveries** — are webhooks being sent and
   what response did we return?
   - `401` ⇒ signature mismatch ⇒ `GITHUB_WEBHOOK_SECRET` mismatch between App and
     env.
   - `400` ⇒ malformed/missing delivery header.
   - `204` ⇒ accepted (problem is downstream).
3. **Was it ignored on purpose?** Draft PRs and actions outside
   `{opened, synchronize, reopened, ready_for_review}` are intentionally skipped.
4. **Bull Board** — did a job get enqueued? No job + `204` ⇒ the event was for an
   ignored action or a replay (deduped). Job present but not processing ⇒
   [queue-operations](./queue-operations.md).

## Anthropic outage / rate limiting

**Symptom:** many `failed` reviews with `failureReason` mentioning Anthropic
status 429/5xx/overloaded.

- The SDK retries (`ANTHROPIC_MAX_RETRIES`) and BullMQ retries the job (5×,
  backoff) — transient blips self-heal.
- Sustained: confirm Anthropic status. Consider temporarily switching
  `ANTHROPIC_DEFAULT_MODEL` to a less-contended model. Jobs that exhaust retries
  land in the failed set; re-run with `/review` once Anthropic recovers.

## GitHub errors / rate limiting

**Symptom:** failures on `pulls.*`, or "low on GitHub rate limit" warn logs.

- The Octokit retry plugin handles `Retry-After`/429 reactively; the
  [rate-limit tracker](../backend/github-integration.md#rate-limit-awareness-ratelimittracker)
  warns under 10% remaining.
- Auth failures (`401`/`403` minting tokens) ⇒ check `GITHUB_APP_ID` /
  `GITHUB_APP_PRIVATE_KEY` and that the App is still installed with the right
  permissions.
- Per-installation quota is the usual limit; spread load or reduce review volume.

## Redis down

**Symptom:** queue stalls; dedupe/guardrail/cache operations error.

- **Impact:** no new reviews process; ephemeral state (queue jobs, dedupe keys,
  guardrail counters, PR cache) is affected. PR-cache errors **fail open** (live
  fetch), but the queue itself needs Redis.
- **Remediate:** restore Redis. On reconnect, BullMQ resumes; counters/caches
  rebuild naturally (date-stamped keys). No durable data is lost (that's Postgres).
- After recovery, re-trigger any reviews that were dropped via `/review`.

## Postgres down

**Symptom:** reviews `failed` with DB connection errors; `/admin/spend` errors.

- **Impact:** the worker writes a `pending` row *before* Claude, so DB outage
  fails the job early (cheap) and BullMQ retries. Review history/idempotency
  unavailable until restored.
- **Remediate:** restore Postgres / connectivity (`DATABASE_URL`), ensure
  migrations are applied. Retries then succeed.

## Runaway cost / breaker tripped

See [cost-and-guardrails](./cost-and-guardrails.md). Short version: confirm via
`/admin/spend` and `claude_cost_usd_total`, find the source, decide raise-cap vs
let-the-cap-hold; counters/breaker auto-reset on the time-window boundary.

## Duplicate or stale reviews on a PR

- Duplicates shouldn't happen: jobId dedupe + `findExistingCompleted` +
  prior-review dismissal all guard against it.
- If you see stale reviews accumulating, confirm the `<!-- ai-code-review-bot:v1 -->`
  marker is intact in posted bodies (dismissal keys off it) and that only one App
  is installed.

## Useful queries / commands

```bash
# Recent failures with reasons
psql "$DATABASE_URL" -c \
  "SELECT owner, repo, \"prNumber\", status, \"failureReason\", \"updatedAt\"
   FROM reviews WHERE status IN ('failed','skipped')
   ORDER BY \"updatedAt\" DESC LIMIT 20;"

# Spend for an installation
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://<host>/admin/spend/<id>

# Is the process healthy?
curl https://<host>/health
```
