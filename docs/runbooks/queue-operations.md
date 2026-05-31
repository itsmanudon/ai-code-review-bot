# Runbook: Queue operations

Inspecting and operating the `pr-review` BullMQ queue. Background:
[backend/ingestion](../backend/ingestion.md) and
[worker-and-pipeline](../backend/worker-and-pipeline.md).

## Queue facts

| Property | Value |
|---|---|
| Queue name | `pr-review` |
| Job name | `review` |
| Job id | `owner/repo:prNumber:headSha[:jobIdSuffix]` |
| Attempts | 5, exponential backoff (5s base) |
| Retention | completed: last 1000; failed: last 5000 |
| Concurrency | `BULL_CONCURRENCY` per replica (default 5) |

The job id is the **dedupe unit**: the same head SHA enqueued twice is one job. A
`/review` slash command appends `:cmd-<commentId>` to force a fresh run.

## Bull Board (`/admin/queues`)

The dashboard shows waiting / active / completed / failed jobs, their payloads,
and lets you retry/remove.

```bash
# Bearer-gated; browsers can't set the header easily — use a proxy or curl.
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://<host>/admin/queues/api/queues
```

> If you get `503`, `ADMIN_TOKEN` isn't set (admin disabled). `401` → wrong token.
> Browser access needs an auth-injecting proxy — see [frontend](../frontend/README.md).

## Common tasks

### A job is stuck "waiting" and nothing runs

```mermaid
flowchart TD
    A[jobs waiting, none active] --> B{worker process up?}
    B -- no --> B1[restart app replicas]
    B -- yes --> C{Redis reachable?}
    C -- no --> C1[fix Redis connectivity]
    C -- yes --> D{BULL_CONCURRENCY > 0?<br/>all slots blocked?}
    D --> D1[check logs for a hung job / external call]
```

- Confirm at least one replica is running and connected to the same Redis.
- Check app logs for the worker consuming jobs (`enqueued …` from the producer,
  then `pr.review.started`). Silence on the worker side ⇒ connectivity or a hang.

### Re-run a review

Don't hand-edit the queue. Prefer:
- Comment `/review` on the PR (forces a fresh run, bypassing SHA dedupe), or
- Push a new commit (new head SHA → new job).

The server-side idempotency guard (`findExistingCompleted`) will otherwise
short-circuit a duplicate of an already-completed SHA.

### Drain / pause

- Scale replicas to 0 to stop consumption (jobs persist in Redis).
- Bull Board can remove or retry individual jobs.

## Failed jobs

A job fails after 5 attempts. On each failure the worker records `markFailed`
with the reason and emits `pr.review.failed`.

```mermaid
flowchart LR
    J[job] -->|attempt| T{success?}
    T -- yes --> C[completed]
    T -- no --> R{attempts < 5?}
    R -- yes --> W[wait backoff → retry]
    R -- no --> F[failed set + DB status=failed]
```

To triage failures:
1. Open the failed job in Bull Board → read `failedReason`, or query Postgres:
   `SELECT owner, repo, "prNumber", "failureReason" FROM reviews WHERE status='failed' ORDER BY "updatedAt" DESC;`
2. Classify: Anthropic outage (5xx/overloaded), GitHub error, malformed PR, bug.
3. Fix the cause, then re-run via `/review` (don't blind-retry into the same wall).

> There is no separate dead-letter queue today; failed jobs live in BullMQ's
> failed set (retained 5000) and as `status='failed'` rows in Postgres.

## Horizontal scaling

Run more replicas of the same image against shared Redis — BullMQ load-balances
jobs and guarantees single processing. See [deployment](./deployment.md#scaling).
