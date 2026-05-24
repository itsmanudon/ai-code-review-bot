# CLAUDE.md

Guidance for AI assistants (Claude Code and similar) working in this repository.

## Repository status

**This repository is currently a stub.** As of the latest commit (`8c98884 Initial commit`),
the only tracked file besides `.git` is a one-line `README.md`. There is no source code,
no build system, no tests, no CI configuration, no dependency manifest, and no language
chosen yet.

Do not invent structure that isn't here. When asked to "explore the codebase," "run the
tests," or "build the project," check first — there is nothing to explore, run, or build
yet. Say so plainly instead of fabricating commands.

## Intended purpose

Based on the repository name (`ai-code-review-bot`), the project is expected to become an
automated code-review bot that uses an LLM to review pull requests. Treat this as a
working assumption, not a spec — confirm scope with the user before making architectural
decisions (language, hosting model, which Git host(s) to integrate with, which LLM
provider, etc.).

## Working in this repository

### Branching

The active development branch is set per session by the harness. For the current session
that branch is `claude/claude-md-docs-F58sL`. Always commit and push to the branch the
harness designates — never push directly to `main` without explicit user permission.

### Commits and pushes

- Create new commits rather than amending unless the user asks for an amend.
- Stage files by name; avoid `git add -A` / `git add .` so secrets and stray files don't
  slip in.
- Push with `git push -u origin <branch>`. Retry transient network failures with
  exponential backoff (2s, 4s, 8s, 16s) up to 4 attempts.
- Do not open pull requests unless the user explicitly asks.

### GitHub access

In remote-execution sessions there is no `gh` CLI. Use the `mcp__github__*` tools for
any GitHub operation (reading PRs, posting comments, checking CI, etc.). MCP tool
access is scoped to `itsmanudon/ai-code-review-bot` — do not attempt to reach other
repos.

## When the user asks you to start building

Because there are no existing conventions to follow, surface the decisions before
writing code. At minimum, confirm:

1. **Language and runtime** (e.g. Python, TypeScript/Node, Go).
2. **Git host integration** — GitHub App, GitHub Action, webhook server, or CLI.
3. **LLM provider** — default to the latest Claude models (Opus 4.7, Sonnet 4.6,
   Haiku 4.5) via the Anthropic SDK unless the user specifies otherwise. When
   building with the Anthropic SDK, enable prompt caching.
4. **Deployment target** — serverless, container, long-running service, or local-only.
5. **Test framework and CI** — set these up alongside the first real code so the
   project has a green baseline from the start.

Once those are settled, replace this section of `CLAUDE.md` with the actual conventions
(directory layout, commands for install/test/lint/run, env vars, deployment notes).

## Conventions for updating this file

Keep `CLAUDE.md` honest. If you add code, update the relevant sections in the same
commit. If a section here no longer matches reality, fix it rather than working around
it. Do not add aspirational documentation for features that haven't been built.
