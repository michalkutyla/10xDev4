<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Create Character

- **Plan**: context/changes/create-character/plan.md
- **Scope**: Full plan
- **Reviewed phases**: 1, 2, 3
- **Date**: 2026-10-03
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 3 warnings, 6 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | WARNING |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Success criteria were re-run on HEAD (198af60). Lint passes, with `test-plan/` excluded (see the note). `astro check` reports 0 errors. Build passes. `npm test` passes 47/47. `npm run smoke` passes 13/13 against a local preview. All 21 Progress rows are `[x]` with SHAs, and the user confirmed every manual row in-session.

Note: run as-is, `npm run lint` reports 23 errors. They are all in the untracked `test-plan/` directory, which is not part of this change, so CI is unaffected. The lint gate will keep failing locally until that directory is ignored or removed.

## Findings

### F1 — Request body is fully buffered before the 4 MB check

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/pages/api/characters/index.ts:32
- **Detail**: `request.formData()` reads the whole multipart body into memory before zod checks the 4 MB limit. Cloudflare accepts request bodies up to 100 MB on Free/Pro, and a Worker isolate has 128 MB. A signed-in user could exhaust that memory with one oversized POST. The spike route used the same pattern, but it is off by default; this one is a product route.
- **Fix**: Before `formData()`, reject a missing `Content-Length` or one larger than `MAX_REFERENCE_BYTES` plus about 64 KB of multipart overhead, using `backWithError` and the existing size message.
- **Decision**: PENDING

### F2 — Row without an image can survive, and blocks the name

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/services/characters.ts:57-98
- **Detail**: The row is inserted first and the file uploaded second, and the only compensation is a delete. If the Worker dies between the insert and the upload, the delete never runs: a CPU or wall-time limit, an isolate eviction, or a client abort that cancels the request can each cause this. A failed delete is only logged. Either way a row with no file remains: the list shows "No image", and the unique index blocks that name until S-05 adds delete. The doc comment at line 59 says "no character points at a missing file", which overstates the guarantee. The plan accepted the brief window (Critical Implementation Details) and listed the failed-delete case as a risk in the brief, but not the Worker-dies case.
- **Fix A ⭐ Recommended**: Accept as a risk until S-05. Correct the comment so it describes best-effort compensation, and add a note to S-05's roadmap item that delete must work for characters without an image.
  - Strength: The orphan is visible ("No image"), confined to the user's own data, and S-05 already plans delete, so the fix has a home.
  - Tradeoff: Until S-05, an affected user cannot reuse that name.
  - Confidence: HIGH — this failure needs a Worker death mid-request, which is rare at MVP scale.
  - Blind spot: We have not measured how often uploads fail in production.
- **Fix B**: Add a `pending` state now. Insert with `status = 'pending'`, flip it to `ready` after the upload, and have the list and the uniqueness rule ignore pending rows older than N minutes.
  - Strength: Removes the name lock without waiting for S-05.
  - Tradeoff: A new column, a partial unique index and changed list logic; it widens S-01's scope.
  - Confidence: MED — a partial unique index with a time condition is not expressible directly, so it needs a cleanup step anyway.
  - Blind spot: How S-02 would treat pending characters when looking them up by name.
- **Decision**: PENDING

### F3 — Database name check is weaker than the app rule

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261003132858_characters.sql:35
- **Detail**: `btrim(name)` with no second argument strips only ASCII spaces, while zod's `.trim()` strips all whitespace (tab, newline, NBSP, …). The app path is safe, because anything zod accepts also passes the DB check. But a user calling PostgREST directly with their own session, which RLS permits, can store `"\tBartek"`. That passes the check and gets around the case-insensitive uniqueness that S-02's lookup by name relies on. The plan decided the database enforces the name rule ("enforced here, not only in app code").
- **Fix**: Add a migration that replaces `characters_name_check` with one that rejects any leading or trailing whitespace, e.g. `name !~ '^\s|\s$'`, keeping the 1–50 length. Add one isolation test that inserting `"\tBartek"` fails with 23514.
- **Decision**: PENDING

### F4 — Bucket-wide 4 MB limit will also cap generated scenes

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261003132858_characters.sql:80
- **Detail**: This was a conscious choice, recorded in contract-surfaces.md and the plan brief. F-02 measured scenes at about 1.4 MB with Gemini at 1K. Other sizes or aspect ratios, or gpt-image output, could go over 4 MB and fail the upload after the generation has already been paid for.
- **Fix**: Make it an explicit input to the S-02 plan: either raise the bucket limit and keep the 4 MB reference cap in zod only, or compress scenes before upload.
- **Decision**: PENDING

### F5 — `image_path` is not tied to its owner in the database

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261003132858_characters.sql:36
- **Detail**: Through PostgREST, a user can set `image_path` to another user's path. Nothing leaks today, because signing runs under the user's session and storage RLS refuses it. It would matter if a future feature read `image_path` with elevated rights.
- **Fix**: Add `check (split_part(image_path, '/', 1) = owner_id::text)` in a follow-up migration, or note in contract-surfaces.md that `image_path` must not be trusted.
- **Decision**: PENDING

### F6 — `?error=` shows arbitrary text (content spoofing)

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/pages/characters.astro:9
- **Detail**: A crafted link can show any message inside the app's error box. It is escaped React text, so it is not XSS, and it is the same pattern as the existing auth pages.
- **Fix**: Pass error codes (`?error=duplicate_name`) and map them to fixed messages, or skip this for consistency with the auth pages.
- **Decision**: PENDING

### F7 — Duplicated reference constants and an unused re-export

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: src/pages/api/spike/generate.ts:14-15, src/lib/services/characters.ts:15
- **Detail**: The spike route still defines its own `REFERENCE_MEDIA_TYPES` and `MAX_REFERENCE_BYTES`. The service re-exports the constants, but nothing imports that re-export, because the form imports `characters-constants` directly.
- **Fix**: Have the spike import from `@/lib/characters-constants` and drop the unused re-export.
- **Decision**: PENDING

### F8 — Unplanned Supabase CLI upgrade

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Scope Discipline
- **Location**: package.json, package-lock.json
- **Detail**: The `supabase` devDependency went from `^2.23.4` to `^2.119.0` (lock: 2.118.0 → 2.119.0). The user approved this during Phase 1: with 2.118.0, `db reset` migrated local storage to the linked project's schema while running an older storage-api, so uploads failed with 42P10. It changes no app code. CI's `supabase/setup-cli` already uses `latest`.
- **Fix**: Add a short note in the plan's References (or a lesson) that a linked project's `supabase/.temp/storage-migration` pin requires a recent CLI locally.
- **Decision**: PENDING

### F9 — Name uniqueness ignores Unicode normalization and inner spaces

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261003132858_characters.sql:43
- **Detail**: `lower(name)` treats NFC and NFD "é" as different, and treats "Bar tek" and "Bar  tek" as different names. A user may see these as the same, and S-02's lookup by name may not match them as expected.
- **Fix**: Normalize in zod (`.normalize("NFC")` and collapse inner whitespace) and decide on the same rule for S-02's lookup.
- **Decision**: PENDING
