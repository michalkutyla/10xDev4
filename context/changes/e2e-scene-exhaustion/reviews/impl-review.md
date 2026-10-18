<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: E2E test for risk #2 — judge exhaustion shows no image

- **Plan**: context/changes/e2e-scene-exhaustion/plan.md
- **Scope**: Full plan (Phase 1 of 1)
- **Reviewed phases**: 1
- **Date**: 2026-10-18
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 2 warnings, 6 observations

> Note: the plan is retroactive (written after a standalone `/10x-e2e #2` run), so Plan Adherence checks the code against the contract agreed in that session, not against an up-front plan.

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | WARNING |

Automated criteria run during review: `npm run lint` exit 0; `npx astro check` 0 errors / 0 warnings; `npm test` 127/127; `npx playwright test tests/e2e/scene-exhaustion-shows-no-image.spec.ts` green from a cold server; residue query 0 characters / scenes / files (auth users + attempt rows remain, as accepted). Manual 1.6 (user reviews the production diff and config change) is pending.

## Findings

### F1 — A reused server bypasses the mock and spends real OpenRouter money

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: playwright.config.ts:35-50
- **Detail**: Both `webServer` entries use `reuseExistingServer: !process.env.CI`. If a preview from a normal build (or `astro dev`) already listens on the E2E port, Playwright reuses it and `point-build-at-mock.mjs` never runs. The spec then calls the real OpenRouter with the real key (1 accepted generate + judge, then 3 rejected rounds; the reject marker has no effect on the real provider) before failing. The mock entry has the same gap: anything on 3199 that answers GET 200 counts as "the mock". Cost overrun is the project's top risk (#1). Today it is avoided only because `E2E_PORT=4322` keeps clear of the dev server on 4321.
- **Fix A ⭐ Recommended**: Have the spec prove the mock is in the path. The mock counts requests and exposes `GET /__e2e/calls`; the spec reads the count before and after the first generation and asserts it rose, and the mock's GET `/` returns an identifying body that a setup check verifies.
  - Strength: Stays inside `/10x-e2e`'s ownership (the mock and spec); keeps fast local re-runs with `reuseExistingServer`.
  - Tradeoff: Detects the leak after the first real generate + judge call (about 2 paid calls), not before.
  - Confidence: MED — catches both wrong-server cases, but only after the first request.
  - Blind spot: A reused server that happens to point at an old mock instance passes the check.
- **Fix B**: Set `reuseExistingServer: false` on the app entry, so every run builds fresh and runs the prep step.
  - Strength: Removes the bypass entirely; no paid call is possible from a stale or foreign server.
  - Tradeoff: Every local run pays a full build (~10 s), and it changes a field `/10x-e2e-setup` owns and records in `test-stack.md` (needs a setup re-run to stay in sync). A foreign process on the port then fails the run with "port in use" instead of being reused.
  - Confidence: HIGH — Playwright refuses to start when the port is taken and reuse is off.
  - Blind spot: Doesn't cover the mock port (3199) being taken by something else.
- **Decision**: PENDING

### F2 — Two hydration strategies; the new one lives inside the spec

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: tests/e2e/scene-exhaustion-shows-no-image.spec.ts:30-33
- **Detail**: `waitForHydration` (Astro island signal) is defined locally in the spec, while `auth.setup.ts` solves the same race with a `toPass` retry. The next spec will copy whichever it sees. The skill's own guidance says to keep the DOM-query helper in one place next to the seed.
- **Fix**: Move `waitForHydration` to `tests/e2e/support/hydration.ts` and import it; keep `toPass` only for idempotent submits (sign-in) and note that rule in the helper's comment.
- **Decision**: PENDING

### F3 — File cleanup is not read back

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: tests/e2e/support/fresh-account.ts:74-79
- **Detail**: Rows get a zero-count read-back, but files are trusted from the length of `storage.remove()`'s result. The plan's criterion says "0 … files". The review-time DB query confirmed 0 files, but the test itself doesn't prove it.
- **Fix**: After removal, `list()` the account's `scenes/` and `references/` prefixes and assert both are empty.
- **Decision**: PENDING

### F4 — Empty or trailing-slash `OPENROUTER_BASE_URL` builds broken URLs

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/services/ai/openrouter.ts:144,162
- **Detail**: `options.baseUrl ?? OPENROUTER_BASE_URL` accepts `""` (a blank `OPENROUTER_BASE_URL=` line in `.dev.vars` or a Worker secret) and produces relative-URL fetches, so every generation fails. A trailing slash yields `//images`.
- **Fix**: Normalize once in the route: treat empty as unset and strip trailing slashes (`OPENROUTER_BASE_URL?.replace(/\/+$/, "") || undefined`).
- **Decision**: PENDING

### F5 — Fixture PNGs duplicated; mock depends on the judge's image order

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: tests/e2e/support/fresh-account.ts:9-12, tests/e2e/mocks/openrouter-mock.mjs:16-19,49-51
- **Detail**: The green PNG is copied into two files, and `route-harness.ts` has a third PNG constant. The mock's verdict uses `endsWith(REJECT_PNG)` on the 2nd `image_url`, an implicit coupling to `judge.ts` putting the reference first and the candidate second.
- **Fix**: Export ACCEPT/REJECT PNGs from one module (e.g. `tests/e2e/mocks/fixtures.mjs`), import it in the mock and the helper, and comment the image-order dependency at `judgeCandidate`.
- **Decision**: PENDING

### F6 — Three names for the mock's address

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: playwright.config.ts:14-15,38,49; tests/e2e/mocks/*.mjs
- **Detail**: `E2E_OPENROUTER_MOCK_PORT` (config), `OPENROUTER_MOCK_PORT` (mock), `OPENROUTER_MOCK_URL` (prep step). It works because the config translates them, but it's easy to misconfigure when running a piece by hand.
- **Fix**: Use the `E2E_` prefix everywhere (`E2E_OPENROUTER_MOCK_PORT`, `E2E_OPENROUTER_MOCK_URL`).
- **Decision**: PENDING

### F7 — The built output stays pointed at the mock after an E2E run

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: tests/e2e/mocks/point-build-at-mock.mjs:13
- **Detail**: After a run, `dist/server/.dev.vars` points at the mock with a dummy key. A manual `npm run preview` without a rebuild fails every generation with a network error that's hard to trace. It is never deployed (wrangler serves `dist/client`, and `.dev.vars` isn't uploaded), so this affects only local debugging.
- **Fix**: Have the prep script print a one-line notice ("dist/ now points at the OpenRouter mock — rebuild before a manual preview").
- **Decision**: PENDING

### F8 — No local-only guard before creating throwaway accounts

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: tests/e2e/support/fresh-account.ts:29-40
- **Detail**: Every run leaves one auth user plus attempt rows, which is accepted locally. If `SUPABASE_URL` ever pointed at a shared or hosted project (there is a `.env.hosted` in the repo), the throwaway users would pile up there. The route tests already refuse non-local URLs.
- **Fix**: Throw in `signUpFreshAccount` unless `SUPABASE_URL`'s host is `localhost` or `127.0.0.1`, mirroring the route harness.
- **Decision**: PENDING
