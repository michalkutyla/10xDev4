<!-- PLAN-REVIEW-REPORT -->
# Plan Review: Image Provider Spike (F-02)

- **Plan**: context/changes/image-provider-spike/plan.md
- **Mode**: Deep
- **Date**: 2026-10-03
- **Verdict**: REVISE
- **Findings**: 0 critical, 3 warnings, 3 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| End-State Alignment | PASS |
| Lean Execution | PASS |
| Architectural Fitness | PASS |
| Blind Spots | WARNING |
| Plan Completeness | WARNING |

## Grounding
7/7 paths ✓, new files absent as expected ✓, contract surfaces: none touched ✓, brief↔plan ✓, Progress↔Phase 24/24 ✓

Verified against installed versions: astro 7.3.2, @astrojs/cloudflare 14.3.1, vite 8.3.0, vitest 5.0.2, wrangler 4.131.1.

## Findings

### F1 — Unit tests can't resolve the `@/` alias; Buffer types are transitive

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Completeness
- **Location**: Phase 1 — §3 types, §4 client, §7 tests
- **Detail**:
  - The services import `@/types`.
  - `vitest.config.ts` has no `resolve.alias` and no `tsconfigPaths`.
  - Vite 8 defaults `resolve.tsconfigPaths` to false (`node_modules/vite/dist/node/index.d.ts:2719-2723`), so criterion 1.1 would fail on import.
  - `@types/node` (needed for `Buffer` in astro check) is only a transitive dependency.
- **Fix**: In Phase 1, add `resolve: { tsconfigPaths: true }` to `vitest.config.ts` and run `npm i -D @types/node`.
- **Decision**: PENDING

### F2 — Strict schema can't express "exactly one check per feature" as an array

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Completeness
- **Location**: Phase 1 — §6 Judge
- **Detail**:
  - The plan requires an array with exactly one check per `JudgeFeature`.
  - JSON Schema strict mode cannot enforce one entry per enum value in an array, so a duplicate or missing feature is only caught at runtime as `bad_response`.
- **Fix**:
  - The schema becomes an object keyed by feature, with 7 required properties, each `{ result, evidence }`, and `additionalProperties: false`.
  - `judgeScene` maps it to `FeatureCheck[]`, so the public contract is unchanged.
- **Decision**: PENDING

### F3 — Script call will get 403 without an exact `Origin` (CSRF checkOrigin)

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Blind Spots
- **Location**: Phase 3 — §1 spike-client `callSpike`
- **Detail**:
  - `security.checkOrigin` defaults to true (`astro/dist/core/config/schemas/defaults.js:44`).
  - It checks multipart/form-data on endpoints (`core/app/origin-check.js:2-6`) and requires `Origin` to equal `url.origin` exactly.
  - The plan specifies this only for `signIn`. A manually set Content-Type would also break the multipart boundary.
- **Fix**: The `callSpike` contract sends `Origin: <BASE_URL without trailing slash>` and the cookie header, and does not set Content-Type for FormData.
- **Decision**: PENDING

### F4 — `SPIKE_ENABLED` other than exactly "true"/"false" fails at read time

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Blind Spots
- **Location**: Phase 3 — §2 Production run
- **Detail**:
  - `booleanValidator` accepts only the strings "true" and "false" (`astro/dist/env/validators.js:90-91`).
  - Any other value throws when the variable is read (`astro/templates/env.mjs:25-33`), so the route returns 500 instead of 404.
- **Fix**: State in Phase 3 and in `.env.example` that the value must be exactly `true` or `false`.
- **Decision**: PENDING

### F5 — Cost fallback has no rule for when it fails

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Blind Spots
- **Location**: Critical Implementation Details — Cost source
- **Detail**: If the generation lookup fails or is not available yet, the plan doesn't say whether the attempt fails. The image has already been generated and paid for by then.
- **Fix**:
  - On lookup failure, set `costUsd: null` and log a warning; the attempt does not fail.
  - The bake-off budget counts null as the list-price estimate ($0.067 Gemini / $0.013 gpt-image medium).
- **Decision**: PENDING

### F6 — Criterion 3.2 is marked Automated but needs a server, keys and money

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Completeness
- **Location**: Phase 3 — Success Criteria / Progress 3.2
- **Detail**: `BASE_URL=http://localhost:4321 npm run spike` needs a running dev server, `OPENROUTER_API_KEY`, account credentials and real credits. An unattended runner would treat it as automated.
- **Fix**: Move 3.2 to Manual, and add a key-free automated check: `node --check scripts/spike-client.mjs scripts/spike-call.mjs`.
- **Decision**: PENDING
