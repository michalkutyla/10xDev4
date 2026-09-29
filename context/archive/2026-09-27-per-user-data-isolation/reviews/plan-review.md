<!-- PLAN-REVIEW-REPORT -->
# Plan Review: Per-user data & image isolation (F-01)

- **Plan**: context/changes/per-user-data-isolation/plan.md
- **Mode**: Deep
- **Date**: 2026-09-29
- **Verdict**: SOUND
- **Findings**: 0 critical, 1 warning, 0 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| End-State Alignment | PASS |
| Lean Execution | PASS |
| Architectural Fitness | PASS |
| Blind Spots | WARNING |
| Plan Completeness | PASS |

## Grounding

7/7 existing paths ✓ (4 files the plan creates confirmed absent: `supabase/migrations/`, `tests/`, `vitest.config.ts`, `docs/`), 4/4 symbols ✓ (`createClient` in `src/lib/supabase.ts`, `storage-api` exclusion at `.github/workflows/ci.yml:41`, `enable_confirmations = false` in `supabase/config.toml`, vite 8.3.0 vs vitest 5.0.2 peer `^6.4.0 || ^7.0.0 || ^8.0.0`), brief↔plan ✓, Progress↔Phases 13/13 ✓. The riskiest claims were checked by the reviewer directly (small repo), not by a subagent.

## Findings

### F1 — Storage rule snippet doesn't say which clause each operation needs

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Blind Spots
- **Location**: Phase 1 — Migration contract; Phase 2 — Isolation test
- **Detail**: The plan shows one `using (...)` expression for all four `storage.objects` rules. INSERT rules accept only `with check`, so a `using` clause there is a SQL error. UPDATE rules need both `using` and `with check`. Supabase's `move` is an UPDATE of the file path, so with `using` alone, A could move its own file into `<B.id>/...` and plant files in B's folder. The test doesn't cover moving files, so this gap would pass.
- **Fix**: Say which clause each storage operation uses (select/delete: `using`; insert: `with check`; update: `using` + `with check`, same expression), and add a test case where A tries to move its file to `<B.id>/references/x.png`, which must fail.
- **Decision**: ACCEPTED — risk acknowledged; handle during implementation.
