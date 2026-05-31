# Runbooks

Operational guides for running `ai-code-review-bot`. Each runbook is
task-oriented: what to do, in what order, and how to tell it worked.

| Runbook | Use when |
|---|---|
| [local-development.md](./local-development.md) | Setting up to run/develop the bot on your machine. |
| [deployment.md](./deployment.md) | Building the image, configuring prod, registering the GitHub App, scaling workers. |
| [cost-and-guardrails.md](./cost-and-guardrails.md) | Tuning budgets, responding to the circuit breaker, checking spend. |
| [queue-operations.md](./queue-operations.md) | Inspecting the queue, retrying/draining jobs, using Bull Board. |
| [incident-response.md](./incident-response.md) | Something is broken: reviews failing, Redis/Postgres down, rate-limited, runaway cost. |

## At-a-glance: where state lives

```mermaid
flowchart LR
    App[app process<br/>HTTP + worker] --> Redis[(Redis<br/>queue, dedupe, counters, PR cache)]
    App --> PG[(Postgres<br/>reviews, findings, feedback)]
    App --> GH[GitHub API]
    App --> AN[Anthropic API]
```

- **Lose Redis** → in-flight queue + ephemeral caches/counters are gone; reviews
  stop until it's back. Durable review history (Postgres) is unaffected.
- **Lose Postgres** → the worker can't write review rows; reviews fail and retry.
- Both are recreated cleanly on restart; only Postgres holds anything you'd miss.

## Key commands

| Command | What |
|---|---|
| `make dev` | Full local stack (app + redis + postgres) with logs. |
| `make down` / `make nuke` | Stop / stop+wipe volumes. |
| `npm run db:migrate` | Apply DB migrations. |
| `npm run config:print` | Dump resolved config (secrets masked). |
| `npm test` | Unit tests (no Docker needed). |
| `npm run test:integration` | Container-backed integration tests. |
| `curl localhost:3000/health` | Liveness. |
| `curl -H "Authorization: Bearer $ADMIN_TOKEN" localhost:3000/admin/spend/<id>` | Spend for an installation. |
