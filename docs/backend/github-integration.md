# GitHub integration

Everything that talks to the GitHub REST API: App authentication, fetching the
PR (with a Redis cache), posting the review, fetching file content for context,
mapping findings to diff hunks, and rate-limit awareness.

Module: `GithubModule` (`src/modules/github/`).

## Authentication (`GithubAuthService`)

GitHub App installation auth via `@octokit/auth-app`, wrapped with
`@octokit/plugin-retry`.

- `forInstallation(installationId)` returns an authenticated Octokit, **cached
  per installation** (token minting is reused).
- The private key is normalized at boot from any of three forms (raw PEM, escaped
  `\n` PEM, base64 PEM) by `decodeGithubPrivateKey` — see
  [configuration](./configuration.md).
- Retry plugin: respects `Retry-After` / `x-ratelimit`, backs off on 5xx, retries
  408/429; `GITHUB_API_RETRIES` (default 3).
- An Octokit `after('request')` hook feeds every response's rate-limit headers to
  the **rate-limit tracker** (below).

## PR fetch (`GithubPrService.fetchPr`) — with cache

Returns a normalized `PullRequestContext` (metadata + `ChangedFile[]` with
patches + truncation flag).

```mermaid
flowchart TD
    A[fetchPr&#40;owner, repo, pr, headSha?&#41;] --> B{headSha given?}
    B -- yes --> C{Redis cache hit?<br/>pr:ctx:owner/repo#pr@sha}
    C -- hit --> R[return cached context]
    C -- miss --> D[fetch from GitHub]
    B -- no --> D
    D --> E[pulls.get + paginate listFiles]
    E --> F[normalize + truncation check]
    F --> G{headSha given?}
    G -- yes --> H[cache SET EX 1800]
    G -- no --> R2[return]
    H --> R2
```

| Aspect | Detail |
|---|---|
| Cache key | `pr:ctx:<owner>/<repo>#<pr>@<headSha>` |
| TTL | 1800s (30 min) |
| Cache scope | only when the caller passes `headSha` (the worker always does) |
| Resilience | cache read/write errors are logged and **fall back to a live fetch** — a Redis hiccup never fails a review |
| File cap | GitHub returns ≤ 3000 files; more → `truncated: true` (surfaced in the review) |
| `compareCommits` | used by incremental re-review to get the delta between two SHAs |

## Posting reviews (`GithubReviewService`)

`postReview(ctx, artifact, installationId)`:

```mermaid
flowchart TD
    A[ReviewArtifact] --> B[partition findings by hunk]
    B -->|in a diff hunk| C[inline comment]
    B -->|outside hunks| D[demote to summary bullet]
    A --> E[dismiss prior bot reviews on same head SHA]
    C & D & E --> F[pulls.createReview<br/>event = APPROVE/COMMENT/REQUEST_CHANGES]
```

- **Line resolution**: a finding becomes an inline comment only if its line falls
  inside a diff hunk (`hunk-parser.ts`); otherwise it's demoted to a summary
  bullet — never silently dropped.
- **Event** maps from `overall_recommendation`: `approve→APPROVE`,
  `comment→COMMENT`, `request_changes→REQUEST_CHANGES`.
- **Idempotent re-runs**: prior bot reviews on the same head SHA (identified by a
  hidden `<!-- ai-code-review-bot:v1 -->` marker) are dismissed first, so the PR
  doesn't accumulate stale reviews.
- The review body includes model, prompt version, cost, and chunk count for
  transparency; severities render as 🚫 blocker / ⚠️ concern / 💡 nit.
- `postNotice(ctx, installationId, reason)` posts a plain comment for soft-fail
  skips (budget/pre-flight) and returns the comment id.

## File content (`GithubContentService.getFileContent`)

Used by context resolution. Fetches via `repos.getContent`, base64-decodes to
UTF-8, and returns `null` for directories, non-file types, or 404s (non-404
errors propagate).

## Hunk parsing (`hunk-parser.ts`)

`parseNewHunkRanges(patch)` extracts new-file line ranges from a unified diff via
`/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/` (count defaults to 1).
`isLineInPatch(patch, line)` → whether a line is inside any hunk. This is what
decides inline-vs-demoted in the poster.

## Rate-limit awareness (`RateLimitTracker`)

Records `x-ratelimit-remaining` / `x-ratelimit-limit` per installation from every
response (via the auth hook).

| Method | Purpose |
|---|---|
| `record(id, remaining, limit)` | Store latest; **warn** when below 10% remaining. |
| `remainingRatio(id)` | Last observed ratio, or `null`. |
| `isLow(id)` | `true` when below the 10% low-water mark. |

This is the awareness primitive (#12): the immediate value is the low-quota
**warning logs** plus `isLow()` for future deferral of non-essential calls. (The
current pipeline has no non-essential GitHub calls to defer, so `isLow()` has no
caller yet.)

## GitHub App permissions & events

The App needs: **Pull requests** (read/write — fetch + post reviews),
**Contents** (read — context files), **Metadata** (read), and the webhook
events `pull_request`, `issue_comment`, `pull_request_review_comment`,
`pull_request_review_thread`. See [deployment](../runbooks/deployment.md).
