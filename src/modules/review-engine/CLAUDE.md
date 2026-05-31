# review-engine/ — the review brains

The most intricate subsystem: it turns a `PullRequestContext` into a
`ReviewArtifact`. Read this before changing chunking, personas, context, or the
merge. The worker calls `ReviewEngineService` and treats it as a black box — keep
that contract (`estimateCost`, `review`) stable.

See the data contract in [docs/schema/review-output.md](../../../docs/schema/review-output.md)
and the prose in [docs/backend/worker-and-pipeline.md](../../../docs/backend/worker-and-pipeline.md).

## The pipeline inside `review()`

```
PullRequestContext
  → chunker.chunk()        # pre-filter generated/binary, fit-decreasing pack into ≤40k-token chunks
  → contextResolver.resolve()   # (flagged) fetch imported files at head_sha as read-only context
  → selectPersonas()       # 1 (generalist) or N personas based on the flag + file mix
  → reviewChunkAsPersona() # fan out N personas × M chunks, in parallel, each a Claude call
  → merge() + dedupeFindings() + buildSummary()
  → ReviewArtifact         # findings tagged with persona, costUsd summed
```

## Things that will bite you

- **Two token budgets, same number.** `PER_CHUNK_TOKEN_BUDGET`
  (review-engine.service.ts) and `CHUNK_TOKEN_BUDGET` (chunker.ts) are both
  `40_000`. They must stay equal — the engine passes its budget to the context
  resolver so context + diff fit one Claude call. If you change one, change both.
- **Token estimation is a heuristic.** `estimateTokens` = `ceil(chars / 4)`. It's a
  cheap pre-check, not exact. `estimateCost()` relies on it for the pre-flight cost
  gate *before* any Claude call — keep it conservative (over-estimate is safe,
  under-estimate can blow the budget).
- **Personas are parallel and independent.** Each persona reviews each chunk in its
  own Claude call with its own system prompt (`PERSONAS` in personas.ts). They don't
  see each other's findings — dedup happens *after*, in `dedupeFindings()`. Adding a
  persona = add to the `PERSONAS` record + `PersonaId` union + the Prisma `PersonaId`
  enum + the DB doc.
- **`choosePersonas()` is content-aware.** It inspects the changed files to decide
  which critics to run (e.g. security persona on auth/crypto-ish paths). Single
  generalist when `MULTI_PERSONA_REVIEW_ENABLED=false`. Don't make it return an empty
  set — there must always be at least the generalist.
- **Context files are reference-only.** The context resolver pulls *imported* files
  at `head_sha` and the prompt explicitly tells Claude **not** to file findings on
  them. If you touch `prompt.ts`, preserve that instruction or the bot will comment
  on unchanged code. Gated by `CONTEXT_AWARE_REVIEW_ENABLED`, capped by
  `CONTEXT_FILES_MAX`. Only attach context to the **first** chunk.
- **Line anchoring is load-bearing.** A finding's `line` must fall inside a diff hunk
  or it can't become an inline comment (it gets demoted to the summary by the poster,
  via `hunk-parser` in the github module). The prompt instructs the model to use
  new-file line numbers from the hunks — don't weaken that.
- **Incremental review changes the input, not the engine.** `IncrementalReviewService`
  (flagged by `INCREMENTAL_REVIEW_ENABLED`) decides, for `synchronize` events,
  whether to review only the delta vs. the last completed review. It runs in the
  worker *before* the engine and narrows the `PullRequestContext`. The engine itself
  is stateless w.r.t. prior reviews.

## Prompt & versioning

- `prompt.ts` owns `SYSTEM_PROMPT`, `renderUserPrompt()`, and `REVIEW_OUTPUT_SCHEMA`.
- **Bump `PROMPT_VERSION`** whenever you change the system prompt or output schema in
  a way that affects results — it's persisted per review for attribution.
- `REVIEW_OUTPUT_SCHEMA` (JSON Schema, for Claude) and `reviewSchema` (Zod, runtime)
  must agree field-for-field. Add a field to one ⇒ add it to the other.

## Testing

Unit-test merge/dedup/chunking logic with co-located `*.spec.ts` (no network).
End-to-end engine behavior is exercised by the integration suite with a
`FakeClaudeService` returning a fixed, schema-valid review — see
[test/CLAUDE.md](../../../test/CLAUDE.md).
