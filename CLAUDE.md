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

`.github/workflows/ai-review.yml` ("AI Code Review") runs the code reviewer on PRs to `main` through the composite action `.github/actions/ai-reviewer/`. It posts one sticky comment (marker `<!-- ai-cr -->`, updated on every push) and one label, `ai-cr:passed` or `ai-cr:failed`.

- Needs the repository secret `CLAUDE_CODE_OAUTH_TOKEN`, which the human creates with `claude setup-token`. Never add `ANTHROPIC_API_KEY` to the workflow: the SDK would prefer it.
- Re-run: add the label `ai-cr:review` (the action removes it), or run the workflow manually with `pr-number`.
- Informational, not blocking: the job is red only when the review could not run, not on a `fail` verdict.
- Fork PRs are skipped (no secrets). Trigger on `pull_request` only, never `pull_request_target`; PR title and body reach scripts only via `env:`.

## Deploy

`.github/workflows/deploy.yml` ("Deploy") deploys production after every green `CI` run of a push to `main` (`workflow_run`), checking out the exact commit CI verified. One job, queued in the `production` concurrency group (never cancelled mid-run): `npm run build` → `supabase db push --db-url` with `--dry-run` (logged), then for real → record the live Worker version (`wrangler deployments status --json`) → `wrangler deploy` → `npm run health-check` against `PRODUCTION_URL` → on a failed health check, `wrangler rollback <recorded version> --yes` and the job ends red.

- Environment `production` secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SUPABASE_DB_URL` (session pooler URI with the DB password, percent-encoded; IPv4), `SUPABASE_URL`, `SUPABASE_KEY`. Variable: `PRODUCTION_URL`. Secrets reach scripts only via `env:`.
- `npm run health-check` (`scripts/health-check.mjs`) is read-only: `/` and `/auth/signin` return 200, `/dashboard` redirects to `/auth/signin`. Retries `HEALTH_RETRIES` times (default 5, 5 s apart).
- **Migrations must be backward-compatible with the previous release, because rollback reverts only code.** Migrations run before the deploy and are never rolled back automatically.
- Rollback drill: run the workflow manually with `rollback-drill: true`. The health check then also requires `/__rollback-drill` (a missing page), fails, and the job rolls back to the version that was live before.
- **Accepted-risk exception** to the Production-access boundary below (owner decision 2026-12-29, see `context/changes/prod-deploy/plan.md`, "Accepted risk"): the deploy job holds the production database URL (with password) and applies migrations, destructive ones included, without a human step. The credential is scoped to this one project; no account-wide Supabase token is used (switched to `--db-url` on 2026-12-30). Mitigations: the secrets live only in the `production` Environment, used only by this job on `main`; the dry run is logged before the push; the backward-compatibility rule above. Do not extend this exception to other jobs or tokens.

## Hard rules

### Production-access boundary (minimal permissions, human-on-irreversibles)

Both CLI and MCP can give the agent direct access to production. The lesson sets a default posture:

- **Tokens are scoped, not master keys.** On Cloudflare: an API token limited to Pages or Workers for one project, no DNS, no Workers Secrets for unrelated projects, no billing. AWS / GCP equivalent: scoped IAM role with `console-only-user` or read-only on production, full access on staging.
- **Tokens live in env vars, not in `.mcp.json` committed to the repo.** The agent picks them up via the MCP server or CLI's env-discovery, not via plaintext in conversation.
- **Destructive actions are human-only.** Drop a database, rotate a primary secret, delete a project — those are panel-by-hand operations, even if the agent suggests them. Manual click costs 30 seconds; cleanup after an automated mistake costs hours.

This is the MVP posture. As the project matures, the natural evolution is staging gets full agent access, production becomes read-only — covered in later modules.

### Archive is immutable

Skills must not write to `context/archive/`. Archived changes are immutable; if a resolved target path starts with `context/archive/`, abort with: "This change is archived. Open a new change with `/10x-new` instead."

### E2E tests (Playwright)

Write and fix E2E tests with `/10x-e2e` (the one-time setup, `/10x-e2e-setup`, is done; see `context/foundation/test-stack.md`). These rules hold even without the skill:

- **Locators:** `getByRole` / `getByLabel` / `getByText` first; `getByTestId` only when accessibility attributes are ambiguous. Never CSS selectors, XPath, or DOM structure.
- **Never `page.waitForTimeout()`.** Wait for state: `toBeVisible()`, `waitForURL()`, `waitForResponse()`.
- **Test independence + cleanup.** Each test runs standalone — its own setup, action, assertion, and cleanup; unique ids (timestamp suffix) so parallel runs and re-runs don't collide.
- **A red test is a signal, not a chore.** A changed selector → update the locator in a reviewed diff. A changed business behavior → the test caught a bug; never edit the assertion to match it.

### Code reviewer package

`packages/code-reviewer/` is a standalone package (own `package.json`, `tsconfig.json`; excluded from the app's tsconfig) built on the **Claude Agent SDK**, not the AI SDK — where the lesson block below says AI SDK / `ai@7`, the project choice is `@anthropic-ai/claude-agent-sdk`. Its zod schema (`src/review-schema.ts`) is the contract for the CI gate and evals. CI calls `npm run ci` (`src/ci.ts`; env contract in the package README) from `.github/actions/ai-reviewer/action.yml`; the package itself never talks to GitHub.

<!-- BEGIN @przeprogramowani/10x-cli -->

## 10xDevs AI Toolkit - Module 5, Lesson 2 (Team Agent with SDKs)

Build a minimal code-review agent: diff in, structured JSON verdict out. The schema and system prompt are the contract everything later (CI gate, evals) depends on.

```
review schema + system prompt -> review.ts (ready-made agent SDK or AI SDK ToolLoopAgent) -> git diff | npx tsx review.ts
```

### Task Router - Where to start

| Skill / prompt / template | Use it when |
| --- | --- |
| `m5l2-review-schema.ts.template` (config templates) | Starting the reviewer. Copy it into your reviewer package: six scored criteria (1-10), verdict and summary as a zod schema plus the system prompt. |
| `m5l2-agent` (prompts) | Setting up the AI SDK entry point and then planning a modular `ToolLoopAgent` reviewer with `/10x-plan`. |
| `/10x-plan` -> `/10x-implement` | Turning the single-file reviewer into reusable modules. |

### Hard rules

- **The schema is the contract.** Change criteria, verdict values or field names in the schema first, then in prompts, gates and evals.
- **Pin major versions.** The lesson code targets AI SDK 7 (`ai@7`, `@openrouter/ai-sdk-provider@3`) and Node 22+.
- **Track cost per run.** Log usage from every review and set a hard budget cap before the agent runs unattended.

<!-- END @przeprogramowani/10x-cli -->
