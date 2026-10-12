---
date: 2026-10-12T00:00:00+02:00
researcher: Claude (Opus 5.5) for Michal Kutyla
git_commit: 3066494
branch: main
repository: 10xDev4
topic: "Ground test-plan Phase 1 (Route cost and outcome guards): risks #1, #2, #4"
tags: [research, testing, api-scenes, scene-attempts, rls, vitest]
status: complete
last_updated: 2026-10-12
last_updated_by: Claude (Opus 5.5)
---

# Research: Ground test-plan Phase 1 — route cost and outcome guards (#1, #2, #4)

**Date**: 2026-10-12
**Researcher**: Claude (Opus 5.5) for Michal Kutyla
**Git Commit**: 3066494 (working tree clean apart from this change folder)
**Branch**: main
**Repository**: 10xDev4

## Research Question

For risks #1, #2 and #4 in `context/foundation/test-plan.md` §2: find where each failure would actually happen in the code, quote the relevant lines, check the Risk Response Guidance against the code, find the existing tests, and pick the cheapest test layer that gives a real signal. That includes how to call the Astro API route from Vitest with a real Supabase session and a stubbed `fetch`. Also flag any risk that is speculative and any misleading hot-spot evidence.

## Summary

- **#1 (budget):** The route is `POST /api/scenes` (`src/pages/api/scenes/index.ts:68`). The route itself enforces nothing: it delegates to `generateSceneForCharacter` (`index.ts:112`), which runs `runVerifiedGeneration` with a Supabase-backed attempt store (`src/lib/services/scenes.ts:181-190`). Both budgets live in the loop. The 3-attempt cap is the `for` bound (`sceneAttempts.ts:120`). The 60/24 h cap is checked once per round, before the attempt row is inserted and before any paid call (`sceneAttempts.ts:124-132`). The unit tests use an in-memory store whose count is `initialCount + rows.length` (`tests/scene-attempts.test.ts:86-89`). So no current test exercises the real `countSince` query: the `created_at >= since` filter scoped to the user by RLS (`scenes.ts:97-106`). That gap is what a route-level test closes. The guidance holds, with one correction: the provider's own 429 also maps to HTTP 429 (`index.ts:24-28`), so a test must assert `error.kind === "daily_limit"`, not just the status code.
- **#2 (exhaustion leak):** On the server path, the service returns before any upload when the loop reports `no_matching_result` (`scenes.ts:191-199`; the upload is at `scenes.ts:216-219`), and the route maps that to 422 (`index.ts:45-49`). A route test should assert the status, the `kind`, zero `scenes` rows, an empty `<uid>/scenes/` folder, and 3 `rejected` attempt rows. **New finding outside the route:** `SceneGenerator.tsx` never clears an earlier scene when a later request fails (`SceneGenerator.tsx:95-99`). The figure renders whenever `scene && !pending` (`SceneGenerator.tsx:222`). So a success followed by a 422 shows the failure message **and the previous image**. This is the most plausible current form of "the user still sees an image". It is a UI bug, and the route test cannot catch it.
- **#4 (abuse):** The DB already blocks deleting and backdating, and tests already cover it. The migration revokes `update, delete` and grants update only on the outcome columns (`supabase/migrations/20261011055613_scene_attempts.sql:90-93`). `tests/isolation.test.ts:420-441` attempts the writes and asserts 42501 plus an unchanged re-read. **No new test is needed for that half.** The concurrency half **contradicts an accepted design decision**: count-then-insert is not atomic (`sceneAttempts.ts:125-128`), and the archived plan states "No concurrency lock … This is accepted" (`context/archive/2026-10-10-judge-verified-scene/plan.md:44`, review F3 skipped). The intent "N concurrent requests at limit−1 cannot collectively exceed the limit" therefore cannot pass against the current code. What *is* guaranteed, and deterministically testable, is a bounded overshoot (see Detailed Findings #4).
- **Cheapest layer:** for #1, #2 and the bounded-overshoot part of #4, an integration test that imports the route's `POST` into Vitest. It runs against local Supabase (the user's own session through the real `@/lib/supabase`), with `fetch` stubbed **only for `openrouter.ai` URLs**. Supabase also calls the global `fetch` lazily, so stubbing everything would break the DB calls (`node_modules/@supabase/supabase-js/dist/index.mjs:261-264`). Two pieces of Vitest config are missing: resolving the `@/` alias and the `astro:env/server` virtual module.

## Detailed Findings

### #1 — Attempt and daily budgets through the real route

**Failure path:**

- The route only rejects missing auth (401, `index.ts:70-73`), missing config (503, `index.ts:91-95`) and an invalid body (400, `index.ts:97-109`). It then calls the service once (`index.ts:112`). It has no budget logic of its own.
- Per-request cap: `for (let attemptNumber = 1; attemptNumber <= MAX_ATTEMPTS_PER_SCENE; attemptNumber++)` (`sceneAttempts.ts:120`), with `MAX_ATTEMPTS_PER_SCENE = 3` (`scenes-constants.ts:8`). Each round makes at most one generate call (`sceneAttempts.ts:148`) and at most one judge call (`sceneAttempts.ts:161`).
- Daily cap, checked in each round before the row is inserted and before the generate call:
  ```ts
  const since = new Date(deps.now().getTime() - DAILY_ATTEMPT_WINDOW_HOURS * 60 * 60 * 1000);
  if ((await deps.attempts.countSince(since)) >= DAILY_ATTEMPT_LIMIT) {
    return result("daily_limit");
  }
  attemptId = await deps.attempts.start({ ... });
  ```
  (`sceneAttempts.ts:124-132`; `DAILY_ATTEMPT_LIMIT = 60`, `DAILY_ATTEMPT_WINDOW_HOURS = 24`, `scenes-constants.ts:11,14`).
- The real store counts with `.from("scene_attempts").select("id", { count: "exact", head: true }).gte("created_at", since.toISOString())` (`scenes.ts:97-106`). That query has no `owner_id` filter, so it is scoped to the caller by the RLS select policy alone (`20261011055613_scene_attempts.sql:62-66`). This scoping is a load-bearing fact that no test currently checks: no current test proves that another account's attempts don't count, and none proves that rows older than 24 h fall out of the window.
- A count or insert error returns `db_failed` before any paid call (`sceneAttempts.ts:133-141`), which the route maps to 500 `save_failed` (`index.ts:44`).
- Provider errors: `content_filtered`, `auth` and `rate_limit` abort after 1 generate call (`sceneAttempts.ts:19,187-189`). Other provider errors use up the attempt and the loop continues (`sceneAttempts.ts:190`), so the generate calls stay at 3 or fewer per request on this path. One extra kind of fetch call per paid request exists: `GET /generation?id=` when a response has no `usage.cost` (`openrouter.ts:164-167`). A stub that counts "generate calls" must count `POST …/images` specifically, not every fetch.

**Existing tests:** `tests/scene-attempts.test.ts:263-287` (daily_limit with 0 or 1 generate calls) and `:156-167` (3 rejects). They use an in-memory store, so they prove the loop but not the wiring or the real count query. This confirms that the "must challenge" item for #1 is right.

**Verdict on the guidance:** confirmed, with the corrections below.
- Assert `body.error.kind === "daily_limit"`. A 429 alone is ambiguous with the provider-`rate_limit` mapping (`index.ts:24-28`).
- "Whatever the provider returns" should be tested with at least: all rejects, all non-fatal errors (e.g. HTTP 500 → `upstream`, which ends in 502 after 3 generate calls; `sceneAttempts.ts:197-198`), and one fatal error (HTTP 429 → exactly 1 generate call).
- Worth adding cheaply: another account's 60 rows don't block this user, and 60 rows with `created_at` older than 24 h don't count. The user can set `created_at` at **insert** time, because only update and delete are revoked (`20261011055613_scene_attempts.sql:90`). Fixtures therefore need no service role.

### #2 — All rejects: no image, no row, no file

**Failure path (server):**

- After 3 rejected rounds, `anyRejected` makes the loop return `no_matching_result` (`sceneAttempts.ts:174,194-196`), even if later rounds failed for other reasons (`tests/scene-attempts.test.ts:252`).
- The service returns before step 5 (upload) and step 6 (insert) (`scenes.ts:191-199` vs `scenes.ts:216-236`).
- The route maps it to `422 { error: { kind: "no_matching_result", message: "We couldn't get an image … after 3 tries …" } }` (`index.ts:45-49,113-121`). The response body has no `scene` or image field on this path.
- Files and rows written on this path: 3 `scene_attempts` rows, status `rejected` (`sceneAttempts.ts:165-170`). Zero `scenes` rows and zero objects under `<uid>/scenes/`. The upload path is `${userId}/scenes/${sceneId}.${extension}` (`scenes.ts:216`).

**Where the interview-Q2 regression lived:** before S-03, `generate-scene-by-name` (commit `6396300`) saved every generated image with no judge, so "an image even though it doesn't match" was the shipped behaviour. S-03 (`e893a46`) added the loop. No commit in `git log` shows a later regression on the server path.

**Failure path (UI), new and not covered by the test plan:**

```tsx
if (response.ok && body && typeof body === "object" && "scene" in body) {
  setScene((body as { scene: GeneratedSceneResult }).scene);
} else {
  setServerError((body as ApiErrorBody | null)?.error?.message ?? UNEXPECTED_ERROR_MESSAGE);
}
```
(`src/components/scenes/SceneGenerator.tsx:95-99`). The error branch does not clear `scene`, and the figure renders on `scene && !pending` (`SceneGenerator.tsx:222`). A user who generated a scene successfully and then hits exhaustion sees the 422 message and the old image together. The route test cannot catch this. It needs either a fix plus a UI assertion (Phase 4 e2e, as the test plan already intends) or a component test. The project has no React testing setup (test-plan §4).

**Existing tests:** only the loop-level `no_matching_result` test (`tests/scene-attempts.test.ts:156-167`). Nothing covers the route, storage or table for this outcome.

**Verdict on the guidance:** confirmed for the route. The "page shows the failure message — not an image" clause is a real, separate defect in the current UI. Raise it with the user (fix in this change, or record it for Phase 4) instead of folding it into the route test.

### #4 — Concurrency and tampering with attempt records

**Delete / backdate: already protected and already tested.**

- `revoke update, delete on public.scene_attempts from authenticated, anon;` and `grant update (status, judge_model, cost_usd, reasons, error_kind, finished_at) … to authenticated;` (`20261011055613_scene_attempts.sql:90-93`). The table has no delete policy (`:84`).
- `tests/isolation.test.ts:420-428` updates `created_at` → 42501, and the re-read is unchanged. `:430-435` covers `owner_id`, `:437-441` covers delete. These attempt the write, so they already avoid the "assert the policy text" anti-pattern. They run in CI (the `smoke` job runs `npm test`).
- I checked whether inserting rows with a chosen `created_at` (allowed at insert) could bypass the cap. It cannot: inserts only raise the count. The count only drops when rows leave the 24 h window, and update and delete are revoked, so no row can be moved out of the window early.
- **Conclusion:** a route-level repeat would duplicate `isolation.test.ts`. That half of #4 is already covered, so it is not speculative.

**Concurrency: a real but accepted race.**

- Count and insert are two separate PostgREST calls (`sceneAttempts.ts:125` → `:128`; `scenes.ts:97-117`). No lock, constraint or trigger couples them. The migration defines only a unique `(request_id, attempt_number)` and an index (`20261011055613_scene_attempts.sql:53,57`).
- Archived decision: "No concurrency lock. Parallel tabs can overshoot the daily cap by up to the number of in-flight attempts. This is accepted." (`context/archive/2026-10-10-judge-verified-scene/plan.md:44`). In the implementation review, F3 was "overshoot is at most N−1 attempts (not 3N)", with the decision **SKIPPED** (`context/archive/2026-10-10-judge-verified-scene/reviews/impl-review.md:84-86`).
- Bound that holds in every interleaving, for N concurrent requests started when the user has 59 counted rows and the provider stubbed to reject:
  - Each request's round-1 count is ≥ 59. Each request inserts at most 1 row in round 1.
  - A request that inserted in round 1 counts its own row in round 2, so its round-2 count is ≥ 60 and it returns `daily_limit` (`sceneAttempts.ts:125-126`).
  - So total rows ≤ 59 + N, `POST /images` calls = rows − 59 ≤ N, and no request makes a second generate call. The lower bound is 60 rows: the first insert to commit happens after a count that saw 59.
- Consequence: a test asserting "rows ≤ 60" would fail or flake against the current code, depending on the interleaving. Asserting the bound above is deterministic and catches the regression that matters (overshoot growing toward 3N, or the cap being skipped).

**Verdict on the guidance:** **corrected.** "Cannot collectively exceed the limit" contradicts the accepted design. Either backport #4 to "bounded overshoot ≤ N−1, never 3N; delete/backdate covered by isolation tests", or open a separate product change that makes the cap atomic (e.g. a `BEFORE INSERT` trigger with `pg_advisory_xact_lock` on `owner_id`, as the review suggested). A testing change should not silently change the product decision.

### How to run the route in Vitest (grounded)

- **Import:** `import { POST } from "../src/pages/api/scenes/index"` pulls in `astro:env/server` (`index.ts:4`, `src/lib/supabase.ts:3`) and the `@/` alias (`index.ts:7-11`). `vitest.config.ts` is standalone on purpose and defines neither. Add `resolve.alias` entries for `@` → `src` and `astro:env/server` → a test module that re-exports `SUPABASE_URL` and `SUPABASE_KEY` from `process.env` plus a dummy `OPENROUTER_API_KEY`. `vitest.config.ts` already loads `.env` into `process.env`. The alias is preferable to `vi.mock` of an unresolvable virtual id: an alias is plain Vite resolution, while support for mocking an unresolvable id was not verified for Vitest 5.0.2.
- **Session:** `createClient` builds an `@supabase/ssr` server client from the request's `Cookie` header (`src/lib/supabase.ts:9-20`). Keep it real: sign the test user in with `createServerClient(url, key, { cookies: { getAll: () => jar, setAll: (c) => (jar = c) } })`, then send the jar as the `Cookie` header. This keeps the route → service → store → RLS path real. The cheaper fallback is to `vi.mock("@/lib/supabase")` to return a signed-in `supabase-js` client. That mocks the client factory, not the service, so it does not hit the test-plan anti-pattern.
- **Context:** the middleware does not run, so set `locals.user` yourself (the route reads only nullness and `user.id`, `index.ts:70-84`). Pass a `Request` with a JSON body and a `cookies` object with a no-op `set`. Cast the partial object to the `APIContext` type.
- **Provider stub:** use `vi.stubGlobal("fetch", …)` that routes `https://openrouter.ai/api/v1/images` (generator, `imageGenerator.ts:41`) and `…/chat/completions` (judge, `judge.ts:128`) to canned responses, and delegates every other URL to the original `fetch` captured before stubbing. The delegation is needed because supabase-js resolves `fetch` at call time (`supabase-js/dist/index.mjs:261-264`; storage-js `:224-226`). Generator response shape: `{ data: [{ b64_json, media_type: "image/png" }], usage: { cost } }` (`imageGenerator.ts:53-57`). Include `usage.cost` to avoid the `GET /generation` lookup. Judge response shape: reuse `judgeCompletion` from `tests/ai-services.test.ts:41-51` with a critical `mismatch` to reject.
- **Fixtures:** a signed-up user (pattern `tests/isolation.test.ts:50-59`, local-only guard `:16-26`), a `characters` row, and a PNG reference uploaded under the user's folder, so that `download` and the media-type check pass (`scenes.ts:152-177`). Seed 59 or 60 `scene_attempts` rows through the user's own session.
- **CI:** the `smoke` job already starts local Supabase, writes `.env`, and runs `npm test` (`.github/workflows/ci.yml`), so a new `tests/*.test.ts` runs there without workflow changes.

## Code References

- `src/pages/api/scenes/index.ts:24-28,45-55,68-139` - route; error mapping; no budget logic of its own
- `src/lib/services/scenes.ts:95-135` - Supabase attempt store (count is RLS-scoped, no owner filter)
- `src/lib/services/scenes.ts:181-199,216-236` - loop call; early return before upload/insert
- `src/lib/services/sceneAttempts.ts:19,120-200` - attempt cap, per-round daily check, fatal vs continuing errors
- `src/lib/scenes-constants.ts:8,11,14` - 3 / 60 / 24 h
- `src/lib/services/ai/openrouter.ts:89-93,164-167` - single `fetch` edge; cost-lookup extra call
- `src/components/scenes/SceneGenerator.tsx:95-99,222` - stale scene shown alongside an error
- `supabase/migrations/20261011055613_scene_attempts.sql:53-57,62-93` - RLS + column grants, no lock
- `tests/scene-attempts.test.ts:86-89,156-167,263-287` - loop unit tests with in-memory store
- `tests/isolation.test.ts:336-442` - attempts tamper cases (delete / created_at / owner_id)
- `tests/ai-services.test.ts:16-51` - fetch-stub and judge-completion helpers to reuse
- `vitest.config.ts` - standalone; no `@` or `astro:env` resolution

## Architecture Insights

- Budget enforcement lives in a pure loop with injected dependencies. The route is a thin mapper. The untested seam is the real `AttemptStore` (`supabaseAttemptStore`) together with RLS.
- One network edge: every provider call goes through `send()` in `openrouter.ts`. The global `fetch` is shared with Supabase, so a stub has to route by URL.
- The services deliberately avoid `astro:env` and `@/` so that Vitest can import them (`scenes.ts:3`). The route does not, which is why route tests need the two aliases.

## Historical Context (from prior changes)

- `context/archive/2026-10-10-judge-verified-scene/plan.md:44` - "No concurrency lock … accepted". **Supported** by the current code (no lock exists).
- `context/archive/2026-10-10-judge-verified-scene/reviews/impl-review.md:84` - "overshoot is at most N−1 attempts (not 3N)". **Supported** for N requests started at 59 counted rows. The derivation is in #4 above.
- `context/archive/2026-10-10-judge-verified-scene/reviews/impl-review.md:88` - F4: an `accepted` attempt can exist without a `scenes` row (upload or insert failed after acceptance). It is relevant to #2 only as a non-leak: no image is returned on that path (`scenes.ts:220-222,237-249`).
- `context/archive/2026-10-03-generate-scene-by-name` - pre-judge behaviour, which saved every image. This is the origin of interview Q2.

## Related Research

Not applicable. No other `research.md` covers the scenes route.

## Decisions (2026-10-12, user)

- **#4 concurrency:** test the accepted bound (rows ≤ 59 + N, ≤ 1 generate call per request, never 3N). No atomic-cap fix in this change. The test-plan §2 #4 wording has been backported.
- **Stale image (#2):** fix `SceneGenerator` in this change (clear the previous scene on a failed submit) as a small sub-phase. Assert it in the Phase 4 e2e.
- **Backport:** done. §2 Risk #4 wording plus the Response Guidance cells for #1, #2 and #4 now match this research.

## Open Questions

1. ~~**#4 concurrency:**~~ resolved, see Decisions. accept the bounded overshoot and backport the test-plan wording, or open a separate change for an atomic cap (trigger + advisory lock) and test "≤ 60" there?
2. ~~**Stale image in the UI (#2):**~~ resolved, see Decisions. fix `SceneGenerator` (clear `scene` on a failed submit) now as a small product fix, or record it and assert it in the Phase 4 e2e?
3. **Session seam:** a real SSR cookie jar (recommended; keeps `src/lib/supabase.ts` under test) or `vi.mock("@/lib/supabase")` (simpler)? Either is valid. The plan should pick one.
