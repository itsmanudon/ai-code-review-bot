# Middleware & request-path cross-cutting concerns

This service is API-first, so the HTTP request path is thin but has several
cross-cutting layers: raw-body capture, structured request logging, webhook
signature verification, and admin authentication (a Nest guard for JSON routes,
an Express middleware for the mounted Bull Board router). This page is the map of
that layer.

> NestJS terminology: a **guard** runs before a route handler and returns
> allow/deny; **middleware** runs even earlier in the Express pipeline; an
> **interceptor**/pipe transforms in/out. This service uses guards + Express
> middleware (no custom interceptors today).

## Request lifecycle

```mermaid
sequenceDiagram
    participant C as Client
    participant Exp as Express (rawBody capture)
    participant Pino as pino-http (request log + reqId)
    participant Route as Route matcher
    participant MW as Bearer middleware<br/>(only /admin/queues)
    participant Guard as AdminAuthGuard<br/>(only /admin/*)
    participant H as Controller handler

    C->>Exp: HTTP request
    Exp->>Exp: buffer raw body (rawBody: true)
    Exp->>Pino: assign request id, start timer
    Pino->>Route: 
    alt path = /admin/queues/*
      Route->>MW: bearer check
      MW-->>C: 401/503 if bad/disabled
    else path = /admin/* (controllers)
      Route->>Guard: bearer check
      Guard-->>C: 401/503 if bad/disabled
    end
    Route->>H: handler runs
    H->>H: (webhook) verify HMAC signature against rawBody
    H-->>C: response
    Pino->>Pino: log {reqId, status, responseTime}
```

## 1. Raw body capture

Set in `src/main.ts` via `NestFactory.create(AppModule, { rawBody: true })`.
The webhook controller needs the **exact bytes** GitHub sent to verify the HMAC
signature — a re-serialized parsed body would not match. `req.rawBody` (a
`Buffer`) is populated alongside the normal parsed `@Body()`.

> In tests the app is created with `createNestApplication({ rawBody: true })`
> for the same reason.

## 2. Structured request logging (`nestjs-pino`)

Configured in `src/observability/logging.config.ts` and applied app-wide.

| Aspect | Behavior |
|---|---|
| Format | JSON in production; `pino-pretty` when `NODE_ENV !== 'production'` |
| Level | `LOG_LEVEL` env (default `info`) |
| Request id (`genReqId`) | `x-github-delivery` → else `x-request-id` → else `randomUUID()` |
| Redaction | secrets and auth headers replaced with `[Redacted]` |

**Redacted paths** (so secrets never hit logs):

```
*.apiKey, *.api_key, *.ANTHROPIC_API_KEY, *.GITHUB_APP_PRIVATE_KEY,
*.GITHUB_WEBHOOK_SECRET, *.privateKey, *.private_key, *.token,
*.authorization_token, *.password, *.secret,
req.headers.authorization, req.headers["x-hub-signature-256"],
req.headers.cookie, res.headers["set-cookie"]
```

Using the GitHub delivery id as the request id means a webhook and the worker
log lines it triggers can be correlated end-to-end.

## 3. Webhook signature verification

Not a Nest middleware per se — it's the first thing the webhook handler does,
implemented in `src/modules/webhook/github-signature.ts`.

```mermaid
flowchart TD
    A[X-Hub-Signature-256 header] --> B{starts with sha256=<br/>and 64 hex chars?}
    B -- no --> R[reject → 401]
    B -- yes --> C[HMAC-SHA256 of rawBody<br/>with GITHUB_WEBHOOK_SECRET]
    C --> D{length matches?}
    D -- no --> R
    D -- yes --> E[crypto.timingSafeEqual]
    E -- equal --> OK[accept]
    E -- not equal --> R
```

- Algorithm: `HMAC-SHA256(rawBody, GITHUB_WEBHOOK_SECRET)`, hex, compared to the
  `sha256=…` header.
- **Constant-time** comparison via `crypto.timingSafeEqual` after a length guard
  (timing-safe compare throws on length mismatch, so length is checked first).
- A missing `req.rawBody` or any mismatch → `401 Unauthorized`.

After the signature passes, the controller also requires `X-GitHub-Delivery`
(400 if missing) and runs **delivery dedupe** — see
[backend/ingestion.md](../backend/ingestion.md).

## 4. Admin authentication

Two implementations of the **same bearer-token policy**, because they protect
two different kinds of route:

| | `AdminAuthGuard` | `adminBearerMiddleware` |
|---|---|---|
| Type | Nest `CanActivate` guard | Express middleware |
| Protects | `/admin/*` controller routes (e.g. spend) | the mounted Bull Board router (`/admin/queues`) |
| Token source | `ADMIN_TOKEN` (via `ConfigService`) | `ADMIN_TOKEN` (via `ConfigService`) |
| Scheme | `Authorization: Bearer <token>` | `Authorization: Bearer <token>` |
| Compare | `crypto.timingSafeEqual` (length-guarded) | same |
| No token configured | `503 ServiceUnavailable` | `503` JSON |
| Missing / wrong token | `401 Unauthorized` | `401` JSON |

Both **fail closed**: if `ADMIN_TOKEN` is unset the admin surface is *disabled*
(503), never open. Two implementations exist only because Nest guards don't
apply to a third-party Express router mounted via `MiddlewareConsumer`; the
logic is identical. See [backend/admin.md](../backend/admin.md).

## 5. Validation (config, not requests)

There is no per-request DTO validation pipe today — webhook payloads are
validated structurally inside the controller (required fields → `400`). The
heavyweight validation is at **boot**: `validateEnv` (Zod) fails fast if the
environment is misconfigured. See [backend/configuration.md](../backend/configuration.md).
