# Per-user data & image isolation (F-01) — Plan Brief

> Full plan: `context/changes/per-user-data-isolation/plan.md`

## What & Why

Set up one ownership pattern that every DoodleFam table and image file will follow: each record and file belongs to exactly one user and only that user can reach it. The PRD makes cross-account isolation a guardrail, and adding it after the fact tends to leave holes, so it comes before any character or scene data exists. An automated test in CI proves that a second account can't see the first account's data.

## Starting Point

Auth works (sign up, sign in, middleware), but there are no migrations, tables or storage buckets yet. The app reaches Supabase only with the anon key plus the user's session (`src/lib/supabase.ts`), so the database's row-level security (RLS) rules already apply to every query. The only test is the HTTP smoke script, and CI currently starts local Supabase with storage switched off.

## Desired End State

One migration adds a test-only `isolation_probe` table and a private `images` bucket, both locked to their owner by RLS and storage policies. `npm test` (vitest) signs up two fresh local accounts and shows that each can use its own row and file but can't read, list, change, overwrite or delete the other's. The same is true for a logged-out client. CI runs this test. The pattern is written down for S-01/S-02 to copy, and production has the migration after a human-run `db push`.

## Key Decisions Made

| Decision         | Choice                                                       | Why (1 sentence)                                                                                          |
| ---------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Test target      | Test-only `isolation_probe` table + real `images` bucket     | Proves the table pattern end to end without making S-01's data-model decisions early.                     |
| Test runner      | vitest (`npm test`, `tests/isolation.test.ts`)               | A real framework that S-01 and later changes can grow into, rather than another hand-rolled script.       |
| Production       | Human runs `npx supabase db push` (Phase 3)                  | Follows the CLAUDE.md rule that a human applies production changes; CI never gets production DB access.  |
| Storage layout   | One private bucket `images`, path `<user_id>/<kind>/<file>`  | One set of policies covers reference images and scene images.                                             |
| Where enforced   | RLS and storage policies only, no app-side filtering         | Every app call already runs as the user, so database rules cover every current and future code path.      |
| Anon access      | No `anon` policies, so it's denied                           | Nothing in the MVP is public (PRD non-goal: no public sharing).                                            |
| Bucket limits    | Image MIME types only; no size limit on the bucket           | Reference-image size is still an open question for S-01.                                                  |

## Scope

**In scope:**

- Migration: `isolation_probe` (owner_id + 4 per-operation RLS policies) and a private `images` bucket with 4 owner-scoped storage policies
- vitest setup and a two-account isolation test with positive controls
- CI: turn on storage in the smoke job and run `npm test`
- Docs: data-isolation convention in CLAUDE.md, `docs/reference/contract-surfaces.md`, README updates
- Applying the migration to production (human-run)

**Out of scope:**

- `characters` and `scenes` tables, endpoints, UI (S-01/S-02)
- App-side storage path helper, signed URLs, bucket size limit (S-01)
- Automated `db push` from CI; running the isolation test against production
- Generated DB types; dropping the probe table

## Architecture / Approach

Isolation is enforced in Postgres. User-owned tables carry `owner_id uuid not null default auth.uid() references auth.users on delete cascade`, have RLS enabled, and have one policy per operation for the `authenticated` role, keyed on `(select auth.uid()) = owner_id`. Storage objects in the `images` bucket are allowed only when the first folder of the path equals `auth.uid()`. The test signs in as real users with `@supabase/supabase-js`, so it checks the same rules the app relies on.

## Phases at a Glance

| Phase                                   | What it delivers                                              | Key risk                                                                        |
| --------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1. Ownership migration                  | Probe table + private bucket + policies, applied locally      | Wrong storage policy expression (folder check)                                  |
| 2. Isolation test, CI, docs             | `npm test` proving isolation locally and in CI; pattern docs  | Test passes without checking anything (mitigated by positive controls and a deliberately broken policy) |
| 3. Production rollout                   | Migration on production via human `db push`                   | Forgotten step; production drifts from the repo                                 |

**Prerequisites:** Docker + local Supabase (`npx supabase start`), `.env` with the local `SUPABASE_URL`/`SUPABASE_KEY`; a Supabase CLI login/link to the production project for Phase 3.
**Estimated effort:** ~1–2 sessions across 3 phases (Phase 3 takes minutes).

## Open Risks & Assumptions

- RLS silently returns zero rows for a denied update or delete, so the test must check returned rows and re-read as the owner, not rely on errors.
- The vitest version must work with the Vite version Astro 7 ships; if the peer range conflicts, pin a compatible vitest.
- `isolation_probe` stays in production until real tables are covered by the test. Removing it is a later cleanup.

## Success Criteria (Summary)

- A second account, and a logged-out client, can't read, list, change or delete the first account's rows or images. The automated test proves this and fails when a policy is broken.
- CI runs the isolation test on every push/PR to `main`.
- Production has the bucket and policies, ready for S-01 to store characters and reference images.
