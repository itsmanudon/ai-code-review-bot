# Schema & data contracts

This section is the reference for **every data shape the service passes around** —
the typed contracts at its boundaries and between its modules. It complements the
[database](../database/README.md) section (the *persistence* schema) by covering
everything that is *not* a Postgres table: the Claude request/response contract,
the in-process event payloads, the BullMQ job, the GitHub DTOs, the HTTP
request/response bodies, and the validated environment schema.

> **The code is the source of truth.** Every contract here is generated from — and
> must stay in sync with — a Zod schema, a TypeScript type, or a JSON Schema in
> `src/`. Each page links to the defining file. When you change a shape, update the
> code first, then this doc.

## Contract catalog

| Contract | Kind | Defined in | Page |
|---|---|---|---|
| Claude structured output (review JSON) | JSON Schema + Zod | `src/modules/review-engine/prompt.ts`, `types.ts` | [review-output](./review-output.md) |
| `ReviewArtifact` (engine result) | TS interface | `src/modules/review-engine/types.ts` | [review-output](./review-output.md) |
| Domain events (`pr.review.*`) | TS discriminated union | `src/events/types.ts` | [events-and-jobs](./events-and-jobs.md) |
| BullMQ job payload | TS interface | `src/events/types.ts`, `src/modules/queue/` | [events-and-jobs](./events-and-jobs.md) |
| GitHub PR DTOs | TS interfaces | `src/modules/github/types.ts` | [api-contracts](./api-contracts.md) |
| Inbound webhook events | GitHub payloads | `src/modules/webhook/` | [api-contracts](./api-contracts.md) |
| Slash-command grammar | regex parser | `src/modules/webhook/command-parser.ts` | [api-contracts](./api-contracts.md) |
| HTTP endpoint request/response | JSON | controllers under `src/modules/` | [api-contracts](./api-contracts.md) |
| Environment configuration | Zod | `src/config/env.validation.ts` | [config](./config.md) |
| Database tables & enums | Prisma | `prisma/schema.prisma` | [database/](../database/README.md) |

## Two kinds of validation

The service validates the same review payload **twice**, on purpose:

```mermaid
flowchart LR
    A[Claude API call] -->|output_schema| B[REVIEW_OUTPUT_SCHEMA<br/>strict JSON Schema]
    B --> C[Raw JSON]
    C -->|reviewSchema.parse| D[Zod runtime check]
    D --> E[Typed ReviewResult]
```

- **`REVIEW_OUTPUT_SCHEMA`** (JSON Schema) is sent to Claude as the structured-output
  contract — it constrains generation. It deliberately omits length/min/max
  constraints because Claude's structured-output mode does not support them.
- **`reviewSchema`** (Zod) re-validates the returned JSON at runtime, applying the
  stricter constraints (`file` non-empty, `line` a positive integer) before any of
  it is trusted. A response that parses as JSON but violates these is rejected.

Keep both in step: a field added to one must be added to the other.

## Versioning

- **`PROMPT_VERSION`** (`src/modules/review-engine/prompt.ts`, currently `v1.0.0`)
  stamps the prompt + output schema. It is persisted on every `Review`
  (`promptVersion` column) so historical reviews remain attributable to the exact
  prompt that produced them. Bump it whenever the system prompt or output schema
  changes in a way that affects results.
- **`model`** is persisted alongside it — the two together identify how a review
  was generated.

## See also

- [backend/claude-and-cost](../backend/claude-and-cost.md) — how the Claude
  contract is used and priced.
- [backend/worker-and-pipeline](../backend/worker-and-pipeline.md) — how the job
  payload drives the worker.
- [architecture](../architecture.md) — the event taxonomy in context.
