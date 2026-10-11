<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Judge-verified scene (S-03)

- **Plan**: context/changes/judge-verified-scene/plan.md
- **Scope**: Full plan
- **Reviewed phases**: 1, 2, 3
- **Date**: 2026-10-11
- **Verdict**: APPROVED
- **Findings**: 0 critical, 2 warnings, 3 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Notes:
- **Scope Discipline.** The `judge.ts` accessories rule is outside the plan's original scope. The user decided on it during manual check 2.6 and it is recorded in `change.md` Notes. It is limited to that one rule.
- **Plan Adherence, accepted extras.** Two small additions are not in the plan:
  - a failed `countSince` returns `db_failed` without a paid call;
  - an unexpected error is recorded as `internal` and rethrown, so the route returns 500.

  Both match the plan's intent.
- **Daily-cap bypass.** No bypass through PostgREST was found. The revoke plus the column grants block delete and any rewrite of `created_at`, `owner_id`, `request_id` or `attempt_number`. Inserted rows can only raise the count.
- **Success Criteria.** All automated criteria from Phases 1–3 were re-run on 2026-10-11 and passed:
  - db reset;
  - isolation 42/42;
  - loop 19/19;
  - ai+scenes 29/29;
  - lint;
  - astro check;
  - full suite 90/90;
  - build;
  - smoke against a preview.

  The user confirmed all manual rows (1.5, 2.6, 3.6–3.10) in-session.

## Findings

### F1 — Paid judge or generator cost is lost when the response fails to parse

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/services/sceneAttempts.ts:168-176; src/lib/services/ai/judge.ts:123-148; src/lib/services/ai/imageGenerator.ts:53-56
- **Detail**: `openRouterRequest` resolves `costUsd` before parsing.
  - When `parseJudgeContent` throws (`bad_response` / `content_filtered`), or the generator response has no `b64_json`, the paid cost is dropped.
  - The loop's catch block records only `generateCost` (`null` for a generator parse failure).
  - So `scene_attempts.cost_usd` and `scenes.cost_usd` undercount on the retry path, which is the path that costs money.
  - Rows left `pending` by a dead Worker also keep `cost_usd = null`.
- **Fix A ⭐ Recommended**: `AiProviderError` gets an optional `costUsd`. `generateScene`/`judgeScene` set it when the HTTP call succeeded but parsing failed, and the loop adds it to the attempt cost.
  - Strength: costs become exact on every path where the provider billed; the change is small and local to the AI services and the loop catch.
  - Tradeoff: touches `openrouter.ts`, `judge.ts`, `imageGenerator.ts` and their tests, outside the S-03 files.
  - Confidence: HIGH — `costUsd` is already in hand at the throw site.
  - Blind spot: whether OpenRouter actually bills a `content_filter` finish; it probably does.
- **Fix B**: Accept the undercount and document that `cost_usd` excludes failed-parse calls.
  - Strength: zero code.
  - Tradeoff: cost data for judge tuning and spend tracking is wrong on exactly the failure cases.
  - Confidence: MED — the share of bad_response calls is unknown.
  - Blind spot: real failure rate in production.
- **Decision**: SKIPPED — user chose to skip during triage

### F2 — Provider-error logs omit attempt count and cost

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/pages/api/scenes/index.ts:125-129
- **Detail**: The plan says "`logError` includes the attempt count and total cost". Only the `{ok:false}` path does. When the loop rethrows an `AiProviderError` (a fatal abort, or 3 provider failures), the log has no attempts or cost, so up to 3 paid calls are invisible in Workers logs. Manual check 3.10 passed via the `no_matching_result` path.
- **Fix**: Attach `attempts`/`totalCostUsd` to the rethrown error (or log them in the loop just before rethrowing) and include them in the route's `AiProviderError` log.
- **Decision**: FIXED — attempts/totalCostUsd attached to the rethrown AiProviderError (sceneAttempts.ts) and logged in the route; asserted in tests/scene-attempts.test.ts

### F3 — Parallel requests can overshoot the daily cap

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/services/sceneAttempts.ts:116-125
- **Detail**: Count and insert aren't atomic. N simultaneous requests at count 59 can each insert one row. Every later round re-checks and stops, so the overshoot is at most N−1 attempts (not 3N). The plan explicitly accepted this ("No concurrency lock").
- **Fix**: Accept as planned; revisit with a `BEFORE INSERT` trigger using an advisory lock if abuse appears.
- **Decision**: SKIPPED — user chose to skip during triage

### F4 — `accepted` attempt can exist without a `scenes` row

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/services/scenes.ts:191-240; docs/reference/contract-surfaces.md (Table scene_attempts)
- **Detail**: The attempt is finished as `accepted` before upload and insert. If either fails (`upload_failed`/`db_failed`), an `accepted` row points at a `request_id` with no scene. The docs say `request_id` "equals scenes.id of an accepted request", which is then not always true.
- **Fix**: Reword the docs and migration comment: "accepted by the judge; a `scenes` row with this id exists only if saving succeeded".
- **Decision**: SKIPPED — user chose to skip during triage

### F5 — Outcome columns are self-reported

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261011055613_scene_attempts.sql:76-93
- **Detail**: The owner can insert rows with any `status`/`cost_usd`, and can update the outcome columns. This was decided in planning, and the cap is unaffected. It does mean `scene_attempts` isn't a trustworthy source for cost or audit reporting.
- **Fix**: Add one sentence to contract-surfaces.md saying `status`/`cost_usd`/`reasons` are user-writable, so use Workers logs or provider billing for authoritative spend.
- **Decision**: SKIPPED — user chose to skip during triage
