# Worker & review pipeline

The cold path: the BullMQ worker that orchestrates a review, and the review
engine that does the thinking (chunking, persona selection, context resolution,
incremental planning, and merging Claude's findings).

Modules: `QueueModule` (`review.worker.ts`), `ReviewEngineModule`
(`src/modules/review-engine/`).

## The worker (`ReviewWorker.process`)

A `@Processor('pr-review')` with concurrency `BULL_CONCURRENCY` (default 5).

```mermaid
flowchart TD
    A[job: PrReviewRequestedPayload] --> B[findExistingCompleted?]
    B -- exists --> Z[short-circuit, return]
    B -- none --> C[installations.ensure]
    C --> D[emit pr.review.started]
    D --> E[createPending + markRunning]
    E --> F{guardrails.checkInstallation}
    F -- blocked --> S1[markSkipped + post notice + emit completed]
    F -- ok --> G[fetchPr]
    G --> H[incremental.plan]
    H --> I[estimateCost + checkPreflight]
    I -- over ceiling --> S2[markSkipped + post notice + emit completed]
    I -- ok --> J[engine.review ctx]
    J --> K[guardrails.record spend]
    K --> L[merge carried-forward findings]
    L --> M[postReview]
    M --> N[markCompleted + findings]
    N --> O[metrics + emit pr.review.completed]
    J -. throws .-> ERR[markFailed + emit failed + rethrow → retry]
```

Key ordering details:

- **Idempotency first.** `findExistingCompleted(coords)` short-circuits before any
  work if a completed review for this exact head SHA already exists.
- **A `pending` row is written before the long Claude calls**, so a crash
  mid-review leaves a trace (status stays `running`).
- **Two guardrail gates**: a cheap `checkInstallation` *before* fetching the PR,
  and `checkPreflight` on the estimated cost *after* chunking. Either can
  `markSkipped` and post an explanatory notice — a soft fail, not an exception.
- **Errors** thrown inside the `try` → `markFailed` + `pr.review.failed`, then
  rethrown so BullMQ retries (5 attempts, exponential backoff).

## The review engine (`ReviewEngineService.review`)

```mermaid
flowchart LR
    CTX[PullRequestContext] --> CH[chunk]
    CH -->|0 chunks| EMPTY[empty review]
    CH --> CTXR[resolve context once]
    CTXR --> PS[select personas]
    PS --> FAN[fan out: personas × chunks]
    FAN -->|Claude per task| RES[PersonaChunkResult&#91;&#93;]
    RES --> MERGE[merge + dedupe]
    MERGE --> ART[ReviewArtifact]
```

It fans out **N personas × M chunks** Claude calls in parallel, then merges.

### 1. Chunking (`chunker.ts`)

Splits a PR's files into chunks that fit the model's context budget, after
dropping files not worth reviewing.

| Aspect | Value |
|---|---|
| Per-chunk budget | `40_000` tokens |
| Token estimate | `ceil(text.length / 4)` (4 chars ≈ 1 token) |
| Per-file estimate | `estimateTokens(patch) + estimateTokens(path) + 32` |
| Packing | fit-decreasing: sort files by size desc, first-fit into chunks |
| Oversized file | a single file over budget gets its own chunk (tracked as `oversized`) |

**Pre-filter (skipped before chunking):**

- Lock files: `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Gemfile.lock`,
  `poetry.lock`, `Pipfile.lock`, `Cargo.lock`, `composer.lock`, `go.sum`
- Minified: `*.min.js`, `*.min.css`
- Snapshots: `*.snap`
- Generated/vendored: `dist/`, `build/`, `vendor/`, `node_modules/`
- Files with **no patch** (binary / too large) and **pure renames** (0/0)

`ChunkingResult = { chunks, skipped, oversized }`. The skipped list is reported
in the posted summary so authors know what wasn't reviewed.

### 2. Persona selection (`personas.ts`)

When `MULTI_PERSONA_REVIEW_ENABLED` (default on), the engine runs focused critics
instead of one generalist. `choosePersonas(files)`:

```mermaid
flowchart TD
    A[changed files] --> B{asset-only<br/>OR no code files?}
    B -- yes --> M[maintainability only]
    B -- no --> C[always: maintainability]
    C --> D{any security-relevant file?}
    D -- yes --> E[+ security]
    C --> F{any performance-relevant file?}
    F -- yes --> G[+ performance]
    E & G --> OUT[ordered: security, performance, maintainability]
```

| Persona | Focus |
|---|---|
| `generalist` | Correctness, security, performance, clarity (the fallback when multi-persona is off). |
| `security` | Auth/authz gaps, injection, secrets, trust boundaries, race conditions, supply chain. |
| `performance` | Hot-path inefficiency, N+1, blocking sync, allocation pressure, missing caching. |
| `maintainability` | Naming, dead code, error-handling shape, test/doc gaps, API surface. |

File relevance is decided by extension regexes (`SECURITY_RELEVANT`,
`PERFORMANCE_RELEVANT`, `ASSET_ONLY`). Docs-only PRs get maintainability only.

### 3. Context resolution (`context-resolver.ts`)

When `CONTEXT_AWARE_REVIEW_ENABLED` (default on), the bot gives Claude the
**imported files** of the changed code as read-only context.

- Parse relative imports from changed `.ts/.tsx/.js/.jsx/.mjs/.cjs` files
  (`import-parser.ts`), resolving candidates (`./foo` → `foo.ts`, `foo.tsx`,
  `foo/index.ts`, …).
- Skip targets already in the PR; dedupe; fetch each at `head_sha`
  (`GithubContentService`).
- Budget: at most `CONTEXT_FILES_MAX` files (default 5) and **30%** of the
  per-chunk token budget. Context is attached to the **first chunk only**.

### 4. Incremental planning (`incremental.service.ts`)

For `synchronize` (push) events on a PR that's been reviewed before, review only
the **delta** since the prior reviewed SHA and carry forward still-relevant
findings. `plan(fullCtx, installationId, priorReview)`:

| Branch | Result |
|---|---|
| feature disabled, or no prior review | full review (`useIncremental: false`) |
| prior head SHA == current head SHA | full review |
| `compareCommits` returns 0 delta files | incremental: review nothing, carry **all** prior findings forward |
| delta has files (happy path) | incremental: review only delta files; carry forward prior findings that touched **non-delta** files |

`IncrementalDecision = { useIncremental, ctx (narrowed), carriedForward, reason }`.
The worker merges `carriedForward` into the artifact so the posted review still
reflects everything the bot believes about the PR.

### 5. Merge (`review-engine.service.ts`)

Each `(persona, chunk)` task validates Claude's JSON against the Zod schema and
tags findings with the producing persona. Then:

- **Dedupe** across personas: key `file:line:normalizedMessage`
  (`trim().toLowerCase().replace(/\s+/g, ' ')`); on collision keep the
  **highest severity** (`blocker > concern > nit`).
- **Summary**: single persona+chunk → that summary verbatim; otherwise grouped
  by persona (`**Security:** …`), per-chunk where there are multiple chunks.
- **Overall recommendation**: the most severe across results
  (`request_changes > comment > approve`).

Output is a `ReviewArtifact` (`summary`, `findings[]`, `overall_recommendation`,
`model`, `promptVersion`, `costUsd`, `chunks`, `skippedFiles`, `personas`) which
the worker persists and posts.

### Cost estimate (pre-flight)

`estimateCost(ctx)` chunks the PR, sums tokens (chunks + system prompt), and
multiplies by the default model's input price → a **lower-bound** USD figure used
by `checkPreflight` to reject a PR that would blow the per-review ceiling before
spending anything. See [claude-and-cost](./claude-and-cost.md).
