# Events & job payloads

The in-process domain events and the BullMQ job that carry a review from webhook to
worker. Defined in [`src/events/types.ts`](../../src/events/types.ts) and used by
`src/modules/queue/`.

## The two transport layers

```mermaid
flowchart LR
    WH[WebhookController] -->|emit pr.review.requested| EB[(EventBus<br/>EventEmitter2)]
    EB -->|@OnEvent| RP[ReviewProducer]
    RP -->|add job 'review'| Q[(BullMQ / Redis)]
    Q -->|@Processor| RW[ReviewWorker]
    RW -.->|emit started / completed / failed| EB
```

- **EventBus** (`pr.review.*`) is an *in-process* extension seam — fire-and-forget,
  wildcard-enabled, delimiter `.`. The webhook→producer hop rides it; the worker
  also emits lifecycle events that mostly have **no consumer yet** (they're there
  for future subscribers like a Slack notifier). See [architecture](../architecture.md).
- **BullMQ** is the *durable* hop — the producer turns one event into one job with
  retries, the worker consumes it.

## Domain events (`REVIEW_EVENTS`)

| Constant | Event name | Payload | Emitted by |
|---|---|---|---|
| `Requested` | `pr.review.requested` | `PrReviewRequestedPayload` | `WebhookController` (and slash-command service) |
| `Started` | `pr.review.started` | `PrReviewStartedPayload` | `ReviewWorker` at job start |
| `ChunkCompleted` | `pr.review.chunk.completed` | `PrReviewChunkCompletedPayload` | `ReviewWorker` per chunk |
| `Completed` | `pr.review.completed` | `PrReviewCompletedPayload` | `ReviewWorker` on success |
| `Failed` | `pr.review.failed` | `PrReviewFailedPayload` | `ReviewWorker` on any throw |

All payloads extend `PrCoordinates`:

```ts
interface PrCoordinates {
  installationId: number;
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
  baseSha: string;
}
```

`ReviewEvent` is the discriminated union over all five; `ReviewEventPayload<N>`
extracts the payload type for a given event name — use it when writing a typed
`@OnEvent` handler.

### Payload fields beyond the coordinates

| Payload | Adds |
|---|---|
| `PrReviewRequestedPayload` | `deliveryId`, `action`, `enqueuedAt`, `jobIdSuffix?` |
| `PrReviewStartedPayload` | `deliveryId`, `jobId`, `startedAt` |
| `PrReviewChunkCompletedPayload` | `deliveryId`, `jobId`, `chunkIndex`, `totalChunks` |
| `PrReviewCompletedPayload` | `deliveryId`, `jobId`, `finishedAt`, `costUsd`, `findingsCount`, `recommendation` |
| `PrReviewFailedPayload` | `deliveryId`, `jobId`, `failedAt`, `reason`, `attempts` |

`action` is `PrAction = 'opened' | 'synchronize' | 'reopened' | 'ready_for_review'`.

## The BullMQ job

| Property | Value |
|---|---|
| Queue name | `pr-review` (`REVIEW_QUEUE_NAME`) |
| Job name | `review` (`REVIEW_JOB_NAME`) |
| Job data | `PrReviewRequestedPayload` (same shape as the request event) |
| Concurrency | `BULL_CONCURRENCY` (default 5) |

### `PrReviewRequestedPayload`

```ts
interface PrReviewRequestedPayload extends PrCoordinates {
  deliveryId: string;     // GitHub X-GitHub-Delivery — also the Redis dedupe key
  action: PrAction;
  enqueuedAt: string;     // ISO timestamp
  jobIdSuffix?: string;   // see below
}
```

### jobId & the three idempotency layers

The producer derives the BullMQ **jobId** from the coordinates —
`owner/repo:prNumber:headSha` — so a redelivered webhook for the same head SHA
collapses onto the same job instead of queuing a duplicate. This is one of three
independent idempotency layers; don't assume one covers another:

1. **BullMQ jobId** (`owner/repo:pr:headSha`) — dedupes at enqueue time.
2. **Redis delivery-id claim** (`webhook:dedupe:<deliveryId>`) — dedupes redelivered
   webhook *deliveries* at the HTTP edge.
3. **DB `findExistingCompleted`** — short-circuits in the worker if a review for
   these exact coordinates already completed.

`jobIdSuffix` is the deliberate escape hatch: a `/review` slash command sets it so a
manual re-review **bypasses** the same-head-SHA dedupe (you asked for a fresh run
even though nothing changed). Webhook-triggered reviews leave it unset.

## Adding a consumer

To react to review lifecycle (e.g. notify Slack on completion), add a new module
with an `@OnEvent('pr.review.completed')` handler typed against
`ReviewEventPayload<typeof REVIEW_EVENTS.Completed>`. **Don't** edit the emitters —
events are the extension point. See the "Adding things" section of the root
[CLAUDE.md](../../CLAUDE.md).
