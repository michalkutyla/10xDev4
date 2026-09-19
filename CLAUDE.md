# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Key conventions

Paths marked _(to create)_ do not exist yet; create them on first use.

- **Astro components** for static content/layout; **React components** only when interactivity is needed.
- **Tailwind class merging**: use the `cn()` helper from `@/lib/utils` (clsx + tailwind-merge) for conditional/merged class names. Do not concatenate class strings manually.
- **shadcn/ui**: components live in `src/components/ui/`, "new-york" style variant. Install new ones with `npx shadcn@latest add [name]`.
- **API routes**: use uppercase `GET`, `POST` exports; validate input with zod (not installed yet — `npm i zod`).
- **Supabase migrations**: `supabase/migrations/` _(to create)_ using naming format `YYYYMMDDHHmmss_short_description.sql`. Always enable RLS on new tables with granular per-operation, per-role policies.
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
- No test framework: the only test is the smoke test, so there is no single-test command.
- `npm run smoke` — auth-flow smoke test (`scripts/smoke.mjs`) against a running server. Run after dependency upgrades.
- Pre-commit hooks (husky + lint-staged, see `lint-staged` in @package.json) autofix staged files.

## Environment

- Node 22.14.0 (`.nvmrc`). Local Supabase (`supabase start`) needs Docker and ~7 GB RAM; setup in @README.md.
- `context/{changes,archive,foundation}/` holds 10x workflow artifacts (PRD, tech stack, lessons); not app code.
- Cloudflare local dev: secrets go in `.dev.vars` (gitignored); Node uses `.env` (see `.env.example`).
- Deploy: `npx wrangler deploy` (requires Cloudflare account + `wrangler` auth).

## CI

See @.github/workflows/ci.yml (lint, `astro check`, build, smoke against local Supabase; runs on `main`).
