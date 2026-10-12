# Route Cost and Outcome Guards (Test Phase 1) — Plan Brief

> Full plan: `context/changes/testing-route-cost-guards/plan.md`
> Research: `context/changes/testing-route-cost-guards/research.md`

## What & Why

These are the first route-level tests for `POST /api/scenes`. They prove three things through the real route, the real Supabase RLS and an OpenRouter stub at the `fetch` edge:
- scene generation cannot exceed its cost budgets (3 attempts per request, 60 per rolling 24 h);
- exhausting all attempts never saves or shows an image;
- concurrent requests stay within the overshoot the S-03 design accepted.

These are test-plan risks #1, #2 and #4: uncapped OpenRouter spend and the "image despite rejection" failure the team has already seen once.

## Starting Point

The budget logic lives in `runVerifiedGeneration` and is unit-tested only with an in-memory store. The real RLS-scoped count, the route wiring and the "no row / no file on exhaustion" outcome have no tests. Delete and backdate tampering is already covered by `tests/isolation.test.ts`. The UI keeps showing an old image after a later failure.

## Desired End State

`npm test` (also in the CI smoke job) runs `tests/scenes-route.test.ts`, which calls the real exported `POST` with a cookie session. A regression in the cap, the window, RLS scoping, the fatal-error abort, the exhaustion leak or the concurrency bound fails a test with a specific assertion. After a failed generation, the `/scenes` page shows only the error. Test-plan §6.2 documents the reusable route-test recipe.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| Test layer | Integration: real route + local Supabase + OpenRouter stubbed at `fetch` | Cheapest layer that covers the untested wiring and RLS-scoped count | Research |
| Concurrency expectation | Assert the accepted bound 60 ≤ rows ≤ 59+N, generate calls = rows−59 | "≤ 60" contradicts the accepted no-lock design and would fail or flake | Research (user decision) |
| Delete/backdate | Not repeated; already in `isolation.test.ts` | It already attempts the writes, so a repeat adds nothing | Research |
| Stale image in UI | Fix in this change; automated assertion in Phase 4 e2e | Small product fix; no React test setup exists yet | Research (user decision) |
| Session seam | Real `@supabase/ssr` cookie jar; fallback mock of `@/lib/supabase` only | Keeps the client factory under test; never mock services | Plan |
| 429 assertion | Always assert `error.kind` (`daily_limit` vs `rate_limit`) | The provider rate limit also maps to 429 | Research |
| Fixtures | Fresh accounts per test; attempts seeded via the user's own session | Attempts can't be deleted; insert with explicit `created_at` is allowed | Research |
| Concurrency N | 5 requests, ~50 ms stub delay | Overlapping requests in a short, deterministic-bound test | Plan |

## Scope

**In scope:**
- Vitest aliases (`@`, `astro:env/server`)
- Route harness (`tests/support/`)
- `tests/scenes-route.test.ts`: positive control, 401, daily limit (at limit, limit − 2, cross-account, 24 h), per-request cap (reject / upstream / fatal), exhaustion leak check, concurrency bound
- `SceneGenerator` fix
- Test-plan §6.2 / §6.6

**Out of scope:**
- An atomic cap (trigger or lock)
- Middleware tests
- React component tests
- CI workflow changes
- Judge quality (test-plan Phase 2)
- e2e (test-plan Phase 4)

## Architecture / Approach

The test imports `POST` from `src/pages/api/scenes/index.ts`. It builds a `Request` carrying a cookie header from an SSR cookie jar and sets `locals.user` itself. A URL-routing `fetch` stub answers `openrouter.ai` (counting `/images` and `/chat/completions` calls) and forwards everything else to the real `fetch`, so Supabase stays real. Assertions read back rows and files through the user's own client.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Harness + positive control | Route importable; accepted-scene control proves real writes | SSR cookie encoding brittle → mock-factory fallback |
| 2. Budget & exhaustion (#1, #2) | Daily/window/RLS/per-request/exhaustion assertions | Fixture inserts with `created_at` (verified allowed) |
| 3. Concurrency bound (#4) | Parallel-request bound test | Timing; the bound holds in every interleaving |
| 4. Stale-image fix | UI clears old scene on submit | Manual check only until Phase 4 e2e |
| 5. Cookbook | §6.2 recipe + §6.6 note | — |

**Prerequisites:** Docker; `npx supabase start` and `npx supabase db reset`; `.env` with local `SUPABASE_URL` and `SUPABASE_KEY`.
**Estimated effort:** about 1–2 sessions. Phase 1 is the bulk; the rest are short.

## Open Risks & Assumptions

- `@supabase/ssr` cookie serialisation may need care (chunked or `base64-` cookies). The fallback is the documented `@/lib/supabase` mock.
- `vi.stubGlobal("fetch")` must forward non-OpenRouter URLs, or the Supabase calls break silently.

## Success Criteria (Summary)

- Each mutation (`>=`→`>`, upload before the verdict, cap check only on round 1) is caught by a specific route test.
- Exhaustion provably leaves no `scenes` row and no file, and the UI shows no stale image.
- The next route test (e.g. the S-04 gallery) follows §6.2 without new harness work.
