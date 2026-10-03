# Create Character Implementation Plan

## Overview

Roadmap slice S-01 (FR-002, minimal part of FR-004): a signed-in user creates a character with a name and exactly one reference image of its appearance, and sees a list of their own characters. This is the input that S-02 (`generate-scene-by-name`) will look up by name, so the name rule decided here also settles Open Roadmap Question 1.

## Current State Analysis

- The ownership pattern exists and is documented: `owner_id` contract, RLS one-policy-per-operation, private bucket `images` with path `<user_id>/<kind>/<file>` (`supabase/migrations/20260929073753_per_user_isolation.sql`, `docs/reference/contract-surfaces.md`). The only table is the test-only `isolation_probe`.
- The bucket has `allowed_mime_types` png/jpeg/webp but no `file_size_limit` (global local limit is 50 MiB, `supabase/config.toml:112`). F-02 explicitly deferred the size cap to S-01 (`context/archive/2026-10-01-image-provider-spike/research.md:145-146`).
- The F-02 spike endpoint already validates a reference with zod: png/jpeg/webp, non-empty, ≤ 4 MB (`src/pages/api/spike/generate.ts:15-27`). Production proof used a 43 KB reference with no memory issues (`spike-results.md:26-32`).
- Auth routes use form POST → `context.redirect(...?error=...)` (`src/pages/api/auth/signin.ts`), React form components with client-side validation (`src/components/auth/SignInForm.tsx`) rendered from Astro pages with `client:load`.
- `PROTECTED_ROUTES = ["/dashboard"]` (`src/middleware.ts:4`); `Topbar.astro` links only to Dashboard.
- `tests/isolation.test.ts` covers `isolation_probe` + storage with positive controls; `scripts/smoke.mjs:40-58` checks protected-route redirects for `/dashboard`.

## Desired End State

A signed-in user opens `/characters`, fills in a name and picks one image, submits, and lands back on `/characters` with the new character at the top of the list (name + thumbnail). Invalid input (empty/too long name, wrong type, > 4 MB file, duplicate name ignoring case and surrounding whitespace) returns to the page with a readable error and leaves no row and no file behind. A second account never sees, reads, or modifies the first account's characters or reference files. Anonymous users are redirected to sign in.

Verification: `npm test` (isolation cases for `characters`), `npm run smoke` (new `/characters` checks), lint, `astro check`, build, plus a manual pass in the browser.

### Key Discoveries:

- Ownership template to copy verbatim: `supabase/migrations/20260929073753_per_user_isolation.sql:31-73`.
- Contract doc to extend: `docs/reference/contract-surfaces.md` ("every new owned table gets cross-account cases").
- Validation constants to mirror: `src/pages/api/spike/generate.ts:15-27`.
- Error/redirect pattern: `src/pages/api/auth/signin.ts:11-20`; form pattern: `src/components/auth/SignInForm.tsx`.
- RLS denies select/update/delete silently and returns `42501` only on insert `with check` (`tests/isolation.test.ts:5-8`) — the new tests must assert on returned rows plus an owner re-read.

## What We're NOT Doing

- Editing or deleting characters, or replacing the reference image (S-05 `edit-delete-character`).
- More than one reference image per character (parked, PRD FR-002).
- Client-side resizing/compression of images; users with > 4 MB photos must shrink them themselves.
- Scene gallery / history (S-04).
- Generating scenes or calling AI providers (S-02/S-03).
- Background cleanup of orphaned files or rows beyond the in-request compensation.
- Pagination of the character list.

## Implementation Approach

Follow F-01 exactly for the data layer, then a thin service + one API route, then one Astro page with a React form. Ordering inside the create request is **row first, file second**: the row insert is where a duplicate name is caught, so a rejected name never touches storage. The file path is deterministic from the character id, so the app generates the id, computes the path, inserts both, then uploads. If the upload fails, the row is deleted (the owner's own RLS delete policy allows it).

Name rule: the server trims the name; the stored name is the trimmed value; uniqueness is per owner on `lower(name)`. So `"Bartek"` and `"bartek "` collide, while two different accounts can both have `"Bartek"`.

## Critical Implementation Details

- **State sequencing:** insert row → upload file → on upload failure delete row. For a brief moment a row exists without its file, so the list must tolerate a missing signed URL (render a placeholder, never crash the page).
- **Bucket-wide size limit:** `file_size_limit` is a bucket property, so 4 MB also applies to future `scenes` objects. F-02 measured generated scenes at ~1.4 MB (Gemini 1K), so this fits; record it in `contract-surfaces.md` so S-02 knows.

## Phase 1: Data model and isolation

### Overview

The `characters` table under the ownership contract, the bucket size limit, shared types, cross-account tests and the contract doc.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/<YYYYMMDDHHmmss>_characters.sql`

**Intent**: Create the first product table following the F-01 template, enforce the name rule in the database, and cap reference uploads at 4 MB at the bucket level.

**Contract**:
- `public.characters`: `id uuid primary key default gen_random_uuid()`, `owner_id` per the `owner_id` contract (default `auth.uid()`, FK cascade, index), `name text not null` with a check that it is 1–50 characters and equals `btrim(name)`, `image_path text not null`, `created_at timestamptz not null default now()`.
- Unique index on `(owner_id, lower(name))`; a violation surfaces as Postgres `23505`.
- RLS enabled; four policies `to authenticated` keyed on `(select auth.uid()) = owner_id` (select/delete `using`, insert `with check`, update `using` + `with check`); no `anon` policies.
- `update storage.buckets set file_size_limit = 4194304 where id = 'images'`.
- Header comment in the same style as the F-01 migration.

#### 2. Shared types

**File**: `src/types.ts`

**Intent**: Add the character entity and the list DTO so the service, route and page share one shape.

**Contract**: `Character { id; name; imagePath; createdAt }` and `CharacterListItem { id; name; createdAt; imageUrl: string | null }` (`null` when signing failed or the file is missing).

#### 3. Cross-account isolation tests

**File**: `tests/isolation.test.ts`

**Intent**: Prove the new owned table is isolated, using the existing positive-control style, and prove the name rule at the database level.

**Contract**: new `describe("table characters")` with: owner A reads its row (positive control); B cannot select / update / delete A's row (empty result + owner re-read); B cannot insert a row with `owner_id = A` (`42501`); anon cannot select; A inserting `"Bartek"` then `"bartek"` fails with `23505`; B can insert `"Bartek"` while A has one (no cross-account collision). Storage cases already cover `<uid>/references/*`; add one case that A uploading an object larger than 4 MB is rejected.

#### 4. Contract surfaces doc

**File**: `docs/reference/contract-surfaces.md`

**Intent**: Register the new load-bearing names.

**Contract**: new section "Table `characters`" (columns, unique `(owner_id, lower(name))`, `image_path` = `<uid>/references/<character_id>.<ext>`, verified by `tests/isolation.test.ts`); add `file_size_limit` 4 MB to the bucket section, noting it also applies to `scenes`.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly on a fresh local database: `npx supabase db reset`
- Isolation tests pass, including the new `characters` cases: `npm test`
- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`

#### Manual Verification:

- In local Supabase Studio, `characters` shows RLS enabled with exactly four policies and the `images` bucket shows a 4 MB size limit

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Create-character endpoint

### Overview

A service with the create and list logic, plus `POST /api/characters` using the form-POST + redirect pattern.

### Changes Required:

#### 1. Characters service

**File**: `src/lib/services/characters.ts`

**Intent**: Keep the business logic (validation schema, create sequence with compensation, listing with signed URLs) out of the route and page, using the request's Supabase client so RLS applies.

**Contract**:
- Exported constants `REFERENCE_MEDIA_TYPES` (png/jpeg/webp), `MAX_REFERENCE_BYTES = 4 * 1024 * 1024`, `MAX_NAME_LENGTH = 50`, reused by the form.
- zod schema `createCharacterSchema`: `name` trimmed, 1–50 chars; `reference` a non-empty `File` of an allowed type, ≤ 4 MB (same refinements as the spike endpoint).
- `createCharacter(supabase, userId, input)` → `Character` or a typed error kind `duplicate_name | upload_failed | db_failed`. Sequence: `id = crypto.randomUUID()`, `image_path = <userId>/references/<id>.<ext>` (ext from MIME type), insert row (`23505` → `duplicate_name`), upload with `contentType`, on upload error delete the row and return `upload_failed`; a failed compensating delete is logged with `console.error`.
- `listCharacters(supabase)` → `CharacterListItem[]`, ordered by `created_at desc`, image URLs from one batched `createSignedUrls(paths, 3600)` call; a missing or failed signature yields `imageUrl: null`.
- Never sets `owner_id`; never uses a service-role key.

#### 2. API route

**File**: `src/pages/api/characters/index.ts`

**Intent**: Accept the multipart form and redirect back to the page with either success or a readable error.

**Contract**: `export const prerender = false`; `POST` only. No user → redirect `/auth/signin`. Missing Supabase config, unparsable form or validation failure → redirect `/characters?error=<message>`. `duplicate_name` → "You already have a character with this name". `upload_failed` / `db_failed` → generic retry message, details logged. Success → `303` redirect to `/characters`. Missing form fields go through the same `field()` null→undefined normalisation as the spike route.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`
- Build passes: `npm run build`
- Existing tests still pass: `npm test`

#### Manual Verification:

- With `npm run dev` and a signed-in session, `curl` (or the browser devtools) POST of a valid PNG to `/api/characters` returns a redirect to `/characters`, and the row plus the `<uid>/references/<id>.png` object exist in Studio
- A duplicate name (different case, trailing space) redirects with the duplicate error and leaves no new file in storage
- A 5 MB file redirects with a validation error and creates neither a row nor a file

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Characters page

### Overview

The protected `/characters` page with the creation form and the newest-first list with thumbnails, navigation entries and smoke coverage.

### Changes Required:

#### 1. Route protection

**File**: `src/middleware.ts`

**Intent**: Redirect anonymous users away from the new page.

**Contract**: `PROTECTED_ROUTES` includes `"/characters"`.

#### 2. Character form

**File**: `src/components/characters/CharacterForm.tsx`

**Intent**: Interactive form with client-side checks that mirror the server (name required, ≤ 50 chars; file required, allowed type, ≤ 4 MB) so most mistakes are caught before upload; reuses the existing auth form pieces where they fit (`FormField`, `SubmitButton`, `ServerError`).

**Contract**: `<form method="POST" action="/api/characters" encType="multipart/form-data">` with fields `name` and `reference` (`accept="image/png,image/jpeg,image/webp"`); prop `serverError?: string | null`; imports limits from the service module (constants only, no server code in the bundle — split the constants into a small shared module if the import would pull server code).

#### 3. Characters page

**File**: `src/pages/characters.astro`

**Intent**: Render the form and the list for the current user, in the existing visual style (`bg-cosmic`, glass card, `Topbar`).

**Contract**: reads `?error=` into `CharacterForm serverError`; calls `listCharacters` server-side; each item shows the name and a thumbnail (`imageUrl`) or a placeholder when `imageUrl` is `null`; empty state text when the list is empty; list ordered newest first.

#### 4. Navigation

**File**: `src/components/Topbar.astro`, `src/pages/dashboard.astro`

**Intent**: Make the page reachable.

**Contract**: a "Characters" link to `/characters` next to Dashboard in the Topbar (signed-in branch) and a link on the dashboard card.

#### 5. Smoke test

**File**: `scripts/smoke.mjs`

**Intent**: Cover the new route in the existing auth-flow smoke run.

**Contract**: anonymous `GET /characters` → 302 to `/auth/signin`; signed-in `GET /characters` → 200; signed-in multipart `POST /api/characters` with a 1×1 PNG and a unique name → redirect to `/characters`, and the following `GET /characters` contains that name; after sign-out `GET /characters` → 302.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`
- Build passes: `npm run build`
- Isolation tests pass: `npm test`
- Smoke test passes against a local preview, including the new `/characters` checks: `npm run smoke`

#### Manual Verification:

- Signed in, creating a character with a real drawing shows it at the top of `/characters` with a visible thumbnail
- Duplicate name (case/whitespace variant), > 4 MB file and wrong file type each show a readable error and the list is unchanged
- A second account sees an empty list and can create its own "Bartek" without a duplicate error
- Anonymous visit to `/characters` redirects to sign in; Topbar and dashboard links lead to the page

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- None added; the validation schema is exercised through the smoke test and manual checks (testing strategy is Module 3 scope).

### Integration Tests:

- `tests/isolation.test.ts`: cross-account cases for `characters`, case-insensitive per-owner uniqueness, no cross-account name collision, bucket size limit.
- `scripts/smoke.mjs`: protected route, create-through-form end to end, list contains the new character.

### Manual Testing Steps:

1. Sign in, open `/characters`, create "Bartek" with a PNG → appears at the top with a thumbnail.
2. Create "bartek " → duplicate error, list unchanged, no new object in storage.
3. Try a 5 MB JPEG and a GIF → validation errors.
4. Sign in as a second account → empty list; creating "Bartek" works.
5. Sign out → `/characters` redirects to sign in.

## Performance Considerations

One batched `createSignedUrls` call per page render; the list is unpaginated, which is fine at the PRD's small scale. Uploads are capped at 4 MB, keeping the reference small for S-02's in-memory generation on Workers (128 MB limit).

## Migration Notes

Additive migration only (new table, bucket limit). Existing objects in `images` are not affected by the new `file_size_limit` (it applies to new uploads). Production migration is applied by the human per the production-access boundary.

## References

- Roadmap item: `context/foundation/roadmap.md` (S-01)
- PRD: `context/foundation/prd.md` (FR-002, FR-004, Open Question 1)
- Ownership template: `supabase/migrations/20260929073753_per_user_isolation.sql`
- Contract surfaces: `docs/reference/contract-surfaces.md`
- Validation precedent: `src/pages/api/spike/generate.ts:15-27`
- Size-limit deferral: `context/archive/2026-10-01-image-provider-spike/research.md:145-146`
- Form/redirect pattern: `src/pages/api/auth/signin.ts`, `src/components/auth/SignInForm.tsx`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Data model and isolation

#### Automated

- [x] 1.1 Migration applies cleanly on a fresh local database: `npx supabase db reset` — 3539247
- [x] 1.2 Isolation tests pass, including the new `characters` cases: `npm test` — 3539247
- [x] 1.3 Lint passes: `npm run lint` — 3539247
- [x] 1.4 Typecheck passes: `npx astro sync && npx astro check` — 3539247

#### Manual

- [x] 1.5 In local Supabase Studio, `characters` shows RLS enabled with exactly four policies and the `images` bucket shows a 4 MB size limit — 3539247

### Phase 2: Create-character endpoint

#### Automated

- [x] 2.1 Lint passes: `npm run lint` — 24a834e
- [x] 2.2 Typecheck passes: `npx astro sync && npx astro check` — 24a834e
- [x] 2.3 Build passes: `npm run build` — 24a834e
- [x] 2.4 Existing tests still pass: `npm test` — 24a834e

#### Manual

- [x] 2.5 With `npm run dev` and a signed-in session, `curl` (or the browser devtools) POST of a valid PNG to `/api/characters` returns a redirect to `/characters`, and the row plus the `<uid>/references/<id>.png` object exist in Studio — 24a834e
- [x] 2.6 A duplicate name (different case, trailing space) redirects with the duplicate error and leaves no new file in storage — 24a834e
- [x] 2.7 A 5 MB file redirects with a validation error and creates neither a row nor a file — 24a834e

### Phase 3: Characters page

#### Automated

- [x] 3.1 Lint passes: `npm run lint` — f269f48
- [x] 3.2 Typecheck passes: `npx astro sync && npx astro check` — f269f48
- [x] 3.3 Build passes: `npm run build` — f269f48
- [x] 3.4 Isolation tests pass: `npm test` — f269f48
- [x] 3.5 Smoke test passes against a local preview, including the new `/characters` checks: `npm run smoke` — f269f48

#### Manual

- [x] 3.6 Signed in, creating a character with a real drawing shows it at the top of `/characters` with a visible thumbnail — f269f48
- [x] 3.7 Duplicate name (case/whitespace variant), > 4 MB file and wrong file type each show a readable error and the list is unchanged — f269f48
- [x] 3.8 A second account sees an empty list and can create its own "Bartek" without a duplicate error — f269f48
- [x] 3.9 Anonymous visit to `/characters` redirects to sign in; Topbar and dashboard links lead to the page — f269f48
