# Ingestion — webhooks, dedupe, slash commands, queue

The intake path: turn a GitHub webhook into exactly one queued review job (or a
slash-command action), as cheaply and safely as possible. This is the **hot
path** — it must return in milliseconds, so it does no GitHub or Claude calls
beyond what's needed to validate and enqueue.

Modules: `WebhookModule` (`src/modules/webhook/`), `QueueModule`
(`src/modules/queue/`).

## Flow

```mermaid
flowchart TD
    A[POST /webhooks/github] --> B{HMAC signature valid?}
    B -- no --> R401[401]
    B -- yes --> C{X-GitHub-Delivery present?}
    C -- no --> R400[400]
    C -- yes --> D{dedupe.claim<br/>delivery id?}
    D -- replay --> N204a[204 no-op]
    D -- fresh --> E{event type}
    E -- pull_request --> F[handlePullRequest]
    E -- issue_comment --> G[handleIssueComment → slash command]
    E -- review_comment / review_thread --> H[feedback capture]
    E -- other --> N204b[204 drop]
    F --> I{relevant action<br/>& not draft<br/>& fields valid?}
    I -- no --> N204c[204 ignore]
    I -- yes --> J[emit pr.review.requested]
    J --> P[ReviewProducer @OnEvent]
    P --> Q[(BullMQ add)]
```

## Webhook controller

`POST /webhooks/github` (`@HttpCode(204)`). Order of operations:

1. **Verify signature** against `req.rawBody` — see
   [middleware](../middleware/README.md). Bad → `401`.
2. Require `X-GitHub-Delivery`. Missing → `400`.
3. **Dedupe** the delivery id (below). Replay → return `204` (no-op).
4. Dispatch by `X-GitHub-Event`:

| Event | Handler | Action |
|---|---|---|
| `pull_request` | `handlePullRequest` | Emit `pr.review.requested` for relevant, non-draft PRs. |
| `issue_comment` | `handleIssueComment` | Route to the slash-command service. |
| `pull_request_review_comment` | feedback | Author reply → acknowledged feedback (#21). |
| `pull_request_review_thread` | feedback | Thread resolved → acknowledged feedback (#21). |
| anything else | — | Silently dropped (delivery stays claimed). |

### Relevant PR actions

`handlePullRequest` only emits for actions in
`{ opened, synchronize, reopened, ready_for_review }`, skips **drafts**, and
validates required payload fields (`installation.id`, `repository.owner.login`,
`repository.name`, `pull_request.number`, head & base SHAs) — malformed → `400`.
The emitted `pr.review.requested` payload carries the coordinates plus `action`,
`deliveryId`, and `enqueuedAt`.

## Delivery dedupe

GitHub retries deliveries; the dedupe layer ensures a retry doesn't re-enter the
pipeline. `WebhookDedupeService.claim(deliveryId, ttl)`:

```
SET webhook:dedupe:<deliveryId> "1" EX <ttl> NX
```

- Returns `true` only on first claim (`SET … NX` returns `OK`); `false` on replay.
- TTL is `WEBHOOK_DEDUPE_TTL_SECONDS` (default **86400** = 24h), passed by the
  controller.
- Applies to **every** event type, so retries of comments/threads are deduped too.

## Slash commands

GitHub fires `issue_comment` for PR comments. `SlashCommandService.handle`:

```mermaid
flowchart TD
    A[issue_comment created on a PR] --> B{sender is a Bot?}
    B -- yes --> X[ignore]
    B -- no --> C[parse first line]
    C --> D{matches /review or /help?}
    D -- no --> X
    D -- yes --> E{writer?<br/>admin/maintain/write}
    E -- no --> X
    E -- yes --> F[react 👀 eyes]
    F --> G{command}
    G -- /help --> H[post help comment]
    G -- /review --> I[emit pr.review.requested<br/>jobIdSuffix=cmd-commentId]
```

| Command | Grammar | Effect |
|---|---|---|
| `/review` | first line `^/review\b …` (case-insensitive) | Force a fresh full review of current HEAD. Emits `pr.review.requested` with `jobIdSuffix: cmd-<commentId>` so it **bypasses the same-SHA BullMQ dedupe**. |
| `/help` | first line `^/help\b …` | Post a help comment. |

Authorization: only **non-bot** senders with repo permission `admin`,
`maintain`, or `write` (checked via `repos.getCollaboratorPermissionLevel`). A 👀
reaction acknowledges receipt (best-effort).

Parser (`command-parser.ts`): only the first line is considered; pattern
`^/(review|help)\b\s*(.*)$` → `{ name, args }` or `null`.

## Queue producer

`ReviewProducer` listens for the event and enqueues:

```ts
@OnEvent(REVIEW_EVENTS.Requested)
async onRequested(payload) {
  await queue.add(REVIEW_JOB_NAME, payload, { jobId, attempts: 5, backoff: … });
}
```

| Setting | Value | Why |
|---|---|---|
| queue name | `pr-review` | single review queue |
| job name | `review` | |
| `jobId` | `owner/repo:prNumber:headSha[:jobIdSuffix]` | **Queue-level dedupe** — same SHA enqueued twice is one job (unless a slash-command suffix forces a re-run). |
| `attempts` | `5` | transient failures (Anthropic 5xx, GitHub blips) retry |
| `backoff` | exponential, 5s base | 5s, 10s, 20s, … |
| `removeOnComplete` | keep last 1000 | bounded history for Bull Board |
| `removeOnFail` | keep last 5000 | longer tail for debugging |

The job is then consumed by the worker — see
[worker-and-pipeline](./worker-and-pipeline.md).

## Why 204 for everything

The webhook always responds `204 No Content` on success (including dedupe no-ops
and ignored events). GitHub only needs to know the delivery was accepted; all
real work is asynchronous. Errors that should make GitHub retry surface as `4xx`
(bad signature → 401, malformed → 400).
