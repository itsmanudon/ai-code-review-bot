# queue/ — producer + worker (the cold path)

The durable hop from webhook to review. Two files do the work:

- `review.producer.ts` — `@OnEvent('pr.review.requested')` → adds one BullMQ job.
- `review.worker.ts` — `@Processor(pr-review)` → **the orchestration spine.**

Constants live in `queue.constants.ts` (`REVIEW_QUEUE_NAME = 'pr-review'`,
`REVIEW_JOB_NAME = 'review'`). The job payload contract is in
[docs/schema/events-and-jobs.md](../../../docs/schema/events-and-jobs.md).

## `review.worker.ts` is the file to read first

`process()` is a deliberately **linear** sequence inside one try/catch:

```
idempotency short-circuit (findExistingCompleted)
  → createPending / markRunning
  → guardrails.checkInstallation()      # cheap budget gate, BEFORE the PR fetch
  → github.fetchPr()
  → incremental.plan()                  # narrow to delta on synchronize (flagged)
  → engine.estimateCost() + guardrails.checkPreflight()   # per-review ceiling, AFTER planning
  → engine.review()
  → guardrails.record()                 # increment counters AFTER a successful review
  → github.postReview()
  → markCompleted
```

Any throw → `markFailed` + emit `pr.review.failed` + **rethrow** (so BullMQ retries).

## Rules for changing the worker

- **Keep new steps inside the try/catch.** A step that can throw must mark the review
  failed, not leave it stuck `running`.
- **Preserve the two-gate guardrail ordering.** The cheap `checkInstallation` runs
  *before* the expensive PR fetch; the per-review `checkPreflight` runs *after*
  planning (so it sees the real chunk estimate). Don't reorder them.
- **`record()` is post-success.** Counters increment only after a review actually
  completes — a failed/skipped review must not consume budget. Guardrails fail
  *closed* (block when over budget); don't make budget checks fail open.
- **Idempotency is layered — don't collapse it.** The jobId dedupe, the Redis
  delivery claim, and `findExistingCompleted` cover different failure modes (see the
  job-payload doc). Removing one because "another covers it" reintroduces
  double-reviews.
- **Direct service calls, not events.** Inside the worker, everything is a direct
  injected-service call. That's intentional — the `pr.review.*` events it emits are an
  observability/extension seam, not internal control flow. Don't convert the worker to
  event-driven orchestration.
- **Respect `BULL_CONCURRENCY`.** The processor runs up to N jobs at once; new
  per-job state must be job-local, not module-level mutable.

## Producer

`review.producer.ts` is thin: derive the jobId (`owner/repo:pr:headSha`) from the
payload and enqueue. The same-SHA jobId is what makes redelivered webhooks collapse;
a `/review` command sets `jobIdSuffix` to bypass it. Keep the producer free of
GitHub/Claude calls — enqueue and return.

## Testing

Worker flow is covered by `test/integration/review-flow.integration-spec.ts` (real
Postgres/Redis, faked Claude + Octokit). Unit-test pure helpers co-located; don't
reach for the network in `npm test`.
