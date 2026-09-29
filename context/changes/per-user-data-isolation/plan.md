# Per-user data & image isolation (F-01) Implementation Plan

## Overview

Establish the ownership pattern every DoodleFam table and image file will follow: each record and each file belongs to exactly one user and is reachable only by that user, enforced by Postgres RLS and Supabase Storage policies. Prove it with an automated cross-account test (vitest) that runs in CI. This is roadmap item F-01 (issue #1); it unlocks S-01 (characters + reference images), S-02 and S-04 (scenes).

## Current State Analysis

- No `supabase/migrations/` directory, no domain tables, no storage buckets. README states "No database tables or migrations are required" (`README.md`, Supabase Configuration section).
- The app talks to Supabase only through `createClient()` in `src/lib/supabase.ts:5-21`, which uses the **anon key + user session cookie**. Every app query therefore runs as `authenticated` (or `anon`) and is subject to RLS — there is no `service_role` usage anywhere. RLS is the correct and sufficient enforcement point.
- Auth is present: `src/middleware.ts` resolves `context.locals.user` and guards `PROTECTED_ROUTES`.
- Tests: none except `scripts/smoke.mjs` (HTTP auth-flow script). No test framework installed.
- CI smoke job (`.github/workflows/ci.yml`) starts local Supabase with `-x studio,imgproxy,mailpit,edge-runtime,logflare,vector,realtime,storage-api,postgres-meta,supavisor` — **storage is currently disabled in CI**.
- Local Supabase has email confirmation disabled (`supabase/config.toml` `[auth.email] enable_confirmations = false`), so `signUp` returns a session immediately — test accounts can be created without email.
- `.env.example` referenced in CLAUDE.md/README does not exist; `.env` is gitignored.
- No `context/foundation/lessons.md` and no `docs/reference/contract-surfaces.md` yet.

## Desired End State

- One migration creates:
  - `public.isolation_probe` — a test-only table built exactly on the ownership pattern (`owner_id` + per-operation RLS for `authenticated`).
  - A private Storage bucket `images` with per-operation policies that only allow access to objects whose first path segment equals the caller's user id.
- `npm test` (vitest) runs `tests/isolation.test.ts`, which creates two fresh accounts against **local** Supabase and proves: owner can read/write its own row and file (positive control); the other account and an anonymous client cannot read, list, update, overwrite, or delete them, and cannot insert a row claiming someone else's ownership.
- CI smoke job runs local Supabase **with** storage and executes `npm test`.
- The pattern is documented as a convention (CLAUDE.md) and a registry of load-bearing names (`docs/reference/contract-surfaces.md`), so S-01/S-02 copy it.
- The migration is applied to production Supabase by a human via `npx supabase db push`.

Verify: `npx supabase db reset && npm test` green locally; CI green on the PR; production dashboard shows the table (RLS on, 4 policies) and the private `images` bucket (4 policies).

### Key Discoveries:

- `src/lib/supabase.ts:9` — anon key + cookie session → RLS applies to all app traffic; no code change needed in the app layer for isolation.
- `.github/workflows/ci.yml` smoke job excludes `storage-api` — must be removed or the storage half of the test cannot run in CI.
- `supabase/config.toml` `enable_confirmations = false` — test can sign up users directly.
- `supabase/config.toml` `[storage] file_size_limit = "50MiB"` global; bucket-level size limit is left to S-01 (its open unknown).
- `eslint.config.js` uses type-checked rules with `projectService`; `tsconfig.json` includes `**/*`, so `tests/*.ts` and `vitest.config.ts` are linted/type-checked automatically.

## What We're NOT Doing

- No `characters` / `scenes` tables and no domain endpoints or UI — those are S-01/S-02.
- No app-side storage helper (`src/lib/...`) for building paths — S-01 creates it when it has the first consumer; the convention is documented now.
- No bucket-level file size limit — reference-image size is S-01's open question.
- No signed-URL / image display flow — S-01.
- No automated `db push` from CI and no running the isolation test against production (the test refuses non-local URLs).
- No `supabase gen types` / generated DB types.
- No dropping of `isolation_probe` — it stays until real tables are covered by the test (future cleanup, not this change).

## Implementation Approach

Enforce isolation in the database, not in application code: the app already uses the user's JWT for every call, so RLS + Storage policies cover every current and future query path. Keep the pattern minimal and copyable: an `owner_id uuid not null default auth.uid()` column referencing `auth.users` with cascade delete, RLS enabled, and one policy per operation for the `authenticated` role (no policies for `anon` ⇒ denied). Storage uses a single private bucket with a `<user_id>/<kind>/<file>` path convention checked by `storage.foldername(name)[1]`. The test talks to Supabase directly with `@supabase/supabase-js` as two real users, which exercises exactly the enforcement layer the app relies on.

## Critical Implementation Details

- **Positive controls are mandatory.** Every "B cannot see X" assertion must be paired with "A can see X" in the same test run; otherwise a broken insert/upload makes the negative checks pass vacuously.
- **RLS denies silently on update/delete/select.** B's `update`/`delete` on A's row returns no error and zero rows — assert on the returned rows (`.select()`) and then re-read as A to prove the row is unchanged. Only `insert` with a foreign `owner_id` returns an error (Postgres `42501`). Storage `remove` of a foreign object likewise "succeeds" with an empty result — verify via A's subsequent download.
- **Local-only guard.** The test creates accounts; it must throw before doing anything if `SUPABASE_URL` is not `127.0.0.1`/`localhost`.

## Phase 1: Ownership migration (probe table + private images bucket)

### Overview

Create the migration that defines the pattern for tables and for image storage.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/<YYYYMMDDHHmmss>_per_user_isolation.sql` (timestamp at implementation time, per CLAUDE.md naming)

**Intent**: Create the test-only probe table following the ownership pattern, and a private `images` bucket with owner-scoped storage policies. This is the template S-01/S-02 will copy for `characters`/`scenes`.

**Contract**:
- Table `public.isolation_probe`: `id uuid pk default gen_random_uuid()`, `owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade`, `note text`, `created_at timestamptz not null default now()`; index on `owner_id`; header comment stating it is test-only and exists to verify the pattern.
- `alter table ... enable row level security`; four policies (`select`, `insert`, `update`, `delete`) `to authenticated`, each keyed on `(select auth.uid()) = owner_id` (`update` has both `using` and `with check`). No `anon` policies.
- Bucket: `insert into storage.buckets (id, name, public, allowed_mime_types) values ('images', 'images', false, array['image/png','image/jpeg','image/webp'])`.
- Four policies on `storage.objects` (`select`, `insert`, `update`, `delete`) `to authenticated`, all scoped to `bucket_id = 'images'` and first folder = caller:

```sql
-- storage path convention: <user_id>/<kind>/<file>, e.g. <uid>/references/abc.png
using (
  bucket_id = 'images'
  and (storage.foldername(name))[1] = (select auth.uid())::text
)
```

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly on a fresh local DB: `npx supabase db reset`
- Lint passes: `npm run lint`

#### Manual Verification:

- Local Studio shows `isolation_probe` with RLS enabled and 4 policies, and a private `images` bucket with 4 policies on `storage.objects` (Studio: `http://localhost:54323`)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Cross-account isolation test, CI and pattern docs

### Overview

Install vitest, write the two-account isolation test, run it in CI with storage enabled, and document the pattern.

### Changes Required:

#### 1. Vitest setup

**File**: `package.json`, `vitest.config.ts`

**Intent**: Add vitest as the project's test framework with a `test` script; make `SUPABASE_URL`/`SUPABASE_KEY` from `.env` available to tests (vitest only exposes `VITE_`-prefixed vars by default).

**Contract**: `npm i -D vitest`; script `"test": "vitest run"`. `vitest.config.ts` uses `loadEnv(mode, process.cwd(), "")` from `vite` to populate `test.env`, `test.environment: "node"`, `test.include: ["tests/**/*.test.ts"]`. It must not import the Astro config (tests don't use `astro:env`).

#### 2. Isolation test

**File**: `tests/isolation.test.ts`

**Intent**: Prove cross-account isolation for both the table and the bucket against local Supabase, with positive controls.

**Contract**:
- Guard: throw if `SUPABASE_URL`/`SUPABASE_KEY` missing or URL host is not `127.0.0.1`/`localhost`.
- Setup: two `createClient` instances (`auth.persistSession: false`) signed up with unique emails (`isolation-a-<ts>@example.com`, `...-b-...`), plus an anonymous client. A inserts a probe row and uploads a tiny PNG to `<A.id>/references/probe.png`.
- Table cases: A reads its row (positive); B `select` by id → `[]`; B `update ... .select()` → `[]` and A re-reads unchanged `note`; B `delete ... .select()` → `[]` and A still reads it; B `insert` with `owner_id = A.id` → error code `42501`; anon `select` → `[]`.
- Storage cases: A downloads its object (positive); B download → error; B `list("<A.id>/references")` → empty; B upload (with `upsert: true`) to A's path → error; B `remove([A's path])` → A can still download; anon download → error; B upload to `<A.id>/...` rejected but B upload to `<B.id>/references/probe.png` succeeds (positive control for B).

#### 3. CI

**File**: `.github/workflows/ci.yml`

**Intent**: Run the isolation test in the smoke job against local Supabase with storage enabled.

**Contract**: remove `storage-api` from the `supabase start -x ...` list; add a step `npm test` after "Configure secrets for build and preview" (so `.env` exists) and before the build/preview steps.

#### 4. Pattern documentation

**Files**: `CLAUDE.md`, `docs/reference/contract-surfaces.md` (new), `README.md`

**Intent**: Make the pattern the default for S-01+ and record the load-bearing names.

**Contract**:
- `CLAUDE.md` Key conventions: add a "Per-user data isolation" bullet — every user-owned table has `owner_id uuid not null default auth.uid() references auth.users on delete cascade` + RLS with one policy per operation for `authenticated` (template: the F-01 migration); every user file goes to bucket `images` under `<user_id>/<kind>/<file>`; never use a `service_role` key in app code; every new owned table/file kind gets cases in `tests/isolation.test.ts`. Replace the "No test framework" Commands bullet with `npm test` (vitest, needs local Supabase running).
- `docs/reference/contract-surfaces.md`: entries for bucket `images` (private, path `<user_id>/<kind>/<file>`, kinds `references`, `scenes`), the `owner_id` column contract, and `isolation_probe` (test-only).
- `README.md`: replace "No database tables or migrations are required…" with migrations + `npx supabase db reset`, and add `npm test` to Available Scripts.

### Success Criteria:

#### Automated Verification:

- Isolation test passes against local Supabase: `npx supabase db reset && npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Build passes: `npm run build`
- Existing auth smoke test still passes: `npm run smoke` (against `npm run preview`)

#### Manual Verification:

- Temporarily break one policy locally, run `npm test`, confirm it fails, then revert (e.g. set the `isolation_probe` `select` policy to `using (true)`; proves the test detects a leak)
- CI run on the PR/branch is green, including the `npm test` step in the smoke job

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Production rollout

### Overview

Apply the migration to production Supabase. Human-run per the production-access boundary in CLAUDE.md; the agent only prepares the commands.

### Changes Required:

#### 1. Apply migration to production

**File**: none (operational step)

**Intent**: Bring production schema in line with the repo so S-01 can build on it.

**Contract**: Human runs `npx supabase link --project-ref <ref>` (if not linked yet), then `npx supabase db push` and reviews the listed migration before confirming. The isolation test is **not** run against production (it refuses non-local URLs).

### Success Criteria:

#### Manual Verification:

- `npx supabase db push` applied `<timestamp>_per_user_isolation.sql` to production without errors
- Production dashboard shows `isolation_probe` with RLS enabled + 4 policies and a private `images` bucket with 4 storage policies
- Production auth still works: `BASE_URL=<worker-url> npm run smoke` passes

**Implementation Note**: This phase is entirely manual; confirm each step before marking it done.

---

## Testing Strategy

### Unit Tests:

- None — the behaviour under test lives in the database.

### Integration Tests:

- `tests/isolation.test.ts`: two real accounts + anon client against local Supabase, covering select/insert/update/delete on the table and download/list/upload/overwrite/remove on the bucket, each negative case paired with a positive control.

### Manual Testing Steps:

1. `npx supabase db reset`, check Studio for table/bucket/policies.
2. `npm test` green; break a policy, `npm test` red; revert.
3. After `db push`, check the production dashboard and run the smoke test against the Worker.

## Performance Considerations

- `owner_id` index keeps RLS-filtered queries cheap; `(select auth.uid())` form lets Postgres evaluate the uid once per statement instead of per row.

## Migration Notes

- Additive only (new table, new bucket, new policies) — safe to apply ahead of code. Rollback, if ever needed, is a new forward migration dropping the policies/table/bucket; Supabase migrations do not roll back with `wrangler rollback`.
- The CI and local DB get the migration automatically via `supabase start` / `supabase db reset`; production only via the human `db push` in Phase 3.

## References

- Roadmap item: `context/foundation/roadmap.md` (F-01, issue #1)
- PRD: `context/foundation/prd.md` (NFR isolation, Guardrails, Access Control)
- Supabase client: `src/lib/supabase.ts:5-21`
- Middleware: `src/middleware.ts`
- Existing test style: `scripts/smoke.mjs`
- CI: `.github/workflows/ci.yml` (smoke job)

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Ownership migration (probe table + private images bucket)

#### Automated

- [x] 1.1 Migration applies cleanly on a fresh local DB: `npx supabase db reset` — cff9137
- [x] 1.2 Lint passes: `npm run lint` — cff9137

#### Manual

- [x] 1.3 Local Studio shows `isolation_probe` with RLS enabled and 4 policies, and a private `images` bucket with 4 policies on `storage.objects` (Studio: `http://localhost:54323`) — cff9137

### Phase 2: Cross-account isolation test, CI and pattern docs

#### Automated

- [x] 2.1 Isolation test passes against local Supabase: `npx supabase db reset && npm test` — 5c8d4b0
- [x] 2.2 Lint passes: `npm run lint` — 5c8d4b0
- [x] 2.3 Type check passes: `npx astro sync && npx astro check` — 5c8d4b0
- [x] 2.4 Build passes: `npm run build` — 5c8d4b0
- [x] 2.5 Existing auth smoke test still passes: `npm run smoke` (against `npm run preview`) — 5c8d4b0

#### Manual

- [x] 2.6 Temporarily break one policy locally, run `npm test`, confirm it fails, then revert (e.g. set the `isolation_probe` `select` policy to `using (true)`; proves the test detects a leak) — 5c8d4b0
- [x] 2.7 CI run on the PR/branch is green, including the `npm test` step in the smoke job — 5c8d4b0

### Phase 3: Production rollout

#### Manual

- [x] 3.1 `npx supabase db push` applied `<timestamp>_per_user_isolation.sql` to production without errors
- [x] 3.2 Production dashboard shows `isolation_probe` with RLS enabled + 4 policies and a private `images` bucket with 4 storage policies
- [x] 3.3 Production auth still works: `BASE_URL=<worker-url> npm run smoke` passes
