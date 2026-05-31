# Review output contract

The shape Claude must return for every chunk, and the richer artifact the engine
assembles from those returns. Defined in
[`src/modules/review-engine/prompt.ts`](../../src/modules/review-engine/prompt.ts)
(the JSON Schema sent to Claude) and
[`src/modules/review-engine/types.ts`](../../src/modules/review-engine/types.ts)
(the Zod schemas + TypeScript types used internally).

## 1. What Claude returns (`REVIEW_OUTPUT_SCHEMA`)

Each Claude call is made in structured-output mode against this JSON Schema, so the
model can only return a JSON object of this shape:

```jsonc
{
  "summary": "string",                       // prose overview; carries findings that aren't line-anchored
  "findings": [
    {
      "file": "src/foo.ts",                  // path as shown in the diff
      "line": 42,                            // line in the NEW file; must fall inside a diff hunk
      "severity": "blocker",                 // blocker | concern | nit
      "category": "bug",                     // bug | security | perf | maintainability | tests | docs
      "message": "string",                   // the finding
      "suggestion": "string"                 // OPTIONAL concrete replacement
    }
  ],
  "overall_recommendation": "request_changes" // approve | comment | request_changes
}
```

`additionalProperties: false` everywhere — the model cannot invent fields.
`suggestion` is the only optional finding field; everything else is required.

> The JSON Schema intentionally has **no** length/min/max constraints —
> structured-output mode doesn't support them. Those are enforced by the Zod pass
> below, not by the model contract.

## 2. Runtime validation (`reviewSchema` / `findingSchema`)

The returned JSON is re-parsed with Zod before it is trusted:

```ts
findingSchema = z.object({
  file: z.string().min(1),            // stricter than the JSON Schema
  line: z.number().int().positive(),  // stricter than the JSON Schema
  severity: z.enum(['blocker', 'concern', 'nit']),
  category: z.enum(['bug', 'security', 'perf', 'maintainability', 'tests', 'docs']),
  message: z.string().min(1),
  suggestion: z.string().optional(),
});

reviewSchema = z.object({
  summary: z.string(),
  findings: z.array(findingSchema),
  overall_recommendation: z.enum(['approve', 'comment', 'request_changes']),
});
```

`ReviewResult = z.infer<typeof reviewSchema>`. A response that is valid JSON but
fails these constraints (e.g. `line: 0`, empty `file`) is rejected, not posted.

### The enums, canonically

| Enum | Values | Maps to DB enum |
|---|---|---|
| `severity` | `blocker`, `concern`, `nit` | `FindingSeverity` |
| `category` | `bug`, `security`, `perf`, `maintainability`, `tests`, `docs` | `FindingCategory` |
| `overall_recommendation` | `approve`, `comment`, `request_changes` | `ReviewOutcome` |

These line up 1:1 with the Prisma enums in
[database](../database/README.md#enums) — a finding/recommendation flows from
Claude → engine → DB without remapping.

### Severity rubric (from the system prompt)

| Severity | Meaning | Drives recommendation |
|---|---|---|
| `blocker` | Incorrect behavior, security hole, data loss, or guaranteed test failure if merged. | ≥1 blocker ⇒ `request_changes` |
| `concern` | A real problem that can still ship — perf regression, missing boundary error handling, race, unclear semantics, missing coverage. | only concerns/nits ⇒ `comment` |
| `nit` | Minor improvement, non-blocking — naming, micro-organization. | nothing material ⇒ `approve` |

## 3. What the engine assembles (`ReviewArtifact`)

A single Claude call returns a `ReviewResult`. The engine fans out **N personas × M
chunks**, merges the results, attributes each finding to the persona that surfaced
it, and totals the cost — producing one `ReviewArtifact`:

```ts
interface ReviewArtifact {
  summary: string;
  findings: Finding[];          // Finding = ReviewResult finding + optional `persona`
  overall_recommendation: 'approve' | 'comment' | 'request_changes';
  model: string;                // e.g. "claude-sonnet-4-6"
  promptVersion: string;        // e.g. "v1.0.0"
  costUsd: number;              // summed across every underlying Claude call
  usage: TokenUsage;            // token totals summed across every persona × chunk call
  chunks: number;               // how many chunks the diff was split into
  skippedFiles: string[];       // paths filtered before chunking (generated, binary)
  personas: string[];           // personas invoked, in order (single element if multi-persona off)
}
```

```ts
type Finding = {
  file: string; line: number;
  severity: Severity; category: FindingCategory;
  message: string; suggestion?: string;
  persona?: 'generalist' | 'security' | 'performance' | 'maintainability'; // engine-assigned, NOT in Claude's output
};
```

`persona` is added by the engine, not the model — it records which critic produced
the finding (`PersonaId` in the DB). The full estimate-only pre-check returns a
lighter shape (`{ chunks, skipped, estimatedTokens, estimatedUsd }`) used by the
pre-flight cost gate before any real call is made.

`TokenUsage` (from [`src/modules/claude/pricing.ts`](../../src/modules/claude/pricing.ts))
is the per-call token breakdown the engine sums into the artifact and persists:

```ts
interface TokenUsage {
  inputTokens: number;
  cacheCreationInputTokens: number;  // prompt-cache write
  cacheReadInputTokens: number;      // prompt-cache hit (much cheaper)
  outputTokens: number;
}
```

`computeCostUsd(model, usage)` turns it into `costUsd` using `MODEL_PRICING`
(unknown models fall back to Sonnet pricing).

## How it's persisted

When the worker calls `markCompleted`, the artifact lands across two tables:

- `Review` ← `model`, `promptVersion`, `outcome` (= `overall_recommendation`),
  token counts, `costUsd`, `personas`.
- `Finding[]` ← each `Finding`, with `githubCommentId` filled in for findings that
  became inline comments (line inside a hunk) and left null for those demoted to
  the summary.

See [database](../database/README.md) for the column-level mapping and
[backend/worker-and-pipeline](../backend/worker-and-pipeline.md) for where in the
pipeline this happens.
