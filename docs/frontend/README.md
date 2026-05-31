# Frontend

**There is no first-party frontend (no SPA, no server-rendered pages).**
`ai-code-review-bot` is a headless backend service. Its "UI" is the GitHub pull
request itself — the bot writes reviews, inline comments, and notices directly
onto the PR, which is where developers consume its output.

This page documents the only human-facing surfaces the service exposes, so
nobody goes looking for a `frontend/` app that doesn't exist.

## Human-facing surfaces

```mermaid
flowchart TD
    subgraph GitHub
      PR[Pull request page<br/>reviews + inline comments]
    end
    subgraph Service["ai-code-review-bot"]
      BB[Bull Board UI<br/>/admin/queues]
      SPEND[Admin spend API<br/>/admin/spend/:id]
      HEALTH[/health/]
      METRICS[/metrics/]
    end
    Author((PR author)) --> PR
    Author -->|/review, /help comments| PR
    Ops((Operator)) --> BB
    Ops --> SPEND
    Probe((Liveness probe)) --> HEALTH
    Prom((Prometheus)) --> METRICS
```

| Surface | Path | Audience | Auth | Notes |
|---|---|---|---|---|
| PR reviews & comments | GitHub PR | PR authors/reviewers | GitHub App perms | The primary output. See [github-integration](../backend/github-integration.md). |
| Slash commands | PR comments (`/review`, `/help`) | Repo writers | GitHub write access | See [ingestion](../backend/ingestion.md). |
| **Bull Board** | `GET /admin/queues` | Operators | Bearer `ADMIN_TOKEN` | Third-party queue dashboard (the only graphical UI). |
| Admin spend API | `GET /admin/spend/:installationId` | Operators / tooling | Bearer `ADMIN_TOKEN` | JSON, not HTML. See [admin](../backend/admin.md). |
| Health | `GET /health` | Liveness probes | none | `{ status, uptime, timestamp }`. |
| Metrics | `GET /metrics` | Prometheus | none (scrape network) | Prometheus exposition format. |

## The one graphical UI: Bull Board

Bull Board is a packaged third-party React dashboard (`@bull-board/express`)
mounted at `/admin/queues`. It is **not** part of this repo's source — it ships
inside the dependency. It renders the live `pr-review` queue: waiting / active /
completed / failed jobs, payloads, and retry controls.

### Accessing it (important caveat)

The dashboard is gated by the bearer-token middleware (see
[middleware](../middleware/README.md)). Browsers can't easily attach an
`Authorization: Bearer …` header to a normal navigation, so the UI is intended
to be reached through:

- an authenticating reverse proxy that injects the header, or
- a browser extension / local proxy that sets it, or
- `curl` for the JSON API routes Bull Board exposes.

A browser-friendly cookie login was intentionally **not** built (see
[queue-operations runbook](../runbooks/queue-operations.md)). If you need
point-and-click access, put it behind your existing SSO proxy.

## If a frontend is ever added

The natural home would be an operator console over the admin API
(`/admin/spend`, plus future endpoints for review history and per-repo config).
It would consume the same bearer-authenticated JSON surface documented in
[backend/admin.md](../backend/admin.md) — no changes to the core service needed,
since the service is already API-first.
