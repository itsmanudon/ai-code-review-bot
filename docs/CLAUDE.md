# docs/ — documentation guide

Prose docs for the service, kept **in sync with the code**. The root
[CLAUDE.md](../CLAUDE.md) is the agent orientation layer; this tree is the depth.
When behavior changes, update the relevant page in the same change — stale docs are
worse than none.

## Layout

| Path | Covers |
|---|---|
| `README.md` | Entry point, tech stack, navigation, 30-second mental model. |
| `architecture.md` | End-to-end flow + the domain-event taxonomy. **Start here.** |
| `directory-structure.md` | Annotated map of every directory and file. |
| `backend/` | Service internals, module by module. |
| `middleware/` | HTTP request-path cross-cutting layer (rawBody, signature, guards). |
| `database/` | Postgres schema, ER diagram, repositories, migrations. |
| `schema/` | Non-DB data contracts: Claude I/O, events, job, GitHub DTOs, HTTP, env. |
| `frontend/` | Why there's no SPA + the human-facing surfaces that do exist. |
| `runbooks/` | Operational guides: local dev, deploy, cost, queue ops, incidents. |

## Conventions for these docs

- **Code is the source of truth.** Docs describe and link to it; they don't redefine
  it. Every schema/contract page links to the defining file in `src/` or `prisma/`.
- **One concept, one home.** The DB schema lives in `database/`; non-DB contracts in
  `schema/`; cost/guardrail *operations* in `runbooks/`. Cross-link rather than
  duplicate — if you find yourself restating a table, link it instead.
- **Mermaid for diagrams.** Flowcharts, ER, and state diagrams are Mermaid fenced
  blocks so they render on GitHub and stay diffable.
- **`(#NN)` issue refs** point at the GitHub issue that introduced a feature — keep
  them; they're archaeology, not noise.
- **Match the house voice.** Concise, declarative, "why" over "what". Tables for
  enumerable facts; prose for rationale.

## When you change the code, touch these docs

| You changed… | Update… |
|---|---|
| The review pipeline / worker steps | `backend/worker-and-pipeline.md` |
| Prompt, personas, output schema | `schema/review-output.md` (+ bump `PROMPT_VERSION`) |
| Events or the job payload | `schema/events-and-jobs.md` |
| GitHub DTOs / HTTP endpoints / slash commands | `schema/api-contracts.md` |
| The Prisma schema | `database/README.md` (+ ER diagram, enums) |
| An env var | `schema/config.md` **and** `backend/configuration.md` **and** `.env.example` |
| Cost caps / guardrail behavior | `runbooks/cost-and-guardrails.md` |
| Directory layout (new module) | `directory-structure.md` + `backend/README.md` |

If you add a whole new doc section, wire it into the nav table in
[`README.md`](./README.md) and the tree in
[`directory-structure.md`](./directory-structure.md).
