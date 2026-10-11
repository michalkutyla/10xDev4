# Judge-verified scene (S-03) Implementation Plan

## Overview

S-03 turns S-02's single-shot scene generation into a bounded, server-enforced loop: generate → judge → verdict, at most **3 attempts per scene request**. Only an image the judge accepted is saved and shown. When every attempt fails, the user gets a clear "no matching result" message. A **daily cap of 60 attempts per user (rolling 24 h)** bounds spend across tabs and scripts. Every attempt is recorded in a new `scene_attempts` table that the user's own session can't erase or backdate.

Roadmap S-03 (issue #6), PRD US-01 / FR-007 / Guardrails (cost). Also answers issue #10 (cost cap per scene: 3 attempts ≈ $0.07) and issue #9 (closed tab: accepted loss, as in S-02).

## Current State Analysis

- `generateSceneForCharacter` (`src/lib/services/scenes.ts:96-205`) makes **one** `generateScene` call (`:133`), then uploads (`:147-154`) and inserts the `scenes` row (`:157-181`). There is no judge, no loop and no attempt counter.
- `judgeScene` and `computeVerdict` exist and are tested (`src/lib/services/ai/judge.ts:121`, `:162`; `tests/ai-services.test.ts:62-96`, `:195-264`). Only the flag-gated spike route calls them (`src/pages/api/spike/generate.ts:89-101`).
- `POST /api/scenes` (`src/pages/api/scenes/index.ts`) maps service kinds (`:34-44`) and `AiProviderError` kinds (`:17-32`) to `{error:{kind,message}}`.
- The client (`src/components/scenes/SceneGenerator.tsx`) makes one `fetch` and shows an elapsed-seconds counter with a "keep this tab open" hint at 30 s (`:11`, `:200-214`). It shows `error.message` as is (`:95`).
- No table, column, constant or env var records attempts. S-02's only guard is a client-side button lock (`context/archive/2026-10-03-generate-scene-by-name/plan.md:32`).
- Every user table follows the four-policy RLS template. No migration uses column-level grants yet.

## Desired End State

- A scene request runs up to 3 generate+judge rounds on the server. The first image `computeVerdict` accepts is uploaded, saved in `scenes` and returned (200 `{scene}`, unchanged shape).
- No round accepted and at least one got a verdict → 422 `no_matching_result` with a clear message. No round reached a verdict (all provider errors) → the last provider error's existing mapping.
- Before every attempt the server counts the user's `scene_attempts` rows from the last 24 h. At 60 or more, no new provider call is made and the request returns 429 `daily_limit`.
- Each attempt is a `scene_attempts` row, inserted as `pending` before the generate call and finished with status, cost, verdict reasons or error kind. The owner can read and insert their rows and update only the outcome columns. They can't delete rows or change `created_at` / `owner_id`. Other accounts see nothing.
- The `/scenes` progress copy covers "generating and checking". The slow hint fits a multi-attempt wait.

Verify with `npm test` (isolation and unit tests), lint, `astro check`, build, and one manual end-to-end run with a real OpenRouter key.

### Key Discoveries:

- The judge decides through `computeVerdict(checks)`, not the model (`judge.ts:1-2`, `:162-177`). S-03 uses it unchanged.
- The service is free of `astro:env` and receives the API key as a parameter, so vitest can import it (`scenes.ts:3`). Extracting the loop as a function with injected dependencies keeps it unit-testable without Supabase.
- `tests/ai-services.test.ts:20-25` uses the `vi.stubGlobal("fetch")` pattern. The loop tests use injected fakes instead, since generate and judge become dependencies.
- RLS denies silently on update/delete (empty result). Only an insert violating `with check` errors with 42501 (`tests/isolation.test.ts:6-11`). A column-privilege violation errors with 42501 too ("permission denied for table").
- `scenes.cost_usd` is nullable, and the provider may not report cost (`20261009222656_scenes.sql:36`).

## What We're NOT Doing

- **No judge tuning or judge comparison.** We wire in the current Haiku 4.5 checklist and `computeVerdict` as is: no checklist changes (accessories, eyes, proportions, colour) and no Sonnet 5.5 comparison. This is an accepted risk; see Open Risks.
- No persisted job state, resume or recovery for a closed tab (issue #9). If the client disconnects, in-flight and remaining attempts behave as in S-02.
- No streamed or per-attempt progress events. The client keeps the single `fetch` and the elapsed timer.
- No gallery of past scenes and no UI for attempt history (S-04).
- No change to the spike route `/api/spike/generate` or its scripts.
- No env-configurable limits. 3 and 60 are code constants.
- No concurrency lock. Parallel tabs can overshoot the daily cap by up to the number of in-flight attempts. This is accepted.
- No change to the generator model, its prompt, or the `scenes` table schema.

## Implementation Approach

1. Data and guardrail first: the attempts table and its policies, proven by isolation tests.
2. Then the loop, as a pure orchestration function with injected `generate`, `judge` and attempt-store dependencies. It is unit-tested for every branch, then wired into `generateSceneForCharacter` and the route.
3. UI copy last, followed by a real end-to-end run.

`request_id` is the scene id generated up front, so a saved scene and its attempt rows share one id. No foreign key is needed.

**Attempt accounting** (decided):

- Every round that *starts* a generate call uses an attempt. That includes generator errors (`timeout`, `upstream`, `bad_response`), an unsupported media type, judge errors, and judge rejections.
- `content_filtered`, `auth` and `rate_limit` from either model abort the whole request at once with today's mapping. The current attempt row is still finished as `failed` with that error kind.

## Critical Implementation Details

- **Ordering per attempt:** count the last 24 h → insert the `pending` row → only then call the generator. If the insert fails, return `db_failed` without calling the provider: no paid call without a counted row. A failed *finish* update is logged via `console.error` and doesn't fail the request.
- **Tamper resistance relies on privileges, not only RLS.** `revoke update, delete on public.scene_attempts from authenticated, anon`, then `grant update (status, judge_model, cost_usd, reasons, error_kind, finished_at) on public.scene_attempts to authenticated`. Without the revoke, Supabase's default table grants let the owner rewrite `created_at` through the update policy and reset their 24 h count.

## Phase 1: Attempts log and limits

### Overview

Create `scene_attempts` with RLS and column-limited update. Add the limit constants and the contract-surface docs. Prove isolation and tamper resistance.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/<YYYYMMDDHHmmss>_scene_attempts.sql`

**Intent**: Insert-mostly log of every generate+judge attempt. The daily cap counts these rows, and it holds per-attempt cost and verdicts. It follows the F-01 ownership template, with a documented deviation: there is no delete policy, and update is limited to the outcome columns.

**Contract**:
- `public.scene_attempts`:
  - `id uuid pk default gen_random_uuid()`;
  - `owner_id` per the F-01 contract (`not null default auth.uid() references auth.users on delete cascade`);
  - `request_id uuid not null`;
  - `attempt_number smallint not null check (attempt_number >= 1)`;
  - `generator_model text not null`;
  - `judge_model text`;
  - `status text not null default 'pending' check (status in ('pending','accepted','rejected','failed'))`;
  - `cost_usd numeric` (nullable; generate + judge for this attempt);
  - `reasons text[]` (verdict reasons);
  - `error_kind text`;
  - `created_at timestamptz not null default now()`;
  - `finished_at timestamptz`;
  - `unique (request_id, attempt_number)`;
  - index `(owner_id, created_at)`.
- RLS enabled, all policies `to authenticated` keyed on `(select auth.uid()) = owner_id`:
  - select;
  - insert (`with check`);
  - update (`using` + `with check`).
- **No delete policy.**
- Privileges: revoke `update, delete` from `authenticated, anon`, then grant `update (status, judge_model, cost_usd, reasons, error_kind, finished_at)` to `authenticated`.
- No character foreign key, to avoid the cross-owner FK problem and coupling with S-05 character deletion.
- The header comment explains the deviation and why.

#### 2. Limit constants

**File**: `src/lib/scenes-constants.ts`

**Intent**: Single source for the two limits, shared by the service and the client copy.

**Contract**: `MAX_ATTEMPTS_PER_SCENE = 3`, `DAILY_ATTEMPT_LIMIT = 60`, `DAILY_ATTEMPT_WINDOW_HOURS = 24`. The module stays free of server-only imports.

#### 3. Contract surfaces

**File**: `docs/reference/contract-surfaces.md`

**Intent**: Document the new table so later changes don't "fix" the deviation from the template.

**Contract**: New `## Table scene_attempts` section covering:
- the migration;
- that `request_id` equals the `scenes.id` of an accepted request;
- the policy set and the column grants, and why the cap depends on them;
- "Verified by" pointing to the isolation cases.

Also note under `## Table scenes` that `cost_usd` is now the total across all attempts of the request.

#### 4. Isolation tests

**File**: `tests/isolation.test.ts`

**Intent**: Cross-account and tamper cases for the new table, in the style of the existing blocks (positive control first, silent-deny asserted by re-reading as owner).

**Contract**: New `describe("table scene_attempts")` with these cases:
- A inserts and reads its row (positive control).
- B can't read A's row.
- B's update of A's row affects 0 rows.
- B can't insert a row with A's `owner_id` (42501).
- Anonymous can't read.
- A **can** update `status` / `cost_usd` on its own row.
- A **can't** update `created_at` or `owner_id` (permission error).
- A's delete of its own row leaves it in place on re-read.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npx supabase db reset`
- Isolation tests pass, including the new `table scene_attempts` cases: `npx vitest run tests/isolation.test.ts`
- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`

#### Manual Verification:

- In Supabase Studio, `scene_attempts` shows RLS enabled with exactly three policies (select, insert, update) and no delete policy

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Judge-verified generation loop

### Overview

Replace the single generate call with the bounded loop. Add the new outcome kinds and route mappings, with full unit coverage of the loop's branches.

### Changes Required:

#### 1. Loop orchestration

**File**: `src/lib/services/sceneAttempts.ts` (new)

**Intent**: A pure, dependency-injected function that runs up to `MAX_ATTEMPTS_PER_SCENE` rounds. Each round enforces the daily cap, records the attempt, and stops at the first accepted image. All branch logic lives here so it can be unit-tested without Supabase or network.

**Contract**:

`runVerifiedGeneration(deps, input)`:
- `deps`: `generate(reference, prompt)`, `judge(reference, candidate)`, `attempts: { countSince(date), start({requestId, attemptNumber, generatorModel}) → attemptId, finish(attemptId, {status, judgeModel?, costUsd, reasons?, errorKind?}) }`, `now()`.
- Returns one of:
  - `{ ok: true, image, attempts: n, totalCostUsd }`
  - `{ ok: false, kind: "no_matching_result" | "daily_limit" | "db_failed" | "unsupported_image", attempts: n, totalCostUsd }`

  or rethrows an `AiProviderError`.

Rules:
- The cap check happens before every round: `countSince(now − 24 h) >= DAILY_ATTEMPT_LIMIT` → `daily_limit`.
- If `start` fails → `db_failed`, with no provider call.
- Generate, then the media-type check (unsupported → `failed`/`unsupported_image` and continue), then `judge`, then `computeVerdict` → `accepted` / `rejected`.
- `AiProviderError` with kind `content_filtered`, `auth` or `rate_limit` → finish the row as `failed` and rethrow.
- Any other provider error → finish as `failed` and continue.
- After the last round: if any round was `rejected` → `no_matching_result`. Otherwise rethrow the last provider error, or return `unsupported_image` if that was the last failure.
- `totalCostUsd` is the sum of the non-null costs, or `null` if every cost was null.

#### 2. Service wiring

**File**: `src/lib/services/scenes.ts`

**Intent**: `generateSceneForCharacter` uses `runVerifiedGeneration` in place of the single `generateScene` call (step 3, `:132-144`). It builds the Supabase-backed attempt store (insert, finish via update, `count` with `head: true` and `created_at >= since`, all under the user's RLS session). `generateScene` and `judgeScene` are passed in with the API key.

**Contract**:
- `sceneId` is generated before the loop and used as `request_id`.
- Upload and insert run only for an accepted image.
- `scenes.cost_usd` is the request's `totalCostUsd`.
- `GenerateSceneErrorKind` gains `no_matching_result` and `daily_limit`. The `GenerateSceneOutcome` success shape is unchanged.

#### 3. Route mapping

**File**: `src/pages/api/scenes/index.ts`

**Intent**: Map the new outcomes to clear user messages. The existing provider mapping covers aborts and the "no verdict at all" case.

**Contract**: `SERVICE_ERRORS` gains:
- `no_matching_result` → 422, kind `no_matching_result`, message "We couldn't get an image that keeps your character's look after 3 tries. Try describing the scene differently." (built from `MAX_ATTEMPTS_PER_SCENE`);
- `daily_limit` → 429, kind `daily_limit`, message "You've reached today's limit of scene attempts. Try again later."

`logError` includes the attempt count and total cost.

#### 4. Unit tests

**File**: `tests/scene-attempts.test.ts` (new)

**Intent**: Cover every branch of `runVerifiedGeneration` with in-memory fakes.

**Contract**: Cases:
- accept on round 1 (1 row, `accepted`);
- reject → reject → accept (3 rows, cost summed);
- 3 rejects → `no_matching_result`;
- generator `timeout` then accept (the timeout uses attempt 1);
- 3 generator timeouts → rethrows `timeout`;
- `content_filtered` on round 1 → rethrow after 1 `failed` row, no round 2;
- judge `bad_response` uses an attempt;
- count already 60 → `daily_limit` with zero generate calls;
- count reaches 60 after round 1 → `daily_limit` with exactly 1 generate call;
- `start` fails → `db_failed` with zero generate calls;
- `finish` failure doesn't change the outcome;
- all costs null → `totalCostUsd` null.

### Success Criteria:

#### Automated Verification:

- Loop unit tests pass: `npx vitest run tests/scene-attempts.test.ts`
- Existing AI and scenes unit tests still pass: `npx vitest run tests/ai-services.test.ts tests/scenes.test.ts`
- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`
- Build passes: `npm run build`

#### Manual Verification:

- With a real `OPENROUTER_API_KEY` locally, one scene request returns an image, and `scene_attempts` holds rows sharing `request_id` = the new `scenes.id`, with status and cost filled in

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Progress copy and end-to-end check

### Overview

Make the waiting state honest about verification and retries. Then verify the whole slice by hand.

### Changes Required:

#### 1. Progress copy

**File**: `src/components/scenes/SceneGenerator.tsx`

**Intent**: The pending text says the scene is being generated **and checked against the character's look**. The slow hint fires later and explains that a retry may be running.

**Contract**:
- Pending line: "Generating and checking your scene… Ns".
- `SLOW_THRESHOLD_SECONDS` goes from 30 to 45 (a typical single attempt is about 19 s).
- Hint text: "Still working — if the first image didn't match your character, we're trying again (up to 3 times). Please keep this tab open." (count from `MAX_ATTEMPTS_PER_SCENE`).
- No change to request or response handling. The new error messages render through the existing `ServerError` path.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`
- Full test suite passes: `npm test`
- Build passes: `npm run build`
- Smoke test passes against a local preview: `npm run smoke`

#### Manual Verification:

- On `/scenes`, a generation shows the new pending copy, and the retry hint appears after 45 s
- An accepted scene renders as before (image plus caption)
- After temporarily setting `MAX_ATTEMPTS_PER_SCENE = 1` locally and generating until a rejection, the "couldn't get an image that keeps your character's look" message shows (revert afterwards)
- After inserting 60 `scene_attempts` rows for the test user via SQL, the next request shows the daily-limit message and makes no provider call (check that no new row appears)
- `wrangler tail` / console shows attempt count and cost in error logs for a failed request

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `runVerifiedGeneration`: every branch listed in Phase 2 §4, with fake `generate`, `judge`, attempt store and clock.
- Existing `computeVerdict` and `judgeScene` tests stay unchanged.

### Integration Tests:

- `tests/isolation.test.ts`: `scene_attempts` cross-account and tamper cases (Phase 1 §4) against local Supabase.

### Manual Testing Steps:

1. Run a real generation with a key; confirm the image appears and that the attempt rows match the scene id.
2. Force a rejection (attempts set to 1 locally) and confirm the failure message.
3. Seed 60 attempt rows and confirm the 429 daily-limit message with no new row.
4. Check that the progress copy and the 45 s hint appear.

## Performance Considerations

- Worst-case wall time per request is 3 × (120 s generate + 30 s judge + cost lookups). The typical time is about 19 s per attempt (`spike-results.md:23-24`). Waiting on `fetch` doesn't count toward Workers CPU time.
- One extra `count` query and two attempt writes per round are negligible next to the provider calls.
- Memory: only one candidate image is held at a time, plus the reference.

## Migration Notes

- The migration is additive: a new table only, with no change to `scenes`. Old code ignores the table, so a rollback of the Worker is safe.
- Apply locally with `npx supabase db reset`. Apply to production with the project's usual `supabase db push` before deploying the Worker. The new code needs the table; the old code doesn't.

## References

- Research: `context/changes/judge-verified-scene/research.md`
- Spike results (cost, latency, judge accuracy): `context/archive/2026-10-01-image-provider-spike/spike-results.md`
- S-02 plan (deferred items): `context/archive/2026-10-03-generate-scene-by-name/plan.md:31-38`
- Single-pass reference implementation: `src/pages/api/spike/generate.ts:89-101`
- Ownership template: `supabase/migrations/20260929073753_per_user_isolation.sql`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Attempts log and limits

#### Automated

- [x] 1.1 Migration applies cleanly: `npx supabase db reset` — 011bf9b
- [x] 1.2 Isolation tests pass, including the new `table scene_attempts` cases: `npx vitest run tests/isolation.test.ts` — 011bf9b
- [x] 1.3 Lint passes: `npm run lint` — 011bf9b
- [x] 1.4 Typecheck passes: `npx astro sync && npx astro check` — 011bf9b

#### Manual

- [x] 1.5 In Supabase Studio, `scene_attempts` shows RLS enabled with exactly three policies (select, insert, update) and no delete policy — 011bf9b

### Phase 2: Judge-verified generation loop

#### Automated

- [x] 2.1 Loop unit tests pass: `npx vitest run tests/scene-attempts.test.ts` — e893a46
- [x] 2.2 Existing AI and scenes unit tests still pass: `npx vitest run tests/ai-services.test.ts tests/scenes.test.ts` — e893a46
- [x] 2.3 Lint passes: `npm run lint` — e893a46
- [x] 2.4 Typecheck passes: `npx astro sync && npx astro check` — e893a46
- [x] 2.5 Build passes: `npm run build` — e893a46

#### Manual

- [x] 2.6 With a real `OPENROUTER_API_KEY` locally, one scene request returns an image, and `scene_attempts` holds rows sharing `request_id` = the new `scenes.id`, with status and cost filled in — e893a46

### Phase 3: Progress copy and end-to-end check

#### Automated

- [x] 3.1 Lint passes: `npm run lint` — b73d2d0
- [x] 3.2 Typecheck passes: `npx astro sync && npx astro check` — b73d2d0
- [x] 3.3 Full test suite passes: `npm test` — b73d2d0
- [x] 3.4 Build passes: `npm run build` — b73d2d0
- [x] 3.5 Smoke test passes against a local preview: `npm run smoke` — b73d2d0

#### Manual

- [x] 3.6 On `/scenes`, a generation shows the new pending copy, and the retry hint appears after 45 s — b73d2d0
- [x] 3.7 An accepted scene renders as before (image plus caption) — b73d2d0
- [x] 3.8 After temporarily setting `MAX_ATTEMPTS_PER_SCENE = 1` locally and generating until a rejection, the "couldn't get an image that keeps your character's look" message shows (revert afterwards) — b73d2d0
- [x] 3.9 After inserting 60 `scene_attempts` rows for the test user via SQL, the next request shows the daily-limit message and makes no provider call (check that no new row appears) — b73d2d0
- [x] 3.10 `wrangler tail` / console shows attempt count and cost in error logs for a failed request — b73d2d0
