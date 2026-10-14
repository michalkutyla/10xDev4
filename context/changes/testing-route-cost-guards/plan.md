# Route Cost and Outcome Guards (Test Phase 1) Implementation Plan

## Overview

Add route-level integration tests for `POST /api/scenes` that run against local Supabase. Each test uses a real user session and stubs OpenRouter only at the `fetch` edge. Together they prove:
- the per-request (3) and daily (60 / 24 h) attempt budgets hold through the real route;
- exhaustion never saves or returns an image;
- concurrent requests stay within the accepted overshoot bound.

The phase also fixes the stale-image UI defect found in research and fills in the test-plan cookbook. This is rollout Phase 1 of `context/foundation/test-plan.md` (risks #1, #2, #4).

## Current State Analysis

- The route (`src/pages/api/scenes/index.ts:68-139`) has no budget logic of its own. It calls `generateSceneForCharacter` (`src/lib/services/scenes.ts:143`), which runs `runVerifiedGeneration` (`src/lib/services/sceneAttempts.ts:82-201`) with the real `supabaseAttemptStore` (`scenes.ts:95-135`). The daily count in that store is scoped to the user by RLS alone (no `owner_id` filter, `scenes.ts:97-106`).
- Existing coverage:
  - Loop unit tests with an in-memory store (`tests/scene-attempts.test.ts`).
  - Cross-account and tamper cases for `scene_attempts`, including delete and backdating `created_at` (`tests/isolation.test.ts:336-442`).
  - No route-level tests.
- The Vitest config is standalone (`vitest.config.ts`) and resolves neither the `@/` alias nor the `astro:env/server` virtual module. The route imports both (`index.ts:4,7-11`; `src/lib/supabase.ts:3`).
- Supabase-js resolves the global `fetch` at call time (`node_modules/@supabase/supabase-js/dist/index.mjs:261-264`), so a provider stub must forward non-OpenRouter URLs to the real `fetch`.
- UI defect: `SceneGenerator.tsx:95-99` never clears an earlier `scene` on a failed submit, and the figure renders on `scene && !pending` (`:222`).

## Desired End State

- `npm test` (with local Supabase running) includes `tests/scenes-route.test.ts`. It calls the real exported `POST` with a cookie-based session and proves every behavior listed in Phases 1–3. It runs unchanged in the CI `smoke` job.
- After a failed generation, the `/scenes` page shows only the failure message, never a previous image.
- Test-plan §6.2 describes how to add a route-level integration test, and §6.6 has the Phase 1 note.

### Key Discoveries:

- Budget checks happen per round, before the attempt row is inserted and before the paid call (`sceneAttempts.ts:124-132`). The 3-attempt cap is the loop bound (`sceneAttempts.ts:120`).
- A provider rate limit also maps to HTTP 429 (`index.ts:24-28`). Tests must assert `error.kind`.
- The upload path is `<uid>/scenes/<sceneId>.<ext>` (`scenes.ts:216`). The service returns before upload and insert when the loop fails (`scenes.ts:191-199`).
- `scene_attempts` revokes only update and delete (`supabase/migrations/20261011055613_scene_attempts.sql:90-93`). The user's session can therefore insert rows with an explicit `created_at` for fixtures, with no service role.
- Fetch-stub and judge-completion helpers to reuse: `tests/ai-services.test.ts:16-51`. Sign-up and local-only guard pattern: `tests/isolation.test.ts:16-26,50-59`.
- Accepted race: no concurrency lock (`context/archive/2026-10-10-judge-verified-scene/plan.md:44`; review F3 skipped).

## What We're NOT Doing

- No atomic daily cap (trigger or advisory lock). The race stays accepted; Phase 3 tests the accepted bound, not "≤ 60" (decided after research).
- No route-level repeat of the delete, backdate or owner-change cases. `tests/isolation.test.ts:420-441` already attempts those writes.
- No React component-test setup (jsdom, Testing Library). The stale-image fix is checked manually now, and its automated assertion lands in the test-plan Phase 4 e2e.
- No changes to route, service or loop logic, and no changes to the CI workflow (the `smoke` job already runs `npm test` against local Supabase).
- No live provider calls, and no judge-quality testing (that is Phase 2 of the test plan).
- No middleware testing. `locals.user` is set directly, because the route only reads its nullness and `id`.

## Implementation Approach

Build the harness first and prove it with a positive control (an accepted scene really writes a row and a file). Only then add the negative assertions ("no row", "no file", "zero calls"), so a broken setup cannot make them pass vacuously. Every test uses fresh accounts, because attempt rows cannot be deleted by design. Fixture rows are seeded through the user's own session. The OpenRouter stub records each call by endpoint (`POST /images` = generate, `POST /chat/completions` = judge) and is the single source of truth for "provider calls".

## Critical Implementation Details

- **Timing & lifecycle:** capture `globalThis.fetch` before `vi.stubGlobal("fetch", …)` and forward every non-`https://openrouter.ai/` URL to it. Otherwise every Supabase call (auth, PostgREST, storage) hits the stub. Restore with `vi.unstubAllGlobals()` in `afterEach`.
- **Session seam:** use `@supabase/ssr` `createServerClient` with an in-memory cookie jar (`getAll` returns the jar, `setAll` replaces it). Sign up or sign in through it, then serialise the jar as the request's `Cookie` header, so `src/lib/supabase.ts` runs unmodified. If the SSR cookie encoding proves brittle (chunking, base64 prefix) and cannot be fixed within the harness, fall back to `vi.mock("@/lib/supabase")` returning a signed-in supabase-js client. Never mock `@/lib/services/*`. Record the switch in the phase notes.
- **Alias form:** match `astro:env/server` exactly with a regex alias (`/^astro:env\/server$/`) pointing at a test module. That module reads `SUPABASE_URL` and `SUPABASE_KEY` from `process.env` (already loaded by `loadEnv` in `vitest.config.ts`) and exports a dummy `OPENROUTER_API_KEY`, so the route's 503 guard (`index.ts:91`) passes.

## Phase 1: Route test harness + positive control

### Overview

Make the route importable from Vitest, build the shared harness, and prove it end to end with one accepted scene.

### Changes Required:

#### 1. Vitest resolution

**File**: `vitest.config.ts`

**Intent**: Let tests import `src/pages/api/scenes/index.ts`, which uses the `@/` alias and the `astro:env/server` virtual module. The config stays standalone (the Astro config is still not loaded).

**Contract**: `resolve.alias` gains `@` → `<root>/src` and `/^astro:env\/server$/` → `tests/support/astro-env-server.ts`. Existing `test.*` options are unchanged, and existing tests keep passing.

#### 2. `astro:env/server` test module

**File**: `tests/support/astro-env-server.ts` (new)

**Intent**: Provide the server env values the route and `src/lib/supabase.ts` import, without a real OpenRouter key.

**Contract**: Exports `SUPABASE_URL` and `SUPABASE_KEY` (from `process.env`), `OPENROUTER_API_KEY = "test-openrouter-key"`, and `SPIKE_ENABLED = false`.

#### 3. Route harness

**File**: `tests/support/route-harness.ts` (new)

**Intent**: One reusable surface for route-level tests: a local-only guard, accounts with cookie sessions, fixtures, an OpenRouter stub that counts calls, and a route caller. Phase 6.2 of the cookbook documents it as the pattern.

**Contract**:
- Local-only guard identical in behavior to `tests/isolation.test.ts:16-26`: it refuses non-local hosts.
- `createAccount(label)` → `{ id, client, cookieHeader }`. `client` is an authenticated client for fixtures and assertions; `cookieHeader` comes from the SSR cookie jar.
- `createCharacter(account, name)` uploads a valid PNG to `<uid>/characters/<uuid>.png` and inserts a `characters` row. That satisfies the download and media-type checks at `scenes.ts:166-177`.
- `seedAttempts(account, count, createdAt?)` inserts `count` `scene_attempts` rows through the user's session, with an optional explicit `created_at`.
- `stubOpenRouter(script)` installs the URL-routing `fetch` stub. `script` decides each generate response (accepted image, HTTP status error) and each judge verdict (accept, reject via a critical `mismatch`). It returns counters `{ generateCalls, judgeCalls }`. Generate responses include `usage.cost`, so `GET /generation` is never triggered. Any unexpected OpenRouter URL fails the test.
- `callScenesRoute(account | null, body)` builds a `Request` with a JSON body and the account's `Cookie` header, plus a context with `locals.user`, a cookies object with a no-op `set`, and `request`. It calls the real exported `POST` and returns `{ status, body }`.
- Read-back helpers: `countScenes(account)`, `listSceneFiles(account)` (storage `list("<uid>/scenes")`), and `listAttempts(account)` (status per row).

#### 4. Positive control test

**File**: `tests/scenes-route.test.ts` (new)

**Intent**: Prove the harness exercises the real path before any negative assertion relies on it.

**Contract**: one `describe("POST /api/scenes (route integration)")` with a test "accepted on round 1":
- **Behavior asserted:** 200, `body.scene.id` present, `imageUrl` non-null, exactly 1 `scenes` row, exactly 1 file under `<uid>/scenes/`, 1 generate call, 1 judge call, 1 `accepted` attempt row.
- **Regression caught:** a harness that silently skips Supabase writes (for example, the fetch stub swallowing Supabase traffic), which would make Phase 2's "no row / no file" pass vacuously.
- **Research source:** research.md "How to run the route in Vitest".
- **Edge case:** also `callScenesRoute(null, …)` → 401 `unauthorized` with 0 provider calls.
- **Anti-pattern avoided:** mocking the service or the attempt store.

### Success Criteria:

#### Automated Verification:

- Route integration positive control passes: `npx vitest run tests/scenes-route.test.ts` (local Supabase running, migrations applied)
- Existing suites still pass: `npm test`
- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`

#### Manual Verification:

- Temporarily making the stub swallow all URLs (no forwarding) makes the positive control fail. This confirms the control is not vacuous. Revert afterwards.

**Implementation Note**: After automated verification passes, pause for manual confirmation before Phase 2.

---

## Phase 2: Budget and exhaustion guards (#1, #2)

### Overview

Prove both budgets through the real route and the real RLS-scoped count, and prove that exhaustion leaks nothing.

### Changes Required:

#### 1. Daily-limit and window tests (#1)

**File**: `tests/scenes-route.test.ts`

**Intent**: Prove the real `supabaseAttemptStore` count blocks paid calls at the limit, counts only this user's rows, and honors the 24 h window. These are the facts the in-memory unit tests cannot prove.

**Contract**: tests (each with fresh accounts):
- **At limit:** seed 60 rows → 429, `error.kind === "daily_limit"`, 0 generate calls, 0 judge calls, still 60 attempt rows.
  - Regression caught: the cap bypassed, or checked after the paid call.
  - Anti-pattern avoided: asserting the 429 status alone, which is ambiguous with the provider `rate_limit` mapping.
- **Boundary at limit − 2:** seed 58 rows, all-reject stub → 429 `daily_limit`, exactly 2 generate calls, 60 attempt rows. The round-3 check fires.
  - Regression caught: an off-by-one in `>=` or in the window maths.
- **Other account's rows don't count:** B seeded with 60 rows, A with 0, accepting stub → A gets 200 with 1 generate call.
  - Regression caught: the count losing RLS scoping (e.g. a service-role client) or a wrong filter.
- **Old rows don't count:** seed 60 rows with `created_at` = now − 25 h, accepting stub → 200 with 1 generate call.
  - Regression caught: the window ignored, or the wrong column or direction in `.gte`.

#### 2. Per-request cap tests (#1)

**File**: `tests/scenes-route.test.ts`

**Intent**: Prove that a single request never makes more than 3 generate calls, whatever the provider returns.

**Contract**:
- **All rejects:** 3 generate calls, 3 judge calls.
- **All generate HTTP 500 (upstream):** 3 generate calls, 0 judge calls, 502 `generation_failed`, 3 `failed` attempt rows.
- **Generate HTTP 429 (fatal):** exactly 1 generate call, 429 with `error.kind === "rate_limit"` (explicitly not `daily_limit`), 1 `failed` row.

For every case: regression caught is the loop bound or the fatal-error abort changing. Edge case: a provider error versus a judge reject. Anti-pattern avoided: counting every fetch call instead of `POST /images` only.

#### 3. Exhaustion test (#2)

**File**: `tests/scenes-route.test.ts`

**Intent**: Prove that all-reject leaves no saved or returned image.

**Contract**:
- **Behavior asserted:** 422, `error.kind === "no_matching_result"`, the body has no `scene` key, 0 `scenes` rows, 0 files under `<uid>/scenes/`, 3 attempt rows all `rejected`.
- **Regression caught:** upload or insert moved before the verdict check, or a fallback that saves the last candidate (the interview-Q2 failure mode).
- **Research source:** research.md #2.
- **Anti-pattern avoided:** asserting only the status code while a row or file is still written.

### Success Criteria:

#### Automated Verification:

- Budget and exhaustion tests pass: `npx vitest run tests/scenes-route.test.ts`
- Full suite passes: `npm test`
- Lint passes: `npm run lint`

#### Manual Verification:

- Mutation check: temporarily change `>=` to `>` at `src/lib/services/sceneAttempts.ts:125`. The at-limit and boundary tests fail. Revert.
- Mutation check: temporarily make the service upload before the verdict check returns (or skip the `!generation.ok` early return). The exhaustion test fails on the row or file assertions, not just the status. Revert.

**Implementation Note**: After automated verification passes, pause for manual confirmation before Phase 3.

---

## Phase 3: Concurrency bound (#4)

### Overview

Prove the accepted overshoot bound with genuinely concurrent requests.

### Changes Required:

#### 1. Concurrent requests at limit − 1

**File**: `tests/scenes-route.test.ts`

**Intent**: Prove that N parallel requests at 59 used attempts cannot overshoot by more than N − 1 and never reach 3N. This is the guarantee the S-03 design accepted.

**Contract**: one account seeded with 59 rows; all-reject stub with a small delay (~50 ms) on `POST /images` to keep requests overlapping; N = 5 requests fired with `Promise.all`.
- **Behavior asserted:**
  - Final attempt rows `r` satisfy 60 ≤ r ≤ 64 (59 + N).
  - Generate calls = r − 59.
  - Every response is 429 with `error.kind === "daily_limit"`.
  - 0 `scenes` rows.
- **Regression caught:** each request using up to 3 attempts past the limit (3N), or the per-round re-check being removed.
- **Research source:** research.md #4 (bound derivation).
- **Edge case:** the lower bound of 60 proves at least one request actually ran.
- **Anti-pattern avoided:** sequential-only requests, and asserting "≤ 60" against an accepted race.
- Add a code comment in the test that cites the accepted decision (the archived plan, line 44), so a future reader does not "tighten" the bound without a product change.

### Success Criteria:

#### Automated Verification:

- Concurrency test passes 5 consecutive runs: `for i in 1 2 3 4 5; do npx vitest run tests/scenes-route.test.ts -t "concurrent" || break; done`
- Full suite passes: `npm test`

#### Manual Verification:

- Mutation check: temporarily remove the daily-cap check from rounds 2–3 (only check when `attemptNumber === 1`). The bound assertion fails. Revert.

**Implementation Note**: After automated verification passes, pause for manual confirmation before Phase 4.

---

## Phase 4: Stale-image fix in SceneGenerator (#2 UI)

### Overview

A failed submit must not leave a previous scene's image on screen.

### Changes Required:

#### 1. Clear the previous scene on submit

**File**: `src/components/scenes/SceneGenerator.tsx`

**Intent**: Reset the shown scene when a new submit starts (next to `setServerError(null)`, `:79`). A failed response then shows only the error, and a successful one shows only the new scene.

**Contract**: after any non-success response, `scene` is `null`, so the figure at `:222` does not render. No change to the request, the error mapping, or the success path.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`
- Build passes: `npm run build`

#### Manual Verification:

- In `npm run dev`: generate a scene successfully, then trigger a failure (e.g. temporarily point `OPENROUTER_API_KEY` at an invalid key → 502). Only the error message is visible and the previous image is gone.

**Implementation Note**: After automated verification passes, pause for manual confirmation before Phase 5.

---

## Phase 5: Cookbook patterns and test-plan notes

### Overview

Record the shipped pattern so the next route test reuses the harness instead of reinventing it.

### Changes Required:

#### 1. Test-plan cookbook

**File**: `context/foundation/test-plan.md`

**Intent**: Replace the §6.2 "TBD" with the route-level integration pattern, and append the Phase 1 note to §6.6. Do not change §1–§5 (strategy stays frozen; §3 status is reconciled by `/10x-test-plan`).

**Contract**:
- **§6.2 bullets:** use `tests/support/route-harness.ts`. Fresh accounts per test. Positive control before negative assertions. The OpenRouter stub forwards non-OpenRouter URLs. Assert `error.kind`, not status alone. Count generate calls by endpoint. Seed fixtures through the user's session. Never mock `@/lib/services/*`. Reference test: `tests/scenes-route.test.ts`.
- **§6.6 note:** Phase 1 shipped. The concurrency bound is accepted, not "≤ limit". The stale-image fix's automated assertion is owed by Phase 4 e2e.

### Success Criteria:

#### Automated Verification:

- No TBD left in §6.2: `! sed -n '/^### 6.2/,/^### 6.3/p' context/foundation/test-plan.md | grep -q TBD`
- Full suite passes: `npm test`

#### Manual Verification:

- §6.2 reads as a usable recipe for a new route test (e.g. the future S-04 gallery route) without opening this plan.

---

## Testing Strategy

### Unit Tests:

- None added. The loop is already unit-tested (`tests/scene-attempts.test.ts`).

### Integration Tests:

- `tests/scenes-route.test.ts`: positive control, 401, daily limit (at limit, limit − 2, cross-account, 24 h window), per-request cap (reject / upstream / fatal), exhaustion leak check, and the concurrency bound.

### Manual Testing Steps:

1. Run the mutation checks listed in Phases 1–3 and confirm that each one is caught.
2. Check the stale-image fix in the dev server (Phase 4).

## Performance Considerations

Each test signs up 1–2 fresh local accounts. Expect the new file to add a few seconds to `npm test`. The concurrency test's delay is about 50 ms per generate call.

## Migration Notes

Not applicable. No schema or data changes.

## References

- Research: `context/changes/testing-route-cost-guards/research.md`
- Test plan: `context/foundation/test-plan.md` §2 (#1, #2, #4), §6.2
- Accepted race: `context/archive/2026-10-10-judge-verified-scene/plan.md:44`, `reviews/impl-review.md:84-86`
- Patterns: `tests/isolation.test.ts:16-59`, `tests/ai-services.test.ts:16-51`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Route test harness + positive control

#### Automated

- [x] 1.1 Route integration positive control passes: `npx vitest run tests/scenes-route.test.ts` (local Supabase running, migrations applied) — 241e38d
- [x] 1.2 Existing suites still pass: `npm test` — 241e38d
- [x] 1.3 Lint passes: `npm run lint` — 241e38d
- [x] 1.4 Typecheck passes: `npx astro sync && npx astro check` — 241e38d

#### Manual

- [x] 1.5 Temporarily making the stub swallow all URLs (no forwarding) makes the positive control fail; revert — 241e38d

### Phase 2: Budget and exhaustion guards (#1, #2)

#### Automated

- [x] 2.1 Budget and exhaustion tests pass: `npx vitest run tests/scenes-route.test.ts` — 9d8b8ba
- [x] 2.2 Full suite passes: `npm test` — 9d8b8ba
- [x] 2.3 Lint passes: `npm run lint` — 9d8b8ba

#### Manual

- [x] 2.4 Mutation check: `>=` → `>` at `sceneAttempts.ts:125` fails the at-limit and boundary tests; revert — 9d8b8ba
- [x] 2.5 Mutation check: upload before the verdict fails the exhaustion test on row/file assertions; revert — 9d8b8ba

### Phase 3: Concurrency bound (#4)

#### Automated

- [x] 3.1 Concurrency test passes 5 consecutive runs — 9cd058a
- [x] 3.2 Full suite passes: `npm test` — 9cd058a

#### Manual

- [x] 3.3 Mutation check: daily-cap check only on round 1 fails the bound assertion; revert — 9cd058a

### Phase 4: Stale-image fix in SceneGenerator (#2 UI)

#### Automated

- [x] 4.1 Lint passes: `npm run lint` — 0fd2973
- [x] 4.2 Typecheck passes: `npx astro sync && npx astro check` — 0fd2973
- [x] 4.3 Build passes: `npm run build` — 0fd2973

#### Manual

- [x] 4.4 Success then failure in dev shows only the error message, no previous image — 0fd2973

### Phase 5: Cookbook patterns and test-plan notes

#### Automated

- [x] 5.1 No TBD left in §6.2 — f971aa7
- [x] 5.2 Full suite passes: `npm test` — f971aa7

#### Manual

- [x] 5.3 §6.2 reads as a usable recipe for a new route test without opening this plan — f971aa7
