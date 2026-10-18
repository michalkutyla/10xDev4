# Scene Gallery Implementation Plan

## Overview

A read-only, server-rendered `/gallery` page where a signed-in user browses their 60 most recent judge-accepted scenes. Each card shows the image (short-lived signed URL), the character name, the prompt and the date. When the user has more than 60 scenes, a note says so. This is roadmap slice S-04 (issue #7) and delivers the second half of PRD FR-004 ("historia/galeria wygenerowanych scen", must-have).

## Current State Analysis

- Accepted scenes are already stored. `public.scenes` (`supabase/migrations/20261009222656_scenes.sql:48`) holds `character_id`, `prompt`, `image_path`, `model`, `cost_usd` and `created_at`. Each row's file is in the private `images` bucket at `<owner_id>/scenes/<scene_id>.<ext>`.
- Isolation is already in place and tested. `scenes` has one RLS policy per operation keyed on `owner_id`. `tests/isolation.test.ts:225` covers the table across accounts, and `:506` covers the `scenes` storage objects. This change adds no new owned table or file kind, so the isolation test gets no new cases.
- Nothing lists scenes today. `SceneGenerator` (`src/components/scenes/SceneGenerator.tsx`) shows only the scene from the current request. Once the page is left, the user has no way to see earlier scenes.
- `scene_attempts` holds rejected and exhausted attempts. It has no image and is out of scope (see below).

## Desired End State

- A signed-in user who opens `/gallery` (from the Topbar or from a link on `/scenes`) sees their own accepted scenes, newest first. There are at most 60. Each card shows the image, character name, prompt and creation date.
- With no scenes, they see an empty state that links to `/scenes`.
- With more than 60 scenes, they see the newest 60 and a note that older scenes aren't shown.
- When signing fails for a scene, its card shows an "image unavailable" placeholder, and the other cards still render.
- An anonymous visitor to `/gallery` is redirected to `/auth/signin`.
- Account B never sees account A's scenes.

### Key Discoveries:

- `listCharacters` (`src/lib/services/characters.ts:115`) is the pattern: one query, one batched `createSignedUrls` call with `SIGNED_URL_TTL_SECONDS = 3600`, `console.error` when signing fails, and `imageUrl: null` per entry.
- `characters.astro` is the page pattern: `createClient(Astro.request.headers, Astro.cookies)`, a try/catch around the service call with a user-facing `listError`, the grid markup and the "No image" placeholder (`src/pages/characters.astro:56-80`).
- `src/lib/services/scenes.ts` uses relative imports only, so vitest can import it without the Astro config. The new function goes there and follows the same rule.
- The character name can be embedded through the composite FK `scenes_character_id_owner_id_fkey (character_id, owner_id) → characters (id, owner_id)`. RLS on `characters` doesn't hide the embedded row, because a scene's character always has the scene's owner.
- `PROTECTED_ROUTES` in `src/middleware.ts:4` matches by prefix. `/gallery` has to be added there.
- The alt text for a generated scene in `SceneGenerator` is `${characterName}: ${prompt}`, and the existing e2e looks the image up by that name (`tests/e2e/scene-exhaustion-shows-no-image.spec.ts:62`). The gallery uses the same alt.
- `tests/e2e/support/fresh-account.ts` provides `signUpFreshAccount`, `createCharacterViaApi` and `deleteOwnedData`, which removes scene rows and files. Any spec that generates a scene writes undeletable `scene_attempts` rows, so it has to run on a fresh account (`test.use({ storageState: { cookies: [], origins: [] } })`).

## What We're NOT Doing

- **Failed or exhausted requests in the gallery.** Only rows of `scenes` are listed. `scene_attempts` is not read, even though it would show where daily-limit attempts went.
- **Pagination, "load more" or a character filter.** Scenes beyond the newest 60 can't be reached until a later change adds pagination.
- **Live update of the gallery from `SceneGenerator`.** A new scene shows up on the next visit or reload of `/gallery`. `SceneGenerator.tsx` is not modified.
- **Deleting, regenerating or downloading scenes**, and no detail page. The only enlarge action is opening the signed image URL in a new tab.
- **Showing cost, model or attempt counts** on the cards.
- **A new migration, RLS policy or isolation test case.** The existing coverage applies.
- **Adding Playwright to CI.** The e2e runs locally, like the existing specs.

## Implementation Approach

Copy the S-01 character-list pattern for scenes. A service function in `scenes.ts` returns a DTO list plus a `hasMore` flag, and an Astro page renders it with no React. The service is tested against local Supabase, the page is wired into navigation and middleware, and one e2e confirms that a scene generated through the app shows up in the gallery.

## Critical Implementation Details

- **Ordering and the tiebreak.** Order by `created_at desc, id desc`. `created_at` defaults to `now()`, which is the transaction time, so rows inserted in one statement get the same timestamp. Without the `id` tiebreak, order and the 60-row cut would be nondeterministic. The integration test sets explicit, distinct `created_at` values for its ordering and limit cases, rather than relying on insert order.
- **`hasMore` without a count query.** Fetch `limit + 1` rows. If you get more than `limit`, set `hasMore = true` and drop the extra row before signing, so the extra row never costs a signing entry.
- **The embed.** Name the FK explicitly in the select (`characters!scenes_character_id_owner_id_fkey(name)`) so PostgREST can't treat the relationship as ambiguous. Missing embed data is a bug, not a user state. If the embedded name is ever null, fall back to an empty string and `console.error`. Don't throw.

## Phase 1: Scene listing service

### Overview

Add `listScenes` and its DTO, and prove the data contract against local Supabase.

### Changes Required:

#### 1. Gallery DTO

**File**: `src/types.ts`

**Intent**: Add the shape a gallery card renders, next to the S-02 scene types.

**Contract**: `SceneGalleryItem { id: string; characterName: string; prompt: string; createdAt: string /* ISO 8601 */; imageUrl: string | null /* null when signing failed or the file is missing */ }` and `SceneGalleryPage { scenes: SceneGalleryItem[]; hasMore: boolean }`.

#### 2. Gallery limit constant

**File**: `src/lib/scenes-constants.ts`

**Intent**: Keep the cap next to the other scene constants, so the page and the tests share one number.

**Contract**: `export const GALLERY_SCENE_LIMIT = 60;`

#### 3. `listScenes`

**File**: `src/lib/services/scenes.ts`

**Intent**: List the current user's accepted scenes, newest first, capped at the limit, with signed image URLs from one batched call. Follow `listCharacters` (`src/lib/services/characters.ts:115`) for signing and for handling sign errors. It is always called with the request's client, so RLS limits it to the user's own rows.

**Contract**: `listScenes(supabase: SupabaseClient, limit = GALLERY_SCENE_LIMIT): Promise<SceneGalleryPage>`.
- The query selects `id, prompt, image_path, created_at` plus the embedded character name, ordered `created_at desc` then `id desc`, with `.limit(limit + 1)`.
- A query error throws `Error("Failed to list scenes: …")`, the same as `listCharacters`.
- An empty result returns `{ scenes: [], hasMore: false }` without making a signing call.
- A batch signing error is logged with `console.error("[scenes] Failed to sign scene image URLs", …)` and every URL becomes `null`. A per-entry error sets only that entry's URL to `null`.
- Relative imports only (no `@/`).

#### 4. Integration test

**File**: `tests/scene-gallery.test.ts` _(new)_

**Intent**: Prove the listing contract against local Supabase through the user's own session (anon key and RLS, never `service_role`). Reuse the local-only host guard and the supabase-js sign-up pattern from `tests/isolation.test.ts:16-57`. Seed rows by inserting directly as the owner, with explicit `created_at`, and upload a real PNG only where a signed URL is expected. In `afterAll`, delete the account's scene files and rows, then its characters, in that order.

**Contract**: The cases are:
- Order is `created_at` desc, and equal timestamps are ordered by `id` desc.
- With `limit + 1` scenes, it returns exactly `limit` scenes (the newest ones) and `hasMore: true`. With exactly `limit` scenes, `hasMore` is `false`. To keep the test fast, these use a small `limit` argument (for example 3) instead of seeding 61 rows.
- `characterName` is the owning character's name, including when one account has two characters.
- A scene whose file exists gets a non-null `imageUrl` that downloads. A scene whose `image_path` has no file gets `imageUrl: null`, while the other scenes still get URLs.
- An account with no scenes gets `{ scenes: [], hasMore: false }`.
- Account B's `listScenes` returns none of account A's scenes. It also has a positive control: B sees its own scene.

### Success Criteria:

#### Automated Verification:

- Integration test passes against local Supabase: `npx vitest run tests/scene-gallery.test.ts`
- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`

**Implementation Note**: Phase 1 has no manual step. Go on to Phase 2 once the automated checks are green.

---

## Phase 2: `/gallery` page and navigation

### Overview

Render the gallery page and make it reachable and protected.

### Changes Required:

#### 1. Gallery page

**File**: `src/pages/gallery.astro` _(new)_

**Intent**: A server-rendered page in the same shell as `characters.astro` (Layout, `bg-cosmic`, Topbar, glass section), with the heading "Your scenes". It calls `listScenes` inside the same try/catch and `listError` pattern. On failure it shows "Could not load your scenes. Please refresh the page." and logs with `console.error("[gallery] …")`.

**Contract**: The page renders one of these states.
- Error: the red error box, the same as on characters.
- Empty: "You have no scenes yet." with a link "Generate your first scene →" to `/scenes`.
- List: a responsive grid (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`), one `<li>` per scene.
  - When `imageUrl` is set, the image is wrapped in `<a href={imageUrl} target="_blank" rel="noopener">`, with `alt={`${characterName}: ${prompt}`}` and `loading="lazy"`. When it's null, the card uses the "No image" placeholder with `role="img"` and an `aria-label` of `${characterName}: ${prompt} (image unavailable)`.
  - The character name is shown.
  - The prompt is line-clamped to 3 lines, with the full text in `title`.
  - The date is `<time datetime={createdAt}>`, formatted with `Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })` plus a "UTC" suffix. The server runs in UTC on Workers, and this keeps the output deterministic.
- When `hasMore` is true, a note below the grid reads: "Showing your 60 most recent scenes." The number comes from `GALLERY_SCENE_LIMIT`.
- Class merging uses `cn()` wherever classes are conditional.

#### 2. Route protection

**File**: `src/middleware.ts`

**Intent**: Redirect anonymous visitors away from the gallery.

**Contract**: `PROTECTED_ROUTES` includes `"/gallery"`.

#### 3. Navigation

**File**: `src/components/Topbar.astro`

**Intent**: Make the gallery reachable from every signed-in page.

**Contract**: A "Gallery" link to `/gallery`, after "Scenes", styled like the existing links.

**File**: `src/pages/scenes.astro`

**Intent**: Point from the generator to where saved scenes live.

**Contract**: A "View gallery →" link to `/gallery` in the section header, styled like the "Generate a scene →" link in `characters.astro:46-50`. `SceneGenerator.tsx` is not modified.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`
- Existing tests still pass: `npm test`
- Auth smoke test still passes against a running server: `npm run smoke`

#### Manual Verification:

- Signed in with scenes: `/gallery` shows them newest first, with image, character name, prompt and date. Clicking an image opens it in a new tab.
- Signed in without scenes: the empty state is shown and its link goes to `/scenes`.
- Signed out: `/gallery` redirects to `/auth/signin`.
- The Topbar "Gallery" link and the `/scenes` "View gallery →" link both reach the page. A scene generated on `/scenes` shows up in the gallery after navigating there.
- The layout holds at phone width (about 400 px), with no horizontal scroll.

**Implementation Note**: After the automated checks pass, pause for the human to confirm the manual checks before starting Phase 3.

---

## Phase 3: E2E on the user path

### Overview

One Playwright spec proves that a scene generated through the real app shows up in the gallery. Drive it with `/10x-e2e`.

### Changes Required:

#### 1. Gallery e2e spec

**File**: `tests/e2e/scene-appears-in-gallery.spec.ts` _(new)_

**Intent**: On a fresh account (generation writes `scene_attempts`), create a character with `createCharacterViaApi`, generate a scene the mock judge accepts on `/scenes`, then open `/gallery` from the Topbar link and check that the scene is there. Follow the structure of `tests/e2e/scene-exhaustion-shows-no-image.spec.ts`: a header naming the risk, a unique token, `waitForHydration`, `waitForResponse` on `POST /api/scenes`, and `deleteOwnedData` in `afterEach`.

**Contract**:
- After `waitForURL("/gallery")`, `getByRole("img", { name: `${characterName}: ${prompt}` })` is visible, and `getByText(characterName)` is visible inside the gallery list.
- Exactly one image whose name matches the token is present.
- Locators are role, label or text only, with no `waitForTimeout`.
- The deliberate-break check (from the `/10x-e2e` loop): temporarily return an empty list from `listScenes`, confirm the spec goes red, then revert.

### Success Criteria:

#### Automated Verification:

- The new spec passes: `npx playwright test tests/e2e/scene-appears-in-gallery.spec.ts`
- The full e2e suite passes: `npx playwright test`
- Lint passes: `npm run lint`

#### Manual Verification:

- The deliberate break (an empty `listScenes` result) turns the spec red, and the revert makes it green again.

**Implementation Note**: After the automated checks pass, confirm the deliberate-break result before closing the change.

---

## Testing Strategy

### Unit Tests:

- None needed. `listScenes` has no pure logic worth testing separately from the database.

### Integration Tests:

- `tests/scene-gallery.test.ts` covers order with its tiebreak, limit and `hasMore` (`limit + 1` and exactly `limit`), the character name, a signed URL versus `null` for a missing file, the empty result, and cross-account invisibility with a positive control.

### E2E:

- `tests/e2e/scene-appears-in-gallery.spec.ts` covers generate → navigate → the scene is visible in the gallery.

### Manual Testing Steps:

1. Sign in as a user with a few scenes and open `/gallery` from the Topbar. Check order, card content, and that the image opens in a new tab.
2. Sign up a new user and open `/gallery`. Check the empty state and its link.
3. Sign out and open `/gallery`. Check the redirect to sign-in.
4. Generate a scene, follow "View gallery →", and check the new scene is first.
5. Resize to about 400 px wide. Check the grid stacks with no horizontal scroll.

## Performance Considerations

There is one indexed query (`scenes_owner_id_idx`) for at most 61 rows, and one batched signing call for at most 60 paths per page view. Images use `loading="lazy"`. Signed URLs live 1 h, so a page left open longer than that shows broken images until it is reloaded. That's acceptable, and it matches the characters page.

## Migration Notes

None. No schema or storage changes.

## References

- Roadmap: `context/foundation/roadmap.md` (S-04, issue #7)
- PRD: `context/foundation/prd.md` FR-004
- Pattern: `src/lib/services/characters.ts:115` (`listCharacters`), `src/pages/characters.astro`
- Scenes schema: `supabase/migrations/20261009222656_scenes.sql`
- Test patterns: `tests/isolation.test.ts:16-57`, `tests/e2e/scene-exhaustion-shows-no-image.spec.ts`, `tests/e2e/support/fresh-account.ts`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Scene listing service

#### Automated

- [x] 1.1 Integration test passes against local Supabase: `npx vitest run tests/scene-gallery.test.ts` — 1f872dc
- [x] 1.2 Full test suite passes: `npm test` — 1f872dc
- [x] 1.3 Lint passes: `npm run lint` — 1f872dc
- [x] 1.4 Type check passes: `npx astro sync && npx astro check` — 1f872dc

### Phase 2: `/gallery` page and navigation

#### Automated

- [x] 2.1 Lint passes: `npm run lint` — 3af4b65
- [x] 2.2 Type check passes: `npx astro sync && npx astro check` — 3af4b65
- [x] 2.3 Production build succeeds: `npm run build` — 3af4b65
- [x] 2.4 Existing tests still pass: `npm test` — 3af4b65
- [x] 2.5 Auth smoke test still passes against a running server: `npm run smoke` — 3af4b65

#### Manual

- [x] 2.6 Signed in with scenes: `/gallery` shows them newest first, with image, character name, prompt and date. Clicking an image opens it in a new tab. — 3af4b65
- [x] 2.7 Signed in without scenes: the empty state is shown and its link goes to `/scenes`. — 3af4b65
- [x] 2.8 Signed out: `/gallery` redirects to `/auth/signin`. — 3af4b65
- [x] 2.9 The Topbar "Gallery" link and the `/scenes` "View gallery →" link both reach the page. A scene generated on `/scenes` shows up in the gallery after navigating there. — 3af4b65
- [x] 2.10 The layout holds at phone width (about 400 px), with no horizontal scroll. — 3af4b65

### Phase 3: E2E on the user path

#### Automated

- [x] 3.1 The new spec passes: `npx playwright test tests/e2e/scene-appears-in-gallery.spec.ts` — 29e0156
- [x] 3.2 The full e2e suite passes: `npx playwright test` — 29e0156
- [x] 3.3 Lint passes: `npm run lint` — 29e0156

#### Manual

- [x] 3.4 The deliberate break (an empty `listScenes` result) turns the spec red, and the revert makes it green again. — 29e0156
