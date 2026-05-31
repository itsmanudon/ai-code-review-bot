# src/ — code conventions

NestJS application source. See the root [CLAUDE.md](../CLAUDE.md) for the mental
model and [docs/backend/README.md](../docs/backend/README.md) for module-by-module
prose.

## Layout

- `main.ts` — bootstrap. `rawBody: true` (the webhook signature needs the raw
  buffer); pino as the Nest logger.
- `app.module.ts` — wires every feature module + global `ConfigModule` (validated,
  cached), `EventEmitterModule`, and `BullModule`. New modules go here.
- `config/` — Zod env schema + `decodeGithubPrivateKey` + the `config:print` script.
- `events/` — `EventBus` (typed wrapper over `EventEmitter2`) and the
  `ReviewEvent` discriminated union in `types.ts`.
- `redis/`, `persistence/`, `observability/` — `@Global` infrastructure modules.
- `modules/*` — one folder per feature module; each is providers + (maybe) a
  controller, with `*.spec.ts` unit tests **co-located** next to the source.

## Conventions

- **One feature = one folder under `modules/`.** Keep the unit spec beside the
  file it tests (`foo.service.ts` ↔ `foo.service.spec.ts`).
- **Cross-module wiring is explicit.** Modules communicate through DTOs / event
  payloads / the queue, and import another module's services only for a genuine
  contract (shared types, the engine's public methods the worker calls). Don't
  reach across boundaries to grab a provider opportunistically.
- **The entrypoint fans out via events; the worker calls services directly.**
  `WebhookController` emits `pr.review.requested`; `ReviewProducer` consumes it
  and enqueues. Inside `ReviewWorker`, everything is a direct service call — that
  is intentional, don't convert it to event-driven control flow.
- **Persistence is repository-only.** Inject `ReviewRepository` /
  `InstallationRepository` from `persistence/`; never `new PrismaClient()` or
  inject `PrismaService` into feature code.
- **Money in micro-USD (integers) internally**, USD at the edges. See
  `claude/pricing.ts` (`MODEL_PRICING`, `computeCostUsd`).
- **Guardrails fail closed; caches fail open.** `guardrails/` blocks work when a
  budget is exhausted; Redis-backed caches (`github` PR context, auth tokens)
  fall back to a live fetch on miss/error.
- **Add config in two places:** the Zod schema in `config/env.validation.ts` and
  `.env.example`. The app fails fast at boot on invalid/missing required env.
- **Logging is structured (pino).** Use Nest's `Logger` / injected pino; never
  `console.log`. Secrets are redacted via `observability/logging.config.ts` —
  don't log tokens, keys, or raw webhook bodies.

## The worker is the spine

`modules/queue/review.worker.ts` is the file to read first for any review-behavior
change. It is a deliberately linear `process()`: idempotency check →
pending/running rows → installation budget → fetch PR → incremental plan →
pre-flight cost ceiling → engine review → record spend → post → markCompleted,
all inside one try/catch that converts any throw into `markFailed` +
`pr.review.failed` (then rethrows so BullMQ retries). Keep new steps inside that
try and preserve the ordering of the two guardrail gates (cheap installation
check before the PR fetch; per-review pre-flight after planning).
