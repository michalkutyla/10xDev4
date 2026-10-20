# Edit and Delete Character Implementation Plan

## Overview

This change gives every character its own page, `/characters/[id]`. On that page the signed-in user can replace the character's reference image, rename the character, and delete it after a server-rendered confirm step. A character that still has scenes cannot be deleted. The page says how many scenes it has and links to `/gallery`, where this change adds a per-scene delete, also behind a confirm step. This is roadmap slice S-05 (issue #4) and delivers PRD FR-005 (must-have).

## Current State Analysis

- **`characters`** (`supabase/migrations/20261003132858_characters.sql`). Names are 1–50 characters, trimmed, and unique per owner ignoring case (`characters_owner_id_lower_name_key`, violation `23505`). The reference image is stored at `<uid>/references/<character_id>.<ext>` (`docs/reference/contract-surfaces.md`). Update and delete RLS policies keyed on the owner already exist, and the cross-account cases already exist in `tests/isolation.test.ts:181,191`.
- **`scenes`** has a composite FK `(character_id, owner_id) → characters (id, owner_id)` with the default `on delete no action` (`supabase/migrations/20261009222656_scenes.sql:24-28,58-60`). So deleting a character that has scenes fails with `23503`, and that is the "block" behaviour this plan keeps. Scenes point at their character by id, so a rename shows up on old scenes in the gallery automatically, through the `listScenes` embed.
- **`scene_attempts`** has no FK to characters and no delete privilege, by design (`20261011055613_scene_attempts.sql:13-30`). Deleting a scene or a character leaves attempt rows, and therefore the daily cap, untouched.
- **Storage.** The `images` bucket has owner policies for select, insert, update and delete on the first path segment (`20260929073753_per_user_isolation.sql:87-130`). Deleting rows never removes files, so the app has to remove them.
- **Nothing can edit or delete today.** `src/lib/services/characters.ts` has only `createCharacter` and two list functions, `src/pages/api/characters/index.ts` only handles create, and there is no delete for scenes anywhere.

## Desired End State

- Each card on `/characters` links to `/characters/[id]`. That page shows the current reference image, the name, and three actions:
  - **Replace image.** Upload a PNG, JPEG or WebP file of at most 4 MB. The page reloads showing the new image. Scenes already generated keep their images; only later generations use the new reference.
  - **Rename.** A name taken by another of the user's characters (ignoring case) shows "You already have a character with this name". The gallery and the scene picker then show the new name.
  - **Delete.**
    - With N > 0 scenes: no delete button. Instead the text "<Name> has N scene(s). Delete them in the gallery first." and a link to `/gallery`.
    - With 0 scenes: a "Delete character" link opens the confirm state. Confirming deletes the row and the reference file and lands on `/characters`, where the character no longer appears.
- Each card on `/gallery` has a "Delete" link that opens the confirm state for that card. Confirming deletes the scene row and its file and lands back on `/gallery`.
- An id from another account, or one that isn't a valid uuid, gets a 404 page on `/characters/[id]` and changes nothing through any route. Anonymous users are redirected to sign-in.
- Under no failure does a row point at a missing file. The worst case is a file left behind with nothing pointing at it, and that is logged.

### Key Discoveries:

- `createCharacter` (`src/lib/services/characters.ts:61`) sets the pattern: the request's client so RLS applies, a result union with `kind`, compensation on partial failure, and `console.error` with the eslint-disable comment.
- The form-POST route pattern (`src/pages/api/characters/index.ts`): `prerender = false`, `context.locals.user` check, the `field()` helper, zod `safeParse`, and `context.redirect(…?error=…, 303)`.
- RLS denies select, update and delete silently: you get an empty result, not an error (`tests/isolation.test.ts:6-8`). Every mutation therefore has to `.select()` what it changed and treat zero rows as `not_found`.
- `.single()` on zero rows returns PostgREST code `PGRST116`.
- Middleware protects `/characters/*` and `/gallery` by prefix (`src/middleware.ts:4`).
- Fresh-account e2e helpers: `tests/e2e/support/fresh-account.ts`. `deleteOwnedData` already deletes scenes before characters.

## What We're NOT Doing

- **Cascading or detaching scenes** when a character is deleted. The `no action` FK stays, so there is no migration in this change.
- **Bulk scene delete**, scene delete from `/scenes`, and pagination or filtering in the gallery.
- **Multiple reference images** per character (parked in the roadmap).
- **Re-judging or regenerating existing scenes** after a reference is replaced.
- **Deleting `scene_attempts` rows**, which is impossible by design.
- **A background job for files left behind.** Leftover files are only logged.
- **A React island for these forms.** All three use plain HTML forms validated on the server, with errors shown via `?error=`.
- **New RLS policies or new isolation-test cases.** No new owned table or file kind is added.

## Implementation Approach

The work follows the S-01 layering: services in `src/lib/services/*` take the request's Supabase client, Astro form-POST routes in `src/pages/api/**` redirect, and the Astro pages render the states. The order is: character services with their integration tests, then the character page and its routes, then scene delete (service, route, gallery confirm state), and last one e2e spec that exercises both flows end to end.

## Critical Implementation Details

- **Replace keeps the path contract.** The new path is always `${userId}/references/${id}.${ext}`, and the upload always uses `upsert: true`. That covers both an overwrite with the same extension and a file left over at the target path by an earlier failed cleanup.
  - Same extension (`newPath === image_path`): the upload is the whole operation.
  - Different extension: upload the new file, then update `image_path`. If the update fails or matches 0 rows, remove the new file. Only after the update succeeds, remove the old file, logging if that fails.
  - Never remove the old file before the row points at the new one.
- **Delete order is row first, then file.** Delete the row with `.select("id")`:
  - `23503` → `has_scenes`.
  - 0 rows → `not_found`.
  - Otherwise, only now remove the file (log if that fails).
  - Read `image_path` before the delete, because the row is gone afterwards.
- **The confirm step is a GET state and never mutates anything.** `?confirm=delete` and `?delete=<id>` only change what the page renders. Every mutation goes through a POST route.
- **Scene count.** The count on the character page is an advisory for the UI. The `23503` from the delete is what actually enforces the block, so a scene saved between rendering the page and confirming is still caught.

## Phase 1: Character edit services

### Overview

Add the read and mutation services for a single character, and prove their consistency of files and rows, and their isolation, against local Supabase.

### Changes Required:

#### 1. Types

**File**: `src/types.ts`

**Intent**: Add the data the character page renders, next to the S-01 types.

**Contract**: `CharacterDetail { id: string; name: string; createdAt: string; imageUrl: string | null; sceneCount: number }`.

#### 2. Shared validation

**File**: `src/lib/services/characters.ts`

**Intent**: Split the name and reference rules out of `createCharacterSchema` so that rename and replace validate exactly as create does. Behaviour and messages stay the same.

**Contract**: exported `characterNameSchema` and `referenceImageSchema`. `createCharacterSchema = z.object({ name: characterNameSchema, reference: referenceImageSchema })`. New: `renameCharacterSchema = z.object({ name: characterNameSchema })` and `replaceReferenceSchema = z.object({ reference: referenceImageSchema })`.

#### 3. Services

**File**: `src/lib/services/characters.ts`

**Intent**: Read one character, replace its reference, rename it, and delete it. Each runs under the caller's RLS session and follows the ordering rules in "Critical Implementation Details".

**Contract**:
- `getCharacter(supabase, id): Promise<CharacterDetail | null>`. Returns `null` when RLS hides the row or it doesn't exist. `imageUrl` comes from one signed URL (1 h); a signing error is logged and gives `null`. `sceneCount` comes from a `head: true` exact count on `scenes` filtered by `character_id`.
- `replaceCharacterReference(supabase, userId, id, file: File): Promise<UpdateCharacterResult>`.
- `renameCharacter(supabase, id, name): Promise<UpdateCharacterResult>`. `23505` → `duplicate_name`. 0 rows → `not_found`.
- `deleteCharacter(supabase, id): Promise<UpdateCharacterResult>`. `23503` → `has_scenes`.
- `UpdateCharacterResult = { ok: true } | { ok: false; kind: "not_found" | "duplicate_name" | "has_scenes" | "upload_failed" | "db_failed"; message: string }`.

#### 4. Contract surfaces

**File**: `docs/reference/contract-surfaces.md`

**Intent**: Record that the reference image path can change extension when replaced, and that scenes block a character's delete by design.

**Contract**:
- `characters.image_path` bullet: "replacing keeps `<uid>/references/<character_id>.<ext>`; the extension follows the new file".
- `scenes` composite FK bullet: "the app surfaces `23503` as 'delete its scenes first' (S-05)".

#### 5. Integration test

**File**: `tests/character-edit.test.ts` _(new)_

**Intent**: Exercise the services against local Supabase through supabase-js sessions (anon key and RLS), with the local-only host guard and the sign-up pattern from `tests/isolation.test.ts:16-57`. Seed characters with real uploaded PNG and JPEG references. Clean up files and rows in `afterAll`.

**Contract**: The cases are:
- **Same-extension replace.** The path stays the same, the downloaded bytes equal the new file, and there is exactly one file under `<uid>/references/` for that id.
- **Different-extension replace** (png → jpg). `image_path` ends with `.jpg`, the old `.png` no longer downloads, and the new one does.
- **Rename.** It succeeds. A case-only rename of its own name succeeds. Renaming to another character's name in a different case gives `duplicate_name`, and the row is unchanged.
- **`getCharacter`.** It returns the name, a non-null `imageUrl` and a correct `sceneCount` (0, and then 2 after seeding two scene rows).
- **Delete with scenes** gives `has_scenes`, and the row and file are still there.
- **Delete without scenes.** The row is gone, the reference file no longer downloads, and `getCharacter` returns `null`.
- **Account B with A's id.** `getCharacter` gives `null`; replace, rename and delete each give `not_found`. A's row, name and file are unchanged (positive control: A reads its row and downloads the file). No file appears under B's or A's folder from B's replace attempt.

### Success Criteria:

#### Automated Verification:

- Integration test passes against local Supabase: `npx vitest run tests/character-edit.test.ts`
- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`

**Implementation Note**: Phase 1 has no manual step. Go on to Phase 2 once the automated checks are green.

---

## Phase 2: Character page and routes

### Overview

Wire the services into a page and three form-POST routes, and link the character list to the new page.

### Changes Required:

#### 1. Mutation routes

**Files**: `src/pages/api/characters/[id]/reference.ts`, `src/pages/api/characters/[id]/name.ts`, `src/pages/api/characters/[id]/delete.ts` _(new)_

**Intent**: Follow the `src/pages/api/characters/index.ts` pattern: `prerender = false`, `POST`, a `locals.user` check that redirects to `/auth/signin`, `field()`, zod `safeParse`, and a 303 redirect. Validate `params.id` as a uuid. Log unexpected kinds with `console.error("[api/characters/…] …")`.

**Contract**: Redirects.
- **Success.** Reference and name go to `/characters/<id>`; delete goes to `/characters`.
- **Validation error.** `/characters/<id>?error=<first zod message>`.
- **`not_found`, or an id that isn't a uuid.** `/characters?error=Character not found`.
- **`duplicate_name`.** `/characters/<id>?error=You already have a character with this name`.
- **`has_scenes`.** `/characters/<id>?error=Delete this character's scenes in the gallery first`.
- **`upload_failed` / `db_failed`.** `/characters/<id>?error=Could not save the change. Please try again.`

#### 2. Character page

**File**: `src/pages/characters/[id].astro` _(new)_

**Intent**: A server-rendered page in the `characters.astro` shell (Layout, `bg-cosmic`, Topbar, glass section). It calls `getCharacter`, reads `?error=` and `?confirm=delete`, and shows the error in the same red box as `characters.astro`.

**Contract**: A link "← All characters" to `/characters`, and an `h1` with the character's name. Then:
- **Current reference image.** `alt="<name> reference"`, or the "No image" placeholder.
- **Replace form.** `multipart/form-data` POST to `/api/characters/<id>/reference`, with a file input labelled "New reference image" (`accept="image/png,image/jpeg,image/webp"`) and the button "Replace image".
- **Rename form.** POST to `/api/characters/<id>/name`, with an input labelled "Name" (prefilled, `maxlength` 50) and the button "Rename".
- **Delete section, by state:**
  - `sceneCount > 0`: the text "<name> has N scene(s). Delete them in the gallery first." and a link "Open gallery →" to `/gallery`. No delete control.
  - `sceneCount === 0` and no confirm: a link "Delete character" to `?confirm=delete`.
  - Confirm state: the text "Delete <name>? This can't be undone." and a form POST to `/api/characters/<id>/delete` with the button "Delete <name>", plus a "Cancel" link to `/characters/<id>`.
- **Not found.** When `getCharacter` returns `null`, or `params.id` isn't a uuid, set `Astro.response.status = 404` and render "Character not found" with a link back to `/characters`.

#### 3. List links

**File**: `src/pages/characters.astro`

**Intent**: Make each character card open its page.

**Contract**: Each `<li>` card's content is wrapped in `<a href="/characters/<id>">`, keeping the image and name. The link's accessible name is the character name, through the image alt or the text. The existing visuals stay the same.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`
- Existing tests still pass: `npm test`
- Auth smoke test still passes against a running server: `npm run smoke`

#### Manual Verification:

- From `/characters`, clicking a card opens its page with the current image and name.
- Replacing with a JPEG (when the current one is PNG) shows the new image after the redirect, and a 5 MB file shows the size error.
- Renaming works and the new name appears on `/characters`, `/scenes` (picker) and `/gallery`. Using another character's name shows the duplicate error.
- A character with scenes shows the scene count, a gallery link and no delete control. A character without scenes goes through "Delete character" → confirm → `/characters` without it, and "Cancel" returns to the page unchanged.
- `/characters/<random uuid>` and `/characters/not-a-uuid` show "Character not found" with HTTP 404. Signed out, `/characters/<id>` redirects to sign-in.

**Implementation Note**: After the automated checks pass, pause for the human to confirm the manual checks before starting Phase 3.

---

## Phase 3: Scene delete in the gallery

### Overview

Let the user delete individual scenes from `/gallery`, so a character with scenes can eventually be deleted.

### Changes Required:

#### 1. Service

**File**: `src/lib/services/scenes.ts`

**Intent**: Delete one scene under the caller's RLS session, row first and then file, the same way as `deleteCharacter`. Relative imports only.

**Contract**: `deleteScene(supabase, id): Promise<{ ok: true } | { ok: false; kind: "not_found" | "db_failed"; message: string }>`. It reads `image_path`, deletes with `.select("id")` (0 rows → `not_found`), then removes the file, logging on error with `console.error("[scenes] Failed to remove scene image after delete", …)`.

#### 2. Tests

**File**: `tests/scene-gallery.test.ts`

**Intent**: Add a `deleteScene` block to the existing listing tests, reusing their fixtures.

**Contract**: The cases are:
- The row is gone, the file no longer downloads, and `listScenes` no longer returns it.
- After the character's last scene is deleted, `deleteCharacter` succeeds.
- `scene_attempts` rows seeded for that request are still there afterwards (count unchanged).
- Account B deleting A's scene gives `not_found`, and A's row and file are still there.

#### 3. Route

**File**: `src/pages/api/scenes/[id]/delete.ts` _(new)_

**Intent**: A form-POST route with the same structure as the character routes.

**Contract**: Success → `/gallery`. `not_found` or an id that isn't a uuid → `/gallery?error=Scene not found`. `db_failed` → `/gallery?error=Could not delete the scene. Please try again.` Unauthenticated → `/auth/signin`.

#### 4. Gallery confirm state

**File**: `src/pages/gallery.astro`

**Intent**: Show `?error=` in the red box. Each card gets a "Delete" link to `/gallery?delete=<scene id>`, and the card whose id matches `?delete=` renders the confirm block instead of the link.

**Contract**:
- The "Delete" link has `aria-label="Delete scene: <character name>: <prompt>"`.
- The confirm block reads "Delete this scene? This can't be undone." It has a form POST to `/api/scenes/<id>/delete` with the button "Delete scene" and a "Cancel" link to `/gallery`.
- `?delete=` values that match no listed scene are ignored.
- Use `cn()` for any class that depends on the confirm state.

### Success Criteria:

#### Automated Verification:

- Gallery and delete tests pass: `npx vitest run tests/scene-gallery.test.ts`
- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`

#### Manual Verification:

- On `/gallery`, "Delete" on one card shows the confirm block on that card only. "Cancel" leaves everything in place, and "Delete scene" removes that card.
- After deleting a character's last scene, its page offers "Delete character", and deleting it works.
- The existing gallery e2e still passes: `npx playwright test tests/e2e/scene-appears-in-gallery.spec.ts`.

**Implementation Note**: After the automated checks pass, pause for the human to confirm the manual checks before starting Phase 4.

---

## Phase 4: E2E

### Overview

One Playwright spec that covers both user flows on fresh accounts. Drive it with `/10x-e2e`.

### Changes Required:

#### 1. Spec

**File**: `tests/e2e/character-edit-delete.spec.ts` _(new)_

**Intent**: Use the structure of `tests/e2e/scene-appears-in-gallery.spec.ts`: a header naming the risk, a unique token, a fresh account through `test.use({ storageState: { cookies: [], origins: [] } })`, `signUpFreshAccount` and `createCharacterViaApi`, `deleteOwnedData` in `afterEach`, and role, label or text locators only, with no `waitForTimeout`. Use a small inline JPEG fixture for the replacement, so the replace changes the extension.

**Contract**: Two tests.
- **"replace, rename and delete a character".**
  1. Open the character from `/characters` and replace the image with the JPEG through `getByLabel("New reference image")`. The page reloads with no error, and the reference image `src` differs from before.
  2. Rename it to `<token> renamed`. The heading shows the new name.
  3. Choose "Delete character", then "Delete <name>". You land on `/characters`, and no link with that name is left.
- **"a character with scenes is deleted after its scenes".**
  1. Generate an accepted scene through the mock, as in the gallery spec.
  2. The character page shows "has 1 scene" and no "Delete character" link.
  3. Follow "Open gallery →", then the card's Delete link, then "Delete scene". The scene image is gone.
  4. Back on the character page, "Delete character" and the confirm both work, and you land on `/characters` without it.
- **Deliberate-break check** (from the `/10x-e2e` loop): temporarily make `deleteScene` return `{ ok: true }` without deleting. The second test goes red. Then revert.

### Success Criteria:

#### Automated Verification:

- The new spec passes: `npx playwright test tests/e2e/character-edit-delete.spec.ts`
- The full e2e suite passes: `npx playwright test`
- Lint passes: `npm run lint`

#### Manual Verification:

- The deliberate break (a no-op `deleteScene`) turns the second test red, and the revert makes it green again.

**Implementation Note**: After the automated checks pass, confirm the deliberate-break result before closing the change.

---

## Testing Strategy

### Unit Tests:

- None needed. The services have no pure logic worth testing apart from the database and storage.

### Integration Tests:

- `tests/character-edit.test.ts` covers replace with the same and a different extension (one file, the old one gone), rename including a duplicate, a case-only rename, `getCharacter` with `sceneCount`, delete blocked by scenes, delete removing the file, and account B getting `not_found` everywhere while A stays unchanged.
- `tests/scene-gallery.test.ts` gets `deleteScene` cases: row and file gone, the character then deletable, attempts preserved, and the cross-account delete refused.

### E2E:

- `tests/e2e/character-edit-delete.spec.ts` covers the edit and delete flow, and the blocked → delete scene → delete character flow.

### Manual Testing Steps:

1. Open a character from `/characters`. Replace its PNG with a JPEG and check that the new image shows.
2. Rename it, then check `/characters`, the `/scenes` picker and `/gallery`.
3. Try to rename it to another character's name and check the error.
4. On a character with scenes, check the count and the gallery link. Delete its scenes in the gallery, then delete the character.
5. Open `/characters/<random uuid>` and check for the 404.

## Performance Considerations

The character page makes one row select, one count (index `scenes_character_id_idx`) and one signed URL. Each mutation is at most three storage or DB calls. Nothing is on a hot path.

## Migration Notes

None. The schema stays as it is. The block on deleting a character with scenes is the existing `no action` FK.

## References

- Roadmap: `context/foundation/roadmap.md` (S-05, issue #4)
- PRD: `context/foundation/prd.md` FR-005
- Patterns: `src/lib/services/characters.ts:61` (`createCharacter`), `src/pages/api/characters/index.ts`, `src/pages/characters.astro`
- Schema: `supabase/migrations/20261003132858_characters.sql`, `supabase/migrations/20261009222656_scenes.sql`, `docs/reference/contract-surfaces.md`
- Tests: `tests/isolation.test.ts:16-57`, `tests/scene-gallery.test.ts`, `tests/e2e/scene-appears-in-gallery.spec.ts`, `tests/e2e/support/fresh-account.ts`
- Prior change: `context/archive/2026-10-18-scene-gallery/`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Character edit services

#### Automated

- [x] 1.1 Integration test passes against local Supabase: `npx vitest run tests/character-edit.test.ts` — f8a1027
- [x] 1.2 Full test suite passes: `npm test` — f8a1027
- [x] 1.3 Lint passes: `npm run lint` — f8a1027
- [x] 1.4 Type check passes: `npx astro sync && npx astro check` — f8a1027

### Phase 2: Character page and routes

#### Automated

- [x] 2.1 Lint passes: `npm run lint` — 9ba9425
- [x] 2.2 Type check passes: `npx astro sync && npx astro check` — 9ba9425
- [x] 2.3 Production build succeeds: `npm run build` — 9ba9425
- [x] 2.4 Existing tests still pass: `npm test` — 9ba9425
- [x] 2.5 Auth smoke test still passes against a running server: `npm run smoke` — 9ba9425

#### Manual

- [x] 2.6 From `/characters`, clicking a card opens its page with the current image and name. — 9ba9425
- [x] 2.7 Replacing with a JPEG (when the current one is PNG) shows the new image after the redirect, and a 5 MB file shows the size error. — 9ba9425
- [x] 2.8 Renaming works and the new name appears on `/characters`, `/scenes` (picker) and `/gallery`. Using another character's name shows the duplicate error. — 9ba9425
- [x] 2.9 A character with scenes shows the scene count, a gallery link and no delete control. A character without scenes goes through "Delete character" → confirm → `/characters` without it, and "Cancel" returns to the page unchanged. — 9ba9425
- [x] 2.10 `/characters/<random uuid>` and `/characters/not-a-uuid` show "Character not found" with HTTP 404. Signed out, `/characters/<id>` redirects to sign-in. — 9ba9425

### Phase 3: Scene delete in the gallery

#### Automated

- [x] 3.1 Gallery and delete tests pass: `npx vitest run tests/scene-gallery.test.ts` — 0dfbef4
- [x] 3.2 Full test suite passes: `npm test` — 0dfbef4
- [x] 3.3 Lint passes: `npm run lint` — 0dfbef4
- [x] 3.4 Type check passes: `npx astro sync && npx astro check` — 0dfbef4
- [x] 3.5 Production build succeeds: `npm run build` — 0dfbef4

#### Manual

- [x] 3.6 On `/gallery`, "Delete" on one card shows the confirm block on that card only. "Cancel" leaves everything in place, and "Delete scene" removes that card. — 0dfbef4
- [x] 3.7 After deleting a character's last scene, its page offers "Delete character", and deleting it works. — 0dfbef4
- [x] 3.8 The existing gallery e2e still passes: `npx playwright test tests/e2e/scene-appears-in-gallery.spec.ts`. — 0dfbef4

### Phase 4: E2E

#### Automated

- [x] 4.1 The new spec passes: `npx playwright test tests/e2e/character-edit-delete.spec.ts` — aa1c444
- [x] 4.2 The full e2e suite passes: `npx playwright test` — aa1c444
- [x] 4.3 Lint passes: `npm run lint` — aa1c444

#### Manual

- [x] 4.4 The deliberate break (a no-op `deleteScene`) turns the second test red, and the revert makes it green again. — aa1c444
