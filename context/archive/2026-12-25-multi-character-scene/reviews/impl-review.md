<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Multi-character scene (S-06)

- **Plan**: context/changes/multi-character-scene/plan.md
- **Scope**: Full plan
- **Reviewed phases**: 1, 2, 3, 4
- **Date**: 2026-12-26
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 3 warnings, 7 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | WARNING |

Automated gates on fbc557e:
- `npm test`: 202/202
- lint: clean
- `astro check`: 0 errors
- build: OK
- `npx playwright test`: 8/8

Manual checks left open: 1.5 (judge re-check failed, risk accepted) and 2.7 (skipped; the backfill was verified with psql). Both are recorded in change.md.

## Findings

### F1 — The daily cap counts rounds, not paid calls

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/services/sceneAttempts.ts:161-213, src/lib/scenes-constants.ts (DAILY_ATTEMPT_LIMIT)
- **Detail**: One row per round. With 5 characters a round is 1 generate plus 5 judges, about $0.083 compared with $0.04 at N=1, so the worst-case daily spend per user roughly doubles to triples under the same 60 cap. The plan chose this on purpose (plan.md:268).
- **Fix A ⭐ Recommended**: Accept as a known risk and revisit with S-08 or the cost dashboard.
  - Strength: Matches the plan's decision; at MVP scale it is a matter of a few dollars.
  - Tradeoff: The worst-case spend ceiling is higher.
  - Confidence: MED — real usage of N>1 is unknown.
  - Blind spot: No per-user spend telemetry yet.
- **Fix B**: Weight the cap: count a round as ceil(N/2) attempts, or cap on summed cost_usd.
  - Strength: Bounds spend, not rounds.
  - Tradeoff: New semantics, test changes, and a less intuitive "attempts left".
  - Confidence: MED.
  - Blind spot: The UX of the exhaustion message.
- **Decision**: PENDING

### F2 — Cost lookup is cancelled with the request, so paid calls lose their cost

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/services/ai/openrouter.ts:180-185
- **Detail**: `lookupGenerationCost` receives `options.signal`. If the client aborts right after a paid generate or judge, the lookup is cancelled and `cost_usd` is stored as null for spend that already happened.
- **Fix**: Do not pass `signal` to `lookupGenerationCost`; it has its own short timeout.
- **Decision**: PENDING

### F3 — Fieldset aria-describedby points at a hint that disappears on error

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/scenes/SceneGenerator.tsx:127,166-172
- **Detail**: When the validation error shows, `#characters-hint` is not rendered, so the fieldset describes nothing and the error is not tied to the group. A minor drift from the plan: the hint is always visible, not only at the limit.
- **Fix**: Give FieldError an id and point aria-describedby at the error when it is present, otherwise at the hint.
- **Decision**: PENDING

### F4 — Production deploy: the migration and the Worker must go out together

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261226212839_scene_characters.sql:117-127
- **Detail**: The old Worker breaks against the new schema, and the new Worker breaks against the old schema. This is documented in the plan's "Critical Implementation Details" and "Migration Notes". It is still a pending human step, bundled with the undeployed S-09 and the auth fix.
- **Fix**: None in code. The human applies the migration and runs `wrangler deploy` back to back.
- **Decision**: PENDING

### F5 — Two-step write and pending-row gaps

- **Severity**: 💬 OBSERVATION
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/services/scenes.ts:302-309,396-422; src/lib/services/sceneAttempts.ts:146-159
- **Detail**: Two gaps remain.
  - If the link insert fails and the compensating delete also fails, a scene is left with no links: an accepted attempt with a nameless card.
  - In workerd an abort leaves the round row `pending` (see change.md 3.6).
  Both are pre-existing in kind.
- **Fix**: Accept for the MVP. Later: an RPC that inserts the scene and its links in one transaction, plus a sweep of stale `pending` rows.
  - Strength: No new moving parts now.
  - Tradeoff: Rare orphan or pending rows.
  - Confidence: HIGH — both paths need a second failure or a disconnect.
  - Blind spot: How often workerd is cut off in production.
- **Decision**: PENDING

### F6 — The per-character e2e reject marker is never exercised by a spec

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: tests/e2e/mocks/openrouter-mock.mjs:20,130
- **Detail**: `[e2e:judge-rejects:<Name>]` is implemented through a PNG tEXt chunk but no spec uses it. It was verified only by a manual mock run.
- **Fix**: Add a spec "one character rejected → no image, failure message" when it is useful, or accept it as unused plumbing.
- **Decision**: PENDING

### F7 — Multi-character round reasons are prefixed with the character name

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/services/ai/judge.ts:270-277
- **Detail**: For N>1, `scene_attempts.reasons` entries become `"Name: feature: evidence"`. This is not in the plan. It is harmless, and N=1 is unchanged.
- **Fix**: Document it in contract-surfaces.md (`scene_attempts.reasons`).
- **Decision**: PENDING

### F8 — scene_characters.position has no DB check constraint

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: supabase/migrations/20261226212839_scene_characters.sql:66
- **Detail**: The sibling migrations keep domain checks in the DB (`attempt_number >= 1`, the prompt length check). Here `position` accepts any smallint through direct PostgREST writes, which affects only the owner's own data.
- **Fix**: Add `check (position >= 0 and position < 5)` in a new migration, or skip it.
- **Decision**: PENDING

### F9 — Reference downloads run sequentially

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/services/scenes.ts:189-204
- **Detail**: Up to 5 storage round-trips happen one after another before the first paid call. This is small compared with a 30-80 s generation.
- **Fix**: Use `Promise.all`, or skip.
- **Decision**: PENDING

### F10 — The spike's judge-only mode and Sonnet override are uncapped paid calls

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/pages/api/spike/generate.ts:47-49,147-158
- **Detail**: Any signed-in user can make up to 5 judge calls per request, with no attempt row and no cap, when `SPIKE_ENABLED=true`. Production is off (404 verified in F-03). The local `.dev.vars` still has `true`.
- **Fix**: Set `SPIKE_ENABLED=false` in `.dev.vars` and keep it unset in production.
- **Decision**: PENDING
