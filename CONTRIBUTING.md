# Contributing

Thanks for your interest in improving the AI Code Review Bot. This guide covers
the local setup and the conventions CI enforces.

## Prerequisites

- Node.js **22+** (see `engines` in `package.json`)
- Docker (for the local stack and the integration/e2e test suites)

## Getting started

```bash
npm ci                 # install dependencies
npm run db:generate    # generate the Prisma client (needed for types)
cp .env.example .env    # then fill in the required secrets
make dev               # docker compose up (app + redis + postgres), tail logs
```

See [`docs/runbooks/local-development.md`](./docs/runbooks/local-development.md)
for the full local workflow, and [`CLAUDE.md`](./CLAUDE.md) for the architecture
orientation.

## Development workflow

1. Branch off `main`.
2. Make your change. Add or update unit specs next to the code you touch
   (`*.spec.ts`).
3. Run the checks below before opening a PR.
4. Open a pull request against `main`. CI runs lint, format check, build, and
   unit tests (with an 80% line/statement coverage gate).

## Checks to run before a PR

```bash
npm run lint            # eslint
npm run format:check    # prettier (use `npm run format` to fix)
npm run build           # nest build
npm test                # unit tests + coverage gate (DB-free)
```

The heavier suites need Docker:

```bash
npm run test:integration   # real Postgres/Redis via testcontainers
npm run test:e2e           # boots the whole AppModule against containers
```

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) and
are enforced by `commitlint` via a Husky hook (e.g.
`feat(review-engine): ...`, `fix(webhook): ...`, `docs: ...`).

## Conventions

- Match the surrounding code's style; comments explain *why*, not *what*.
- Service code goes through repositories — never use `PrismaClient` directly.
- Add new env vars to **both** `src/config/env.validation.ts` and `.env.example`
  (and the relevant `docs/` page).
- Keep `docs/` in sync with behavior changes in the same PR.

By contributing, you agree that your contributions are licensed under the
[MIT License](./LICENSE).
