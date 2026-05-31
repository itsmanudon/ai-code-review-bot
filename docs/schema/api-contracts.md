# API & external contracts

The shapes at the service's network edges: the GitHub data it consumes, the webhook
events it accepts, the slash-command grammar, and the HTTP request/response bodies
it serves. This doubles as the lightweight HTTP endpoint reference.

## Inbound: GitHub webhooks

All GitHub traffic arrives at a single endpoint.

```
POST /webhooks/github
Headers: X-Hub-Signature-256 (HMAC-SHA256 of the raw body, keyed by GITHUB_WEBHOOK_SECRET)
         X-GitHub-Event       (event type)
         X-GitHub-Delivery    (delivery id — used for dedupe)
Body:    GitHub event payload (raw bytes; signature is verified before parsing)
```

Verification uses the **raw** request body (`rawBody: true` in `main.ts`); a failed
signature is rejected before any work. Handled events:

| `X-GitHub-Event` | Action(s) | Effect |
|---|---|---|
| `pull_request` | `opened`, `synchronize`, `reopened`, `ready_for_review` | Emit `pr.review.requested`. Drafts and bot actors are ignored. |
| `issue_comment` | `created` (on a PR, from a repo writer) | Parse for a slash command. |
| `pull_request_review_comment` | `created` | `feedback.handleReply()` — capture author engagement. |
| `pull_request_review_thread` | `resolved` | `feedback.handleThreadResolved()`. |

Anything else returns `204` without work. See
[backend/ingestion](../backend/ingestion.md) for the full intake flow.

## Inbound: slash commands

Parsed from the **first line** of a PR comment by
[`command-parser.ts`](../../src/modules/webhook/command-parser.ts):

```
COMMAND_PATTERN = /^\/(review|help)\b\s*(.*)$/i
```

| Command | Effect |
|---|---|
| `/review` | Re-run a **full** review on the current HEAD. Sets `jobIdSuffix` to bypass same-SHA dedupe. Useful when a prior review is stale. |
| `/help` | Post the `HELP_MESSAGE`. |

```ts
interface SlashCommand {
  name: 'review' | 'help';
  args: string; // anything after the command on the same line, trimmed
}
```

Only the first line is treated as the command, so authors can add rationale on the
lines below it. Commands are honored **only from users with write access** to the
repo.

## Consumed: GitHub PR DTOs

What `GithubPrService.fetchPr()` normalizes the GitHub API into — the engine and
prompt only ever see these shapes, never raw Octokit responses. From
[`src/modules/github/types.ts`](../../src/modules/github/types.ts):

```ts
interface PullRequestContext {
  owner: string;
  repo: string;
  prNumber: number;
  metadata: PullRequestMetadata;
  files: ChangedFile[];
  totalFiles: number;   // GitHub's reported count; may exceed files.length
  truncated: boolean;   // true when GitHub returned fewer files than exist (>3000)
}

interface PullRequestMetadata {
  title: string; body: string; author: string; draft: boolean;
  baseSha: string; headSha: string; baseRef: string; headRef: string;
}

interface ChangedFile {
  path: string;
  previousPath?: string;            // set when status === 'renamed'
  status: ChangedFileStatus;        // added|removed|modified|renamed|copied|changed|unchanged
  additions: number; deletions: number;
  patch?: string;                   // unified diff; undefined for binary / very large files
}
```

`truncated`/`totalFiles` let the pipeline tell Claude that some files were omitted;
a missing `patch` signals a binary or oversized file the chunker filters out.

## Served: HTTP endpoints

The full HTTP surface (there is no SPA — see [frontend](../frontend/README.md)):

| Method & path | Auth | Response |
|---|---|---|
| `POST /webhooks/github` | HMAC signature | `204` (accepted) / `401` (bad signature) |
| `GET /health` | none | `{ status, uptime, timestamp }` |
| `GET /metrics` | none (scrape network) | Prometheus exposition text |
| `GET /admin/spend/:installationId` | Bearer `ADMIN_TOKEN` | `SpendResponse` (below) |
| `GET /admin/queues` | Bearer `ADMIN_TOKEN` | Bull Board HTML/JSON |

When `ADMIN_TOKEN` is unset, the `/admin/*` routes are disabled (`503`) — there is
no unauthenticated admin access.

### `GET /admin/spend/:installationId` → `SpendResponse`

```jsonc
{
  "installationId": 123456,          // number
  "todayUsd": 4.21,                  // rolling 24h Redis counter (today's spend)
  "daily": [                         // trailing 30 days, most recent first; day is YYYY-MM-DD
    { "day": "2026-06-01", "totalUsd": 4.21, "reviewCount": 9 },
    { "day": "2026-05-31", "totalUsd": 7.80, "reviewCount": 14 }
  ]
}
```

Backed by `ReviewRepository.spendByDay` (see [database](../database/README.md#reviewrepository)).
See [backend/admin](../backend/admin.md) for the controller and guard.

## Outbound: what the bot posts

The bot writes back to the PR via `GithubReviewService`:

- **A review** (`pulls.createReview`) with `body` = the artifact summary and `event`
  derived from `overall_recommendation` (`approve` → APPROVE, `comment` → COMMENT,
  `request_changes` → REQUEST_CHANGES), plus **inline comments** for findings whose
  `line` falls inside a diff hunk. The returned review id is persisted as
  `Review.githubReviewId`; each inline comment id as `Finding.githubCommentId`.
- **A notice** (`postNotice`) — a plain issue comment used for skip messages
  (budget exhausted, nothing to review) and `/help`.

See [backend/github-integration](../backend/github-integration.md) for details.
