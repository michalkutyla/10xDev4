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

## 10xDevs AI Toolkit - Module 2, Lesson 4

Prepare for a harder implementation stream with the **research-backed planning chain**:

```
internal research (/10x-research) + external research (exa.ai, Context7) -> /10x-plan -> /10x-implement -> success
```

The lesson focus is distinguishing internal from external research and using evidence to back planning decisions.

### Task Router - Where to start

| Skill | Use it when |
| --- | --- |
| **Internal research (lesson focus)** | |
| `/10x-research <change-id>` | You need evidence from the existing codebase — patterns, conventions, integration points, or existing implementations. Runs parallel sub-agents over the repo and writes structured findings to `research.md`. |
| **External research (lesson focus)** | |
| exa.ai | You need AI-native web search for library comparisons, best practices, or ecosystem context that the codebase cannot answer. |
| Context7 (`resolve-library-id` → `get-library-docs`) | You need live, current documentation for a specific library or framework. Resolves a library ID first, then fetches relevant doc pages. |
| **Framing spare wheel** | |
| `/10x-frame <change-id>` | The plan won't converge, the plan doesn't deliver expected results, or persistent drift keeps breaking the implementation. Use as an escape hatch on a separate problem (demonstrated on Space Explorers example), not as pre-research ritual. |
| **Planning and execution** | |
| `/10x-plan <change-id>` / `/10x-implement <change-id> phase <n>` | Use the same planning and execution chain from Lesson 2, now with upstream research evidence feeding the plan. |

### Research discipline

- Internal research (`/10x-research`) answers "what does our codebase already do?" — patterns, schemas, conventions, integration points.
- External research (exa.ai, Context7) answers "what should we do?" — library capabilities, API docs, ecosystem best practices.
- Combine both as evidence-backed input to `/10x-plan`. A plan without research evidence on a non-trivial stream is a guess.
- Agent-friendly docs (`llms.txt`, markdown-for-agents, `/md` endpoints) are a quality signal for library selection — libraries that publish agent-readable docs integrate faster.

### `/10x-frame` as spare wheel

Three triggers for reaching for `/10x-frame`:
1. The plan won't converge — research keeps opening more questions instead of narrowing to a contract.
2. The plan doesn't deliver — implementation repeatedly fails to meet success criteria.
3. Persistent drift — the implementation keeps diverging from the plan in ways that suggest the problem was mis-framed.

Demonstrated on a Space Explorers example, not the SRS path. It is an escape hatch, not a mandatory step.

### Paths used by this lesson

- `context/changes/<change-id>/research.md` - internal research output
- `context/changes/<change-id>/frame.md` - framing output when needed
- `context/changes/<change-id>/plan.md` - evidence-backed implementation contract
- `context/foundation/lessons.md` - recurring rules and pitfalls

Skills must not write to `context/archive/`. Archived changes are immutable; if a resolved target path starts with `context/archive/`, abort with: "This change is archived. Open a new change with `/10x-new` instead."

<!-- END @przeprogramowani/10x-cli -->
