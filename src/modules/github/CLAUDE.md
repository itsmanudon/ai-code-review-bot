# github/ — the GitHub API surface

Everything that talks to GitHub: App auth, PR fetch, posting reviews, fetching file
content for context, hunk mapping, and rate-limit awareness. The rest of the app
only ever sees the normalized DTOs in `types.ts` (`PullRequestContext`,
`ChangedFile`, `PullRequestMetadata`) — never raw Octokit shapes. Keep it that way.

Contract reference: [docs/schema/api-contracts.md](../../../docs/schema/api-contracts.md).
Prose: [docs/backend/github-integration.md](../../../docs/backend/github-integration.md).

## Services

| File | Responsibility |
|---|---|
| `github-auth.service.ts` | App-auth Octokit per installation, **cached in-memory** (`Map<installationId, Octokit>`). |
| `github-pr.service.ts` | `fetchPr()` (Redis-cached per head SHA) + `compareCommits()` (incremental delta). |
| `github-review.service.ts` | `postReview()` (review + inline comments), `postNotice()` (skip/help comments), prior-review dismissal. |
| `github-content.service.ts` | `getFileContent()` at a SHA — feeds the context resolver. |
| `hunk-parser.ts` | Maps a finding's line to a diff hunk; decides inline-vs-summary. |
| `rate-limit.tracker.ts` | Records `x-ratelimit-remaining/-limit`; warns when low. |

## Gotchas

- **Caches fail open; never fail closed here.** `fetchPr()` caches the normalized
  context in Redis under `pr:ctx:<owner>/<repo>#<pr>@<sha>` (TTL 1800s). A cache
  read/write error is **logged and ignored** — it falls back to a live fetch. Don't
  turn a cache miss/error into a hard failure. The cache key is per **head SHA**, so
  it's safe by construction (a new commit = new key).
- **Auth tokens are cached too** (in-process `Map`), keyed by installation id. If you
  add token rotation/expiry, evict the map entry — a stale Octokit will 401.
- **DTO boundary is the contract.** `fetchPrUncached` normalizes Octokit → `types.ts`.
  Add fields by extending those interfaces, and update
  [docs/schema/api-contracts.md](../../../docs/schema/api-contracts.md). Don't leak
  Octokit response types upward.
- **`truncated` / `totalFiles` are real signals.** GitHub returns at most ~3000 files;
  `truncated` tells the prompt some were omitted. Preserve them — silently dropping
  files makes a partial review look complete.
- **A missing `patch` means binary/oversized.** The chunker filters these; don't
  assume every `ChangedFile` has a diff.
- **Inline comments need a hunk.** `postReview` only posts a finding inline if
  `hunk-parser` maps its line into a hunk; otherwise it's demoted to the summary. The
  returned review id → `Review.githubReviewId`, each comment id → `Finding.githubCommentId`
  (the join key for the feedback loop).
- **Rate limits are observed, not enforced.** `RateLimitTracker` only records and warns
  (low-water ratio). It does not block — `@octokit/plugin-retry` handles retries/backoff.
  If you add throttling, do it here, not in callers.

## Testing

Each service has a co-located `*.spec.ts`. Integration tests use a **fake Octokit**
(`test/integration/support/fakes.ts`) so the suite never hits real GitHub — keep new
GitHub calls mockable through the same seam.
