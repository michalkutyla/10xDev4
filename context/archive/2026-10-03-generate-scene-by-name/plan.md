# Generate scene by name Implementation Plan

## Overview

Roadmap slice S-02 (issue #5): a signed-in user picks one of their characters by name, writes a scene description and gets back an image generated with that character's stored reference image. The page shows a continuous progress signal while generation runs. Successful scenes are saved: a `scenes` row plus the image under `<uid>/scenes/`. S-04 (the gallery) builds on these saved scenes. No judge in this slice; S-03 adds verification and the server-side attempt budget.

## Current State Analysis

- The generator works but is only reachable through the flag-gated spike route. `generateScene()` (`src/lib/services/ai/imageGenerator.ts:32`) takes reference bytes and a prompt and returns `GeneratedImage` (bytes, media type, cost, model, duration). `DEFAULT_GENERATOR_MODEL` is still Gemini (`imageGenerator.ts:8`). The spike chose `openai/gpt-image-2.5-flare`, which is about 3× cheaper with the same consistency (`context/archive/2026-10-01-image-provider-spike/spike-results.md`).
- Characters exist (S-01). Names are unique per owner, case-insensitively, via the unique index on `(owner_id, lower(name))` (`supabase/migrations/20261003132858_characters.sql:43`). So a name lookup returns at most one character, which settles roadmap Open Question 1. The reference image sits at `characters.image_path` = `<uid>/references/<id>.<ext>`.
- Ownership pattern: `owner_id default auth.uid()` + one RLS policy per operation (`docs/reference/contract-surfaces.md`). The `scenes` storage kind is already reserved there, and the 4 MB bucket limit applies to it.
- Service/endpoint patterns to follow: `src/lib/services/characters.ts` (service takes the request's Supabase client, returns a discriminated result, cleans up after a partial failure) and `src/pages/api/spike/generate.ts` (JSON errors `{ error: { kind, message } }`, mapping from `AiProviderError.kind` to HTTP status, `console.error` logging).
- No `/scenes` route exists. `PROTECTED_ROUTES` is `["/dashboard", "/characters"]` (`src/middleware.ts:4`). The topbar links Dashboard and Characters (`src/components/Topbar.astro`).

## Desired End State

A signed-in user opens `/scenes`, picks a character from a list of their character names, writes a scene description (1–1000 chars) and clicks Generate. The button locks. A spinner shows "Generating your scene…" with an elapsed-seconds counter, and after 30 s a "taking longer than usual" hint. After about 12–20 s the generated image appears. A `scenes` row and the image file now exist under the user's account, and no other account can read either. If the user has no characters, the page points them to `/characters`. Errors (unknown character, blocked content, provider timeout/outage, save failure) show a readable message and leave the form usable.

Verify: `npm test` (isolation incl. new `scenes` cases), lint, `astro check`, build. Then a manual end-to-end generation locally and on the deployed Worker.

### Key Discoveries:

- `characters_owner_id_lower_name_key` (`supabase/migrations/20261003132858_characters.sql:43`): name → character is unambiguous per owner.
- `PROVIDER_ERROR_STATUS` and the error-logging shape in `src/pages/api/spike/generate.ts:29-32,117-140`: reuse this mapping for the new endpoint.
- `createCharacter` cleanup after a partial failure (`src/lib/services/characters.ts:83-98`): the scenes service mirrors this in the other order (file first, then row).
- `scripts/bakeoff.mjs:17-18` duplicates `GENERATOR_MODELS`. Only the *default* changes, not the list, so the copy stays in sync.
- Spike gotcha: Astro `checkOrigin` rejects cross-origin form POSTs. A same-origin `fetch` with a JSON body is unaffected.

## What We're NOT Doing

- No judge, verdict, or retries (S-03). One generation attempt per click.
- No server-side rate limit or attempt budget. The only guard is a client-side button lock (S-03 owns the server-side budget).
- No job/pending rows and no recovery for a closed tab. If the tab closes mid-generation, the cost is incurred and nothing is saved (roadmap Open Question 2, accepted risk for S-02).
- No streamed/real server progress events. The progress UI is client-side only.
- No gallery or history view of past scenes (S-04). `/scenes` shows only the result of the current generation.
- No free-text name parsing inside the scene description. The character is chosen from a list.
- No change to the spike route `/api/spike/generate` or its scripts. It stays flag-gated for S-03's judge re-scoring.
- No decision about what happens to scenes when a character is deleted (S-05). The FK uses the default `no action`, so a character with scenes can't be deleted until S-05 decides.
- No character-image or prompt-style changes. The existing black-and-white `PROMPT_PREFIX` is used as is.

## Implementation Approach

Three phases in the usual order: data model → service + API → UI. The endpoint is a JSON API called by `fetch` from a React island (not a form POST + redirect). The island needs to stay mounted to show progress and the result. The server re-resolves the character name for the current user via RLS. It never trusts a client-supplied id, and it never sends the reference image to the browser. The generated image goes back to the browser as a short-lived signed URL of the saved file, not as about 1.8 MB of base64.

## Critical Implementation Details

**Composite FK and user deletion.** `scenes(character_id, owner_id)` references `characters(id, owner_id)`. Otherwise user B could insert a scene pointing at user A's character id: FK checks bypass RLS. Use the default `no action`, not `restrict`. `restrict` is checked immediately and would block the `auth.users` cascade that deletes a user's characters and scenes in one statement. `no action` is checked at end of statement.

**Name lookup must escape LIKE wildcards.** A case-insensitive lookup via `.ilike("name", value)` treats `%`, `_` and `\` in a character name as patterns. Escape them first, so "100%" matches only "100%", or a name like `B_rt` doesn't match "Bart".

**Save order.** Upload the image first, then insert the row. If the insert fails, remove the uploaded file. This way a `scenes` row never points at a missing file. That matters for S-04, which lists rows and signs their paths.

## Phase 1: `scenes` data model

### Overview

Add the `scenes` table following the ownership contract, block cross-owner character references, and prove isolation with cross-account tests.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/<YYYYMMDDHHmmss>_scenes.sql` (timestamp at creation time)

**Intent**: Create the second product table, recording each successfully generated scene with its source character, prompt, stored image and generation metadata (model, cost) for S-04 and cost tracking.

**Contract**:
- `characters`: add `constraint characters_id_owner_id_key unique (id, owner_id)` (FK target).
- `public.scenes`: `id uuid primary key default gen_random_uuid()`, `owner_id` per the contract (default `auth.uid()`, references `auth.users` on delete cascade, indexed), `character_id uuid not null`, `prompt text not null` with check `char_length(prompt) between 1 and 1000 and prompt = btrim(prompt)`, `image_path text not null` (`<uid>/scenes/<scene_id>.<ext>`), `model text not null`, `cost_usd numeric` (nullable: the provider may not report a cost), `created_at timestamptz not null default now()`.
- `foreign key (character_id, owner_id) references public.characters (id, owner_id)` with the default `on delete no action`, plus an index on `character_id`.
- RLS enabled; four policies (`select`/`insert`/`update`/`delete`) `to authenticated` on `(select auth.uid()) = owner_id`, update with `using` + `with check`; no `anon` policies. Header comment in the style of the characters migration.

#### 2. Cross-account isolation tests

**File**: `tests/isolation.test.ts`

**Intent**: Every new owned table gets cross-account cases (CLAUDE.md rule). Add a cross-owner FK case and one storage case for the `scenes` kind.

**Contract**: New `describe("table scenes")` with A's character + scene set up in `beforeAll`:
- A reads its scene (positive control).
- B cannot select, update or delete it; B cannot insert a scene with `owner_id` = A; anonymous cannot select it.
- B cannot insert a scene that references A's `character_id` (error, FK violation `23503`).
- A cannot insert a prompt that is empty or longer than 1000 characters (check violation).

In the storage block: A uploads `<A>/scenes/<id>.png` and can download it; B cannot download it.

#### 3. Contract surfaces

**File**: `docs/reference/contract-surfaces.md`

**Intent**: Record the new load-bearing names.

**Contract**: New `## Table scenes` section (columns, composite FK and its `no action` semantics, `image_path` convention, verified by). Under `## Table characters`, note the `characters_id_owner_id_key` unique constraint as an FK target.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npx supabase db reset`
- Isolation tests pass, including the new `table scenes` cases: `npx vitest run tests/isolation.test.ts`
- Lint passes: `npm run lint`

#### Manual Verification:

- In local Supabase Studio, `scenes` shows RLS enabled with exactly four policies, all `to authenticated`

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Generation service + `POST /api/scenes`

### Overview

Switch the default generator to gpt-image, add a scenes service that runs the full lookup → generate → save flow under the user's RLS, and expose it as a JSON endpoint.

### Changes Required:

#### 1. Default generator model

**File**: `src/lib/services/ai/imageGenerator.ts`

**Intent**: Apply the spike decision: gpt-image is about 3× cheaper with the same consistency.

**Contract**: `DEFAULT_GENERATOR_MODEL = "openai/gpt-image-2.5-flare"`. `GENERATOR_MODELS` unchanged, so `scripts/bakeoff.mjs` stays in sync. The spike route keeps working, because it uses the default.

#### 2. Shared types

**File**: `src/types.ts`

**Intent**: DTO the endpoint returns and the UI renders.

**Contract**: New `// --- Scenes (S-02) ---` section with `GeneratedSceneResult { id: string; characterName: string; prompt: string; imageUrl: string | null; createdAt: string }`. `imageUrl` is a signed URL, or `null` if signing failed after a successful save.

#### 3. Scenes constants + service

**Files**: `src/lib/scenes-constants.ts` (browser-safe, like `characters-constants.ts`), `src/lib/services/scenes.ts`

**Intent**: One server function that turns `(characterName, scenePrompt)` into a saved scene, using only the request's Supabase client (RLS) and never a service-role key.

**Contract**:
- `scenes-constants.ts`: `MAX_SCENE_PROMPT_LENGTH = 1000`. `characters-constants.ts` keeps `MAX_NAME_LENGTH` for the name field.
- `generateSceneSchema` (zod): `characterName` trimmed 1..`MAX_NAME_LENGTH`; `scenePrompt` trimmed 1..1000.
- `generateSceneForCharacter(supabase, userId, input, apiKey): Promise<GenerateSceneOutcome>`, where `GenerateSceneOutcome = { ok: true; scene: GeneratedSceneResult } | { ok: false; kind: "character_not_found" | "reference_missing" | "unsupported_image" | "upload_failed" | "db_failed"; message: string }`. Provider failures propagate as `AiProviderError`, which the endpoint maps.
- Steps:
  1. Find the character by name, case-insensitively, with LIKE wildcards escaped. Use an exported pure helper `escapeLikePattern`.
  2. Download `image_path` from the `images` bucket to get the reference bytes. Its media type comes from the blob, with a fallback from the extension.
  3. Call `generateScene({ reference, scenePrompt, apiKey })`.
  4. Map the result's `mediaType` to an extension (png/jpeg/webp). Any other type returns `unsupported_image`.
  5. Upload to `<userId>/scenes/<sceneId>.<ext>`.
  6. Insert the row (`id`, `character_id`, `prompt`, `image_path`, `model`, `cost_usd`). On insert failure, remove the file (log if the removal fails) and return `db_failed`.
  7. Sign the path (1 h TTL, same as characters). If signing fails, return `imageUrl: null` and log.

#### 4. Character names for the picker

**File**: `src/lib/services/characters.ts`

**Intent**: The page only needs names. Skip URL signing.

**Contract**: `listCharacterNames(supabase): Promise<string[]>` returns the current user's names sorted alphabetically (case-insensitive) and throws on DB error, like `listCharacters`.

#### 5. Endpoint

**File**: `src/pages/api/scenes/index.ts`

**Intent**: The JSON API the `/scenes` island calls with `fetch`.

**Contract**: `export const prerender = false`. `POST` with a JSON body `{ characterName, scenePrompt }` (non-JSON body → 400). Success: `200 { scene: GeneratedSceneResult }`. Errors: `{ error: { kind, message } }` with a user-readable `message`:

| Condition | Status | kind |
| --- | --- | --- |
| no `locals.user` | 401 | `unauthorized` |
| Supabase client or `OPENROUTER_API_KEY` missing/empty | 503 | `not_configured` |
| bad JSON / zod failure | 400 | `invalid_request` (+ `fields`) |
| `character_not_found` | 404 | `character_not_found` |
| `content_filtered` | 422 | `content_filtered` |
| `rate_limit` | 429 | `rate_limit` |
| `timeout` | 504 | `timeout` |
| `auth`, `upstream`, `bad_response`, `unsupported_image` | 502 | `generation_failed` |
| `reference_missing`, `upload_failed`, `db_failed`, unexpected | 500 | `save_failed` / `internal` |

Every non-4xx-validation failure is logged with `console.error("[api/scenes] …", { userId, kind, status?, message, elapsedMs })`. No prompt text or image data in the logs.

#### 6. Unit tests for pure helpers

**File**: `tests/scenes.test.ts`

**Intent**: Lock down the wildcard escaping and the media-type → extension mapping without needing Supabase or OpenRouter.

**Contract**: `escapeLikePattern` escapes `%`, `_`, `\` and leaves other characters, including non-ASCII, untouched. The extension mapping covers png/jpeg/webp and rejects anything else.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npx vitest run tests/scenes.test.ts`
- Full test suite passes (needs local Supabase): `npm test`
- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`
- Build passes: `npm run build`

#### Manual Verification:

- Local `curl` (signed-in cookie, JSON body) for an existing character returns 200 with a working `imageUrl`, and a `scenes` row + `<uid>/scenes/` file exist
- Same request with the name in different casing (e.g. `bartek` for "Bartek") succeeds; an unknown name returns 404 `character_not_found`
- Unauthenticated request returns 401 JSON (not a redirect)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: `/scenes` page + progress UI

### Overview

The user-facing page: pick a character, describe a scene, see continuous progress, get the image.

### Changes Required:

#### 1. Page

**File**: `src/pages/scenes.astro`

**Intent**: Server-render the user's character names and mount the generator island, in the same glass-card layout as `/characters`.

**Contract**: Uses `Layout` + `Topbar`. Loads names with `listCharacterNames`. If loading fails, show an error box like `/characters`. If the list is empty, show an empty state with a link to `/characters` instead of the form. Otherwise render `<SceneGenerator characterNames={…} client:load />`.

#### 2. Generator component

**File**: `src/components/scenes/SceneGenerator.tsx`

**Intent**: Interactive form + progress + result. This is the NFR "continuous progress signal" for a single attempt.

**Contract**: Props `{ characterNames: string[] }`. Fields: character `<select>` (first name preselected), scene `<textarea>` with an `n/1000` counter and client-side validation mirroring the zod rules. On submit:
- Disable the button and fields, then `fetch("/api/scenes", { method: "POST", JSON })`.
- While waiting, show a spinner, "Generating your scene…" and elapsed seconds (1 s tick). From 30 s on, add "This is taking longer than usual — please keep this tab open."
- On 200, show the image (`imageUrl`, or a "saved, preview unavailable — refresh" note when `null`), the character name and the prompt. The form unlocks for another scene and the description is kept.
- On error, show `error.message` through the existing `ServerError` component; a network failure gets a generic message. The form unlocks.

Reuse `FormField`/`SubmitButton`/`ServerError` styles where they fit, and use `cn()` for conditional classes. Put an elapsed-timer hook in `src/components/hooks/` if it grows beyond a few lines.

#### 3. Navigation and protection

**Files**: `src/middleware.ts`, `src/components/Topbar.astro`, `src/pages/characters.astro`

**Intent**: Make `/scenes` reachable and protected.

**Contract**: Add `"/scenes"` to `PROTECTED_ROUTES`. `/api/scenes` is not under that prefix, so it does its own 401. Add a "Scenes" topbar link after Characters. On `/characters`, add a small "Generate a scene →" link to `/scenes` when the user has at least one character.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Typecheck passes: `npx astro sync && npx astro check`
- Build passes: `npm run build`
- Full test suite passes: `npm test`
- Auth smoke test passes against a running server: `npm run smoke`

#### Manual Verification:

- Locally: pick a character, describe a scene and generate. The spinner and elapsed counter run continuously, the button is locked, and the image appears after roughly 10–20 s
- A user with no characters sees the empty state linking to `/characters`
- Signed out, `/scenes` redirects to sign-in
- An error is shown readably and the form recovers, e.g. after temporarily blanking `OPENROUTER_API_KEY` → "not configured" message
- After `npx wrangler deploy`: one generation with gpt-image succeeds on the Worker; `wrangler tail` shows no memory/CPU/limit errors; note latency and image size (spike risk: gpt-image never ran in production)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `escapeLikePattern`: `%`, `_`, `\`, plain names, non-ASCII names.
- Media type → extension mapping: png/jpeg/webp accepted, other types rejected.

### Integration Tests:

- `tests/isolation.test.ts`: `scenes` table cross-account cases, cross-owner character FK rejection, prompt length check, `scenes/` storage path isolation.

### Manual Testing Steps:

1. Create a character "Bartek" on `/characters`, open `/scenes`, generate "Bartek eats a cookie in the kitchen" and confirm the image and the progress UI.
2. Using `curl`, request `characterName: "bartek"` (lowercase): it succeeds. Request `"Nobody"`: 404.
3. Sign in as a second account and confirm that `/scenes` lists only its own characters and that A's scene image path cannot be fetched.
4. Deploy and repeat step 1 on the Worker while watching `wrangler tail`.

## Performance Considerations

One generation is about 12–20 s and about $0.023. Memory holds one reference (≤ 4 MB) plus one generated image (about 1.4 MB, including the base64 copy from the provider), well under the 128 MB Worker limit. The response carries a signed URL, not base64. The reference is downloaded from storage on every request; that's acceptable at MVP scale.

## Migration Notes

Additive migration: a new table plus a unique constraint on `characters(id, owner_id)`. The constraint can't fail on existing data, because `id` is already the primary key. Rollback means dropping `scenes`, then the constraint. Production migration is applied by the human (destructive or irreversible actions are human-only).

## References

- Roadmap item: `context/foundation/roadmap.md` (S-02, issue #5)
- PRD: `context/foundation/prd.md` (US-01, FR-006, NFR progress)
- Spike results: `context/archive/2026-10-01-image-provider-spike/spike-results.md`
- Previous slice: `context/archive/2026-10-03-create-character/plan.md`
- Generator: `src/lib/services/ai/imageGenerator.ts:32`
- Service pattern: `src/lib/services/characters.ts:62`
- Error mapping pattern: `src/pages/api/spike/generate.ts:29`
- Ownership template: `supabase/migrations/20261003132858_characters.sql`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: `scenes` data model

#### Automated

- [x] 1.1 Migration applies cleanly: `npx supabase db reset` — 80f06d0
- [x] 1.2 Isolation tests pass, including the new `table scenes` cases: `npx vitest run tests/isolation.test.ts` — 80f06d0
- [x] 1.3 Lint passes: `npm run lint` — 80f06d0

#### Manual

- [x] 1.4 In local Supabase Studio, `scenes` shows RLS enabled with exactly four policies, all `to authenticated` — 80f06d0

### Phase 2: Generation service + `POST /api/scenes`

#### Automated

- [x] 2.1 Unit tests pass: `npx vitest run tests/scenes.test.ts` — 6396300
- [x] 2.2 Full test suite passes (needs local Supabase): `npm test` — 6396300
- [x] 2.3 Lint passes: `npm run lint` — 6396300
- [x] 2.4 Typecheck passes: `npx astro sync && npx astro check` — 6396300
- [x] 2.5 Build passes: `npm run build` — 6396300

#### Manual

- [ ] 2.6 Local `curl` for an existing character returns 200 with a working `imageUrl`, and a `scenes` row + `<uid>/scenes/` file exist
- [ ] 2.7 Same request with different name casing succeeds; an unknown name returns 404 `character_not_found`
- [ ] 2.8 Unauthenticated request returns 401 JSON (not a redirect)

### Phase 3: `/scenes` page + progress UI

#### Automated

- [x] 3.1 Lint passes: `npm run lint` — 69c0634
- [x] 3.2 Typecheck passes: `npx astro sync && npx astro check` — 69c0634
- [x] 3.3 Build passes: `npm run build` — 69c0634
- [x] 3.4 Full test suite passes: `npm test` — 69c0634
- [x] 3.5 Auth smoke test passes against a running server: `npm run smoke` — 69c0634

#### Manual

- [x] 3.6 Locally: generate a scene; spinner and elapsed counter run continuously, button locked, image appears after ~10–20 s — 69c0634
- [x] 3.7 A user with no characters sees the empty state linking to `/characters` — 69c0634
- [x] 3.8 Signed out, `/scenes` redirects to sign-in — 69c0634
- [x] 3.9 An error is shown readably and the form recovers — 69c0634
- [x] 3.10 After deploy: one gpt-image generation succeeds on the Worker with no limit errors in `wrangler tail`; latency and image size noted — 69c0634
