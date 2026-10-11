# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Key conventions

Paths marked _(to create)_ do not exist yet; create them on first use.

- **Astro components** for static content/layout; **React components** only when interactivity is needed.
- **Tailwind class merging**: use the `cn()` helper from `@/lib/utils` (clsx + tailwind-merge) for conditional/merged class names. Do not concatenate class strings manually.
- **shadcn/ui**: components live in `src/components/ui/`, "new-york" style variant. Install new ones with `npx shadcn@latest add [name]`.
- **API routes**: use uppercase `GET`, `POST` exports; validate input with zod (not installed yet — `npm i zod`).
- **Supabase migrations**: `supabase/migrations/` using naming format `YYYYMMDDHHmmss_short_description.sql`. Always enable RLS on new tables with granular per-operation, per-role policies.
- **Per-user data isolation** (default for S-01+; template: the F-01 migration `supabase/migrations/20260929073753_per_user_isolation.sql`):
  - Every user-owned table has `owner_id uuid not null default auth.uid() references auth.users on delete cascade` + RLS with one policy per operation (select/insert/update/delete) `to authenticated`, keyed on `(select auth.uid()) = owner_id` (update: `using` + `with check`).
  - Every user file goes to the private bucket `images` under `<user_id>/<kind>/<file>`; storage policies key on the first path segment. Load-bearing names: `docs/reference/contract-surfaces.md`.
  - Never use a `service_role` key in app code — the anon key + the user's session is what makes RLS apply.
  - Every new owned table or file kind gets cross-account cases in `tests/isolation.test.ts`.
- **React**: no Next.js directives ("use client" etc.). Extract hooks to `src/components/hooks/` _(to create)_.
- **Services/helpers** go in `src/lib/` (or `src/lib/services/` _(to create)_ for extracted business logic).
- **Shared types** (entities, DTOs) go in `src/types.ts` _(to create)_.

## Rendering mode

API routes must export `const prerender = false` (`output: "server"` in astro.config.mjs).

## Auth flow

- `src/lib/supabase.ts` — creates a Supabase SSR client using `@supabase/ssr` with cookie-based sessions. Uses `astro:env/server` for `SUPABASE_URL` and `SUPABASE_KEY` (server-only secrets declared in astro.config.mjs `env.schema`).
- `src/middleware.ts` — runs on every request, resolves the current user, attaches to `context.locals.user`. Redirects unauthenticated users away from routes listed in `PROTECTED_ROUTES`.
- Endpoints, auth pages and the example protected page: see "Auth routes" in @README.md.

## Commands

Scripts: @package.json. Setup and Supabase: @README.md.

- `npm run lint:fix` / `npm run format` — autofix ESLint / Prettier.
- `npx astro sync && npx astro check` — typecheck (run in CI; no npm script).
- `npm test` — vitest (`tests/**/*.test.ts`); the cross-account isolation test needs local Supabase running (`npx supabase start`) with migrations applied (`npx supabase db reset`). Single file: `npx vitest run tests/isolation.test.ts`.
- `npm run smoke` — auth-flow smoke test (`scripts/smoke.mjs`) against a running server. Run after dependency upgrades.
- Pre-commit hooks (husky + lint-staged, see `lint-staged` in @package.json) autofix staged files.

## Environment

- Node 22.14.0 (`.nvmrc`). Local Supabase (`supabase start`) needs Docker and ~7 GB RAM; setup in @README.md.
- `context/{changes,archive,foundation}/` holds 10x workflow artifacts (PRD, tech stack, lessons); not app code.
- Cloudflare local dev: secrets go in `.dev.vars` (gitignored); Node uses `.env` (see `.env.example`).
- Deploy: `npx wrangler deploy` (requires Cloudflare account + `wrangler` auth).

## CI

See @.github/workflows/ci.yml (lint, `astro check`, build; isolation test + smoke against local Supabase; runs on `main`).

## Hard rules

### Production-access boundary (minimal permissions, human-on-irreversibles)

Both CLI and MCP can give the agent direct access to production. The lesson sets a default posture:

- **Tokens are scoped, not master keys.** On Cloudflare: an API token limited to Pages or Workers for one project, no DNS, no Workers Secrets for unrelated projects, no billing. AWS / GCP equivalent: scoped IAM role with `console-only-user` or read-only on production, full access on staging.
- **Tokens live in env vars, not in `.mcp.json` committed to the repo.** The agent picks them up via the MCP server or CLI's env-discovery, not via plaintext in conversation.
- **Destructive actions are human-only.** Drop a database, rotate a primary secret, delete a project — those are panel-by-hand operations, even if the agent suggests them. Manual click costs 30 seconds; cleanup after an automated mistake costs hours.

This is the MVP posture. As the project matures, the natural evolution is staging gets full agent access, production becomes read-only — covered in later modules.

### Archive is immutable

Skills must not write to `context/archive/`. Archived changes are immutable; if a resolved target path starts with `context/archive/`, abort with: "This change is archived. Open a new change with `/10x-new` instead."

<!-- BEGIN @przeprogramowani/10x-cli -->

## 10xDevs AI Toolkit - Module 3, Lesson 3 (10xDevs 4.0 Hooks)

Treat a hook as a **quality gate the harness runs for the agent**, not a script you hope the agent notices. Hooks run outside the model, so they survive context compaction and forgotten instructions — but only a hook whose signal actually reaches the agent closes the loop:

```
test-plan.md "Quality Gates" -> pick the moment per gate -> /10x-configure-hook -> prove with sample JSON -> watch the agent fix a deliberate error
```

### Task Router - Where to start

| Skill | Use it when |
| --- | --- |
| `/10x-configure-hook` | Turning the gates from `context/foundation/test-plan.md` into agent hooks, fixing hooks that fire but the agent never reacts to, or auditing an existing hook config. It detects the harness from the repo and carries dated per-harness references. |
| `/10x-test-plan --status` | Read the current gates and rollout state. Changing which gates exist belongs to Lesson 1, not here. |
| `/10x-new` -> `/10x-research` -> `/10x-plan` -> `/10x-implement` | A hook surfaced a failure the agent cannot fix with a trivial correction (wrong business logic, flaky integration). Open a change instead of looping the hook. |

### Hook lifecycle

1. **Trigger** — an event in the harness: a tool finished editing a file, the agent is about to end its turn.
2. **Matcher** — narrows which tool calls or files the hook reacts to. Not every harness honours matchers the same way.
3. **Handler** — usually a shell command or script that reads the event payload as JSON on stdin.
4. **Signal** — what the hook returns. The exit code, stderr, stdout and JSON fields mean different things in different harnesses, and only one channel per event actually reaches the agent. **The signal channel differs per harness — check the skill's references before writing or reviewing a hook.**

A hook that runs but sends its message down the wrong channel is the most common failure: the user sees "hook error", the agent sees nothing and keeps going.

### Moments and layers

The slower the check, the rarer the moment:

| Moment | Typical checks | Reaches the agent? |
| --- | --- | --- |
| Per edit | Lint/format of **the edited file only**; related tests if they are fast | Yes, mid-work |
| End of turn (Stop or its equivalent) | Lint + tests for every file changed this turn, whole-project typecheck | Yes, before the agent hands back |
| Pre-commit (git) | Lint + tests on staged files; catches edits made without the agent | No — blocks the commit |
| Pre-push (git) | Heavier suites, e2e that run locally | No — blocks the push |
| CI | Integration, shared state, infrastructure you do not have locally | No — PR feedback |

Local layers do not replace CI; each one saves a CI round-trip. Start with one per-edit lint hook and one end-of-turn typecheck, then add layers when you see what escapes.

### Contract

- Read the gates from the "Quality Gates" section of `context/foundation/test-plan.md` (by title, not section number). A gate the plan explicitly defers stays deferred unless the user overrides it — quote the deferral when you ask.
- Per-edit hooks check only the file that was edited. Never run `--fix` or a linter over the whole project on every edit.
- End-of-turn hooks that can send the agent back must stop after one retry (the harness's "already continued" flag or equivalent), so an unfixable error does not loop.
- Per-edit hooks only see the harness's edit tools; a file rewritten through a shell command skips them. The end-of-turn hook re-checks every file changed this turn (`git diff`), so it is the net for those edits.
- Timeouts are usually in **seconds**. Check the unit before copying a number.
- Prove every hook before trusting it: run the script with a sample payload on a deliberately broken file and on a clean one, then revert the error.
- Never overwrite existing hook config silently. Audit it, name the defects, merge, and show the diff.

### Lesson boundaries

- Do not change the risk strategy or the gate definitions — that is Lesson 1 (`/10x-test-plan`).
- Do not write new tests here — hooks only run the tests Lesson 2 produced.
- Do not write E2E scenarios or browser verification — that is Lesson 4.
- Do not author CI pipelines or install git-hook managers unasked; recommend pre-commit/pre-push gates, let the user decide.

<!-- END @przeprogramowani/10x-cli -->
