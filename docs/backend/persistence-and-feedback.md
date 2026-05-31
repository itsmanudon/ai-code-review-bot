# Persistence & feedback

How reviews are stored, and how author engagement with findings is captured back
into the database. The schema itself (tables, ER diagram, repository method
reference) lives in [database/](../database/README.md) — this page is the
service-side view.

Modules: `PersistenceModule` (`src/persistence/`), `FeedbackModule`
(`src/modules/feedback/`).

## Persistence in the pipeline

The worker writes to Postgres at well-defined points (see
[worker-and-pipeline](./worker-and-pipeline.md)):

```mermaid
sequenceDiagram
    participant W as Worker
    participant R as ReviewRepository
    W->>R: findExistingCompleted (idempotency)
    W->>R: createPending (pending row before Claude)
    W->>R: markRunning
    alt skipped (guardrail/preflight)
      W->>R: markSkipped(reason)
    else completed
      W->>R: markCompleted(outcome, cost, tokens, findings)
    else error
      W->>R: markFailed(reason)
    end
```

- A `pending` row exists **before** the expensive Claude calls, so a crash leaves
  a forensic trace rather than nothing.
- `markCompleted` is transactional: it updates the review and replaces its
  findings atomically. Findings carry `githubCommentId` when posted inline — the
  join key for feedback.
- `PersistenceModule` is `@Global`; repositories are injectable anywhere.

Full repository method reference: [database/README.md](../database/README.md#access-layer-repositories).

## Feedback capture (`FeedbackService`)

Closes the loop (#21): when the author engages with a posted finding, record it.
Driven by webhook events routed from the controller (see
[ingestion](./ingestion.md)).

```mermaid
flowchart TD
    A[pull_request_review_comment<br/>author reply] --> B[handleReply]
    C[pull_request_review_thread<br/>resolved] --> D[handleThreadResolved]
    B --> E[recordFeedbackByCommentId<br/>reaction = acknowledged]
    D --> E
    E --> F{comment id maps<br/>to a finding?}
    F -- yes --> G[upsert FindingFeedback]
    F -- no --> H[no-op]
```

| Handler | Trigger | Recorded |
|---|---|---|
| `handleReply` | author replies to a review comment | `acknowledged` against the parent comment's finding |
| `handleThreadResolved` | a review thread is resolved | `acknowledged` for each comment id in the thread |

Findings are located by `githubCommentId`; if a comment maps to no bot finding,
`recordFeedbackByCommentId` returns `null` and the handler is a silent no-op.

> The `FeedbackReaction` enum also defines `addressed`, `dismissed`, and
> `disputed` for richer signals; the current handlers record `acknowledged`.
> These power future analysis of which findings authors actually act on.

## Why feedback lives in its own table

`FindingFeedback` is separate from `Finding` so a dismissal can carry an actor
(`dismissedBy`) and a reason without denormalizing the finding row, and so the
absence of feedback is cleanly representable (zero-or-one relation).
