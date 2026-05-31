# Admin surface

Operator-facing HTTP endpoints, all under `/admin/*` and gated by a bearer token.
Module: `AdminModule` + `QueueDashboardModule` (`src/modules/admin/`).

## Auth model

Every `/admin/*` route requires `Authorization: Bearer <ADMIN_TOKEN>`.

- **Fails closed**: if `ADMIN_TOKEN` is unset, the surface is *disabled* (`503`),
  never open.
- Wrong/missing token → `401`. Comparison is constant-time.
- Two enforcement points (same policy): `AdminAuthGuard` (Nest guard, for
  controller routes) and `adminBearerMiddleware` (Express middleware, for the
  Bull Board router). See [middleware](../middleware/README.md#4-admin-authentication).

## Endpoints

| Method | Path | Returns |
|---|---|---|
| `GET` | `/admin/spend/:installationId` | JSON spend summary |
| any | `/admin/queues` (+ subpaths) | Bull Board dashboard (HTML/JSON) |

### `GET /admin/spend/:installationId`

Per-installation cost visibility (#12), backed by the guardrails Redis counter
(today) and the `reviews` table (history).

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
     http://localhost:3000/admin/spend/4242
```

```json
{
  "installationId": 4242,
  "todayUsd": 0.42,
  "daily": [
    { "day": "2026-05-30", "totalUsd": 0.175, "reviewCount": 3 }
  ]
}
```

- `todayUsd` ← `GuardrailsService.getInstallationSpendToday` (rolling daily Redis
  counter).
- `daily` ← `ReviewRepository.spendByDay` (default trailing 30 days).
- `installationId` must be a positive integer, else `400`.

### `/admin/queues` — Bull Board

A packaged dashboard (`@bull-board/express`) over the `pr-review` BullMQ queue:
waiting / active / completed / failed jobs, payloads, and retry controls.
Mounted via `QueueDashboardModule` and gated by the bearer middleware.

> **Browser caveat:** bearer-token auth can't be set on a normal browser
> navigation. Reach it via an authenticating proxy, a header-injecting tool, or
> `curl`. See [frontend](../frontend/README.md) and
> [queue-operations runbook](../runbooks/queue-operations.md).

## Configuration

| Env | Required for admin | Notes |
|---|---|---|
| `ADMIN_TOKEN` | yes | ≥ 16 chars (validated). Unset → admin disabled (503). |

## Extending the admin API

`AdminModule` imports `GuardrailsModule` and uses the global `ReviewRepository`;
new endpoints (review history, per-repo config, manual re-review triggers) drop
into `AdminController` behind the same guard. Keep them read-mostly and
bearer-gated.
