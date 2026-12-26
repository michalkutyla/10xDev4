# Multi-character Scene (S-06) Implementation Plan

## Overview

This is roadmap slice S-06, the north star of M-2 "Sceny z wieloma postaciami" (`context/foundation/roadmap.md`, PRD v2 US-01, FR-001, FR-002, FR-010). The user picks 1–5 characters in the generator, describes a scene, and gets an image only after the judge accepts **every** character. The per-scene attempt limit (3) and the daily limit (60) stay as they are. Existing scenes become single-character scenes.

The slice also does four things that later slices rely on:

- tightens the judge, which F-03 showed was too lenient;
- records which characters failed in each attempt, for S-08;
- moves character links into a link table, which S-07 builds on;
- stops paid AI calls when the tab is closed.

## Current State Analysis

Full findings with anchors: `context/changes/multi-character-scene/research.md`.

- **Data model.**
  - `scenes.character_id uuid not null` has the composite FK `scenes_character_id_owner_id_fkey (character_id, owner_id) → characters (id, owner_id)`, with the default NO ACTION (`supabase/migrations/20261009222656_scenes.sql:53,61-63`).
  - That one FK does two jobs. It is the cross-account guard, because FK checks bypass RLS. It is also the only enforcement of "a character with scenes cannot be deleted": Postgres raises 23503, which is mapped to `has_scenes` in `src/lib/services/characters.ts:335-337`.
  - `scene_attempts` has no character column. Its update is column-granted (`20261011055613_scene_attempts.sql:90-93`).
- **Loop.**
  - `runVerifiedGeneration` (`src/lib/services/sceneAttempts.ts:82-201`) takes one `reference` and calls `deps.judge` once per round (`:161`).
  - One `scene_attempts` row per round is the unit for both limits (`:124-132`; `src/lib/services/scenes.ts:109-118`).
  - A judge error uses up the round as `failed`, and only the generate cost is recorded (`:175-191`).
- **AI services.**
  - `generateScene` already takes 1–5 named references.
  - `judgeScene` has a `multiCharacter` variant (`src/lib/services/ai/judge.ts:50-70`), but production does not use it (`scenes.ts:195-210`).
  - `computeVerdict` scores one character (`judge.ts:205-220`). `proportions` is a minor feature (`:23`), so a proportions mismatch alone never rejects.
  - The N = 1 request bodies are pinned byte-for-byte by `tests/ai-services.test.ts:194-211`.
- **API / UI.**
  - The request is `{ characterName, scenePrompt }`, resolved through an `ilike` lookup (`scenes.ts:27-40,166-178`).
  - The generator is a native `<select>` "Character" (`src/components/scenes/SceneGenerator.tsx:110-137`).
  - The results carry one `characterName` (`src/types.ts:83-102`).
  - The gallery reads the name through the FK embed (`scenes.ts:77-87`; `src/pages/gallery.astro:77-119`).
- **F-03 evidence** (`context/archive/2026-10-23-multi-reference-spike/spike-results.md`):
  - per-character match 92% and all-character scenes 60% at N = 5;
  - the judge rejected 0 of 3 real mismatches (child drawn adult-sized, footwear copied);
  - one attempt at N = 5 takes ≈ 38–40 s and costs $0.083.

## Desired End State

- **Generator.** A checkbox group "Characters" with at most 5 checked (the rest disabled once 5 are checked) and the first character checked by default. Submitting sends `{ characterIds, scenePrompt }`.
- **Result.** An image appears only when every selected character's verdict is accepted. The caption and alt text list all selected names in alphabetical order.
- **Storage.** Every scene, old and new, has 1–5 rows in `scene_characters`, and `scenes.character_id` no longer exists.
  - Deleting a character that appears in any scene is still refused with `has_scenes`.
  - Account B can neither link A's character to B's scene nor link anything to A's scene.
- **Attempts.** Each `scene_attempts` row records per-character results in `character_results`. A failed generation returns `failedCharacters`. The user-facing failure message stays the same until S-08.
- **Judge, N > 1 only.** The judge rejects a character drawn at a clearly different size or age than its reference, with features taken from another character, or with different footwear. In this mode `proportions` counts as critical. N = 1 requests are byte-identical to today.
- **Closed tab.** No new round starts and in-flight AI calls are aborted.
- **Verification.** Lint, typecheck, build, unit, integration, isolation and E2E pass. A manual re-judge of the F-03 misses and one real 2-character generation confirm the behaviour.

### Key Discoveries:

- The F-03 spike endpoint already shows the pattern: parallel per-character judging, plus `scene.accepted = every character accepted` (`src/pages/api/spike/generate.ts:122-151`).
- The scenes migration header explains why the FK is NO ACTION and not RESTRICT: RESTRICT would block the `auth.users → owner_id` cascade (`20261009222656_scenes.sql:24-28`). The new FK towards `characters` must also be NO ACTION.
- The E2E OpenRouter mock decides the judge result from the candidate image alone (`tests/e2e/mocks/openrouter-mock.mjs:50-52,76-98`). Every judge call for one image therefore gets the same answer today.
- `characters` has only a name and an image. There is no age or height data, so relative size cannot be passed in. The judge and the generate prompt can only refer to what the reference shows.
- `src/components/ui/` has no checkbox or multi-select primitive (alert, button, card, input.ts and text-link only).

## What We're NOT Doing

- **No failure message naming the failed characters.** That is S-08 (FR-011). S-06 only provides `failedCharacters` and stores `character_results`.
- **No gallery links or management changes for multi-character scenes beyond listing all names** (S-07, FR-003). Character create, edit and delete stay as they are.
- **No age or height fields on characters,** and no user-entered relative sizes in the prompt. F-03 suggested this, but there is no data for it.
- **No user-controlled character order.** The order is alphabetical (case-insensitive), the same as the list.
- **No background jobs and no result recovery after a closed tab.** Background generation stays parked in the roadmap. We only stop spending.
- **No stronger or combined judge model,** and no change to the N = 1 judge or generate requests.
- **No DB-level "max 5 characters per scene" constraint.** API validation enforces it. The DB enforces uniqueness per scene.
- **No `characterName` compatibility shim on the API.** The only caller is the island that this change updates.

## Implementation Approach

The work is done bottom-up, and each phase leaves a working app.

1. Phase 1 changes only the multi-character judge (unused in production until Phase 3). It is proven against the known F-03 misses through a judge-only mode on the flag-gated spike endpoint.
2. Phase 2 migrates the data model while the API still accepts one character, so the migration and backfill are verified on their own.
3. Phase 3 generalises the loop and the API to N characters.
4. Phase 4 adds the checkbox UI and the browser tests.

## Critical Implementation Details

- **Migration order and deploy.** Phase 2's migration drops `scenes.character_id`, so code from before Phase 2 cannot run against it. Apply the migration and deploy the Phase 2 code together. A short break is acceptable per PRD v2 "Constraints & Compatibility". Before the drop, the migration must backfill `scene_characters` from every existing scene, in the same migration.
- **Two-step write.** The scene insert and the `scene_characters` insert are two PostgREST calls with no transaction. If the link insert fails, delete the scene row, then remove the uploaded file. This extends the existing file cleanup in `scenes.ts:248-256`. Until it succeeds, the scene is not reported as saved.
- **Abort propagation.** Whether `workerd` aborts `context.request.signal` when the client disconnects must be checked in Phase 3, not assumed. The loop must check the signal before starting each round. Each AI fetch's signal combines the existing timeout with the request signal (for example `AbortSignal.any`). An abort is not a provider failure: the round is finished as `failed` with `error_kind = "aborted"`, and the request ends without a further round.

## Phase 1: Stricter multi-character judge

### Overview

Make the multi-character judge reject the F-03 failure modes, and prove it on the known misses before any production code depends on it.

### Changes Required:

#### 1. Judge instruction and verdict

**File**: `src/lib/services/ai/judge.ts`

**Intent**:

- Extend `multiCharacterInstruction` with three rules:
  - the figure must keep the apparent age and build of the reference (a child stays clearly child-sized next to adults; an adult stays adult-sized);
  - a feature that matches a different character in the scene but not the reference is a `mismatch`;
  - footwear is part of `outfit`.
- In multi-character mode, treat `proportions` as critical, so a proportions mismatch alone rejects.

**Contract**:

- `computeVerdict(checks, options?: { multiCharacter?: boolean })`. With `multiCharacter: true` the critical set is `CRITICAL_FEATURES + "proportions"`. Without options the behaviour is unchanged.
- `judgeScene` returns the same `JudgeResult`. Callers that pass `multiCharacter` must call `computeVerdict(checks, { multiCharacter: true })`.
- `INSTRUCTION` (N = 1) and all N = 1 request bodies stay byte-identical.

#### 2. Generate prompt for N > 1

**File**: `src/lib/services/ai/imageGenerator.ts`

**Intent**: In `multiCharacterPromptPrefix`, add that each character keeps the apparent age, size and footwear of their own reference relative to the others. This attacks the same failure at the source.

**Contract**: Only the N > 1 prefix changes. The pinned N = 1 prompt (`:17`) does not.

#### 3. Judge-only spike mode

**Files**: `src/pages/api/spike/generate.ts`, `scripts/spike-client.mjs`, `scripts/rejudge-known.mjs` _(new)_

**Intent**: Let the flag-gated spike endpoint judge an uploaded `candidate` image against the given references without generating. Then a script can re-judge the 3 F-03 matrix images that hold the known misses.

**Contract**:

- Optional multipart `candidate` file. When present, the endpoint skips generate, judges every character with `computeVerdict(…, { multiCharacter: N > 1 })`, and returns the same per-character and scene response with `generateMs = 0` and `generateUsd = 0`. Gate order is unchanged.
- `scripts/rejudge-known.mjs` re-judges `tmp/multiref/5/01.png`, `5/02.png` and `3/04.png` with their references, taken from `tmp/multiref/references/manifest.json` in the matrix order. It prints per-character verdicts next to the human labels from `tmp/multiref/results.csv`.

#### 4. Tests

**File**: `tests/ai-services.test.ts`

**Intent**: Keep every N = 1 assertion unmodified. Add cases for the new multi-character rules and the `computeVerdict` option.

**Contract**: The new cases are:

- the multi-character instruction contains the age/size, cross-character and footwear rules;
- `computeVerdict` with `multiCharacter: true` rejects on a lone `proportions` mismatch;
- without the option, a lone `proportions` mismatch is still accepted;
- the N > 1 generate prompt contains the relative age/size sentence, and the N = 1 prompt is unchanged.

### Success Criteria:

#### Automated Verification:

- AI service tests pass, with the N = 1 assertions unmodified: `npx vitest run tests/ai-services.test.ts`
- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`

#### Manual Verification:

- `node scripts/rejudge-known.mjs` (local dev, `SPIKE_ENABLED=true` in `.dev.vars` + restart, then back to `false` + restart): all 3 known misses (Tim in 5/01, 5/02 and 3/04) are rejected, and at most 1 of the other 10 characters in those images is rejected.

**Implementation Note**: After the automated checks pass, pause for the human to run the re-judge script and confirm the result before Phase 2.

---

## Phase 2: Scene–character link table

### Overview

Move the scene–character relation into an owned link table that carries both guarantees. Backfill the existing scenes, drop the old column, and add per-character results to attempts. The API still takes one character.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/<YYYYMMDDHHmmss>_scene_characters.sql` _(new)_

**Intent**: Create `scene_characters` following the owned-table template. Backfill one row per existing scene, drop `scenes.character_id` with its FK and index, and add `scene_attempts.character_results`.

**Contract**:

- `scenes`: add `unique (id, owner_id)` as the composite FK target.
- `scene_characters (scene_id uuid, character_id uuid, owner_id uuid not null default auth.uid() references auth.users on delete cascade, position smallint not null, created_at timestamptz default now())`, with:
  - primary key `(scene_id, character_id)`;
  - unique `(scene_id, position)`;
  - FK `scene_characters_scene_id_owner_id_fkey (scene_id, owner_id) → scenes (id, owner_id) on delete cascade`;
  - FK `scene_characters_character_id_owner_id_fkey (character_id, owner_id) → characters (id, owner_id)`, default NO ACTION;
  - indexes on `owner_id` and `character_id`;
  - RLS enabled, with 4 per-operation policies `to authenticated` keyed on `(select auth.uid()) = owner_id`.
- Backfill: `insert into scene_characters (scene_id, character_id, owner_id, position) select id, character_id, owner_id, 0 from scenes`. Then drop `scenes_character_id_owner_id_fkey`, `scenes_character_id_idx` and `scenes.character_id`.
- `scene_attempts`: add `character_results jsonb` (nullable; an array of `{ name, accepted, reasons }`) and add it to the column-level `grant update`.
- The header explains the NO ACTION choice, as the scenes migration does.

#### 2. Contract doc

**File**: `docs/reference/contract-surfaces.md`

**Intent**: Document `scene_characters` (columns, both FKs, tests) and the `scenes` and `scene_attempts` changes next to the existing entries (`:45-51`).

**Contract**: A new section with the same shape as the `scenes` entry.

#### 3. Services and types

**Files**: `src/lib/services/scenes.ts`, `src/lib/services/characters.ts`, `src/types.ts`, `src/pages/gallery.astro`, `src/components/scenes/SceneGenerator.tsx`

**Intent**:

- Write and read characters through `scene_characters`. A saved scene inserts its link rows after the scene row, with cleanup if that insert fails.
- The gallery and the generate result expose a list of names.
- `sceneCount` counts link rows.
- The `has_scenes` mapping keeps working, because the link-table FK raises 23503.

**Contract**:

- `GeneratedSceneResult.characterNames: string[]` and `SceneGalleryItem.characterNames: string[]`, ordered by `position`. These replace `characterName`.
- The gallery select embeds `scene_characters(position, characters!scene_characters_character_id_owner_id_fkey(name))`.
- `getCharacter`'s `sceneCount` uses `.from("scene_characters").eq("character_id", id)`.
- The gallery and the generator caption render the names joined with ", ". The generator alt text becomes `"<names joined>: <prompt>"`, which for one character equals today's string.

#### 4. Tests

**Files**: `tests/isolation.test.ts`, `tests/scene-gallery.test.ts`, `tests/character-edit.test.ts`, `tests/scenes-route.test.ts`

**Intent**: Update the seed helpers and the scene assertions to the new shape, and add a cross-account block for `scene_characters`.

**Contract**:

- Isolation cases for `scene_characters`:
  - A cannot read, update or delete B's rows;
  - B cannot link A's character to B's scene (23503);
  - B cannot link B's character to A's scene (23503);
  - deleting a scene cascades its links.
- Existing cases still hold: `has_scenes` is refused while any link exists, and is allowed after the last scene is deleted; `sceneCount` counts links.
- Route tests assert `characterNames: [name]`.

### Success Criteria:

#### Automated Verification:

- Migration applies on a fresh local database: `npx supabase db reset`
- Full test suite passes, including isolation: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`
- Existing E2E specs still pass: `npx playwright test`

#### Manual Verification:

- On a local database that holds scenes created before the migration (seed by generating 1–2 scenes on the Phase 1 code, then `npx supabase migration up`), the gallery still shows those scenes with their character name, and deleting their character is still refused.

**Implementation Note**: After the automated checks pass, pause for the human to confirm the backfill check before Phase 3.

---

## Phase 3: Verified generation for N characters

### Overview

Generalise the loop and `POST /api/scenes` to 1–5 characters by id: per-character parallel judging, a scene verdict, per-character records, `failedCharacters`, and abort on a closed tab.

### Changes Required:

#### 1. Loop

**File**: `src/lib/services/sceneAttempts.ts`

**Intent**:

- Each round generates once with all references, then judges every character in parallel with `Promise.allSettled`.
- The round is accepted only if every character's verdict is accepted.
- If any judge call fails, the round is `failed` with that error kind, and the cost includes generate plus every judge that returned a cost.
- Each round stores `character_results`. Limits stay one row per round.
- The loop checks an abort signal before each round.

**Contract**:

- `VerifiedGenerationInput.characters: { name: string; reference: ImageInput }[]` (1–5), plus an optional `signal?: AbortSignal`.
- `deps.generate(characters, prompt)`.
- `deps.judge(character, candidate, otherCharacterCount) → JudgeResult`. The loop applies `computeVerdict(checks, { multiCharacter: N > 1 })`.
- `finish(…, { characterResults })`.
- The failure result adds `failedCharacters: string[]`: the names rejected in the last rejected round, or `[]` when no round was rejected. Fatal-error and daily-limit behaviour is unchanged.
- An abort ends the loop without a further round (see Critical Implementation Details).
- A pure helper `combineSceneVerdict(perCharacter)` in `judge.ts` (or next to the loop) holds the every-character rule.

#### 2. Scene service and API

**Files**: `src/lib/services/scenes.ts`, `src/pages/api/scenes/index.ts`, `src/lib/services/ai/openrouter.ts`, `src/lib/services/ai/imageGenerator.ts`, `src/lib/services/ai/judge.ts`

**Intent**:

- The body becomes `characterIds` (1–`MAX_SCENE_CHARACTERS`, unique uuids).
- Load all characters in one `.in("id", …)` query under RLS. Every id must resolve, otherwise `character_not_found`.
- Sort by name (case-insensitive), download every reference, and wire the multi-character judge.
- Save the link rows with `position` equal to that order.
- Thread `context.request.signal` into the loop and the AI fetches.
- Update the messages that assume one character.

**Contract**:

- `generateSceneSchema = { characterIds: uuid[] (min 1, max 5, unique), scenePrompt }`. Field errors come back on `characterIds`.
- `generateScene` and `judgeScene` accept an optional `signal`, combined with their timeout.
- `no_matching_result` (422) wording: "We couldn't get an image that keeps your characters' look after 3 tries…". For one character it stays word-for-word "your character's look", because the E2E exhaustion spec matches that phrase.
- The `invalid_request` comment is updated: it is now reachable.
- The failure log includes `failedCharacters`.
- `listCharacterNames` is replaced by `listCharacterOptions → { id, name }[]` in the same order.

#### 3. Tests

**Files**: `tests/scene-attempts.test.ts`, `tests/scenes-route.test.ts`, `tests/support/route-harness.ts`, `tests/scenes.test.ts`

**Intent**: Move the fakes to N characters. Add the multi-character cases. Let the harness script the judge result per character.

**Contract**: The new or changed cases are:

- 2 characters with both accepted → saved, with 2 links in name order;
- A accepted and B rejected in every round → `no_matching_result` with `failedCharacters: ["B"]` and 3 `rejected` rows, each with `character_results`;
- one judge throws a timeout while the other succeeds → the round is `failed` and its cost includes the successful judge;
- generate calls 1 and judge calls N per round (`scenes-route.test.ts:59,222`);
- an unknown or other-account id → 404 `character_not_found`;
- 6 ids, duplicate ids, or 0 ids → 400;
- an aborted signal before round 2 → no further generate call.

`stubOpenRouter` gains per-character judge scripting keyed on the character name in the instruction.

### Success Criteria:

#### Automated Verification:

- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`

#### Manual Verification:

- Real local generation with 2 characters through `POST /api/scenes`, done with `curl` or a temporary script, since the UI comes in Phase 4. It either returns 200 with both names, or 422 with `failedCharacters` in the server log. `scene_attempts.character_results` holds both characters.
- Closing the request mid-generation (Ctrl+C on `curl` during round 1) stops further rounds. The dev log and `scene_attempts` show no new round after the abort. If `workerd` does not propagate the abort locally, record that in the plan's Progress note and confirm with the human whether to keep the wiring.

**Implementation Note**: After the automated checks pass, pause for the human's real 2-character call and abort check before Phase 4.

---

## Phase 4: Character picker and browser tests

### Overview

Replace the single select with an accessible checkbox group in the S-09 style, extend the E2E mock to judge per character, and cover the 2-character flow in the browser.

### Changes Required:

#### 1. Generator UI

**Files**: `src/pages/scenes.astro`, `src/components/scenes/SceneGenerator.tsx`

**Intent**:

- A `fieldset` with legend "Characters", one checkbox per character in list order.
- The first character is checked by default. Once 5 are checked, the unchecked boxes are disabled, with a short hint "Up to 5 characters".
- Client validation requires at least 1.
- Submit sends `characterIds` in list order.
- While pending, with more than 1 character selected, the status text says it can take up to about 2 minutes and the tab must stay open.
- The result caption lists the names.

**Contract**:

- Checkboxes are reachable with `getByRole("checkbox", { name: <character name> })`, and the group with `getByRole("group", { name: "Characters" })`.
- Styling uses S-09 tokens and classes (`inputClass`-like border, `font-hand`, `sketch-border`); no new dependency.
- The page passes `{ id, name }[]`.

#### 2. E2E mock and specs

**Files**: `tests/e2e/mocks/openrouter-mock.mjs`, `tests/e2e/scene-appears-in-gallery.spec.ts`, `tests/e2e/scene-exhaustion-shows-no-image.spec.ts`, `tests/e2e/scene-two-characters.spec.ts` _(new)_

**Intent**:

- The mock answers the judge per character: it reads the character name from the multi-character instruction, so a prompt marker can reject one named character.
- The existing specs move from the combobox locator to the checkbox locator.
- One new spec covers 2 characters: create 2 characters, check both, generate, see the image with both names in its alt text, and see both names on the scene in `/gallery`.

**Contract**:

- Mock marker `[e2e:judge-rejects:<Name>]` rejects only that character. The existing `[e2e:judge-rejects]` keeps rejecting every judge call.
- The specs follow the M3L4 rules: role and label locators, no `waitForTimeout`, a fresh account and unique names.

### Success Criteria:

#### Automated Verification:

- E2E suite passes, including the new 2-character spec: `npx playwright test`
- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`

#### Manual Verification:

- On local dev with a real provider: pick 2 characters in the UI, generate, and see the image with both characters and both names in the caption. The gallery shows the scene with both names.
- Checking a 6th character is impossible (the remaining boxes are disabled), and unchecking all of them shows the validation error.
- With one character selected, the generator behaves as before (same caption shape and the same exhaustion message).

**Implementation Note**: After the automated checks pass, pause for the human's UI check. Deploying to production (migration plus Worker) is a human step after this phase.

---

## Testing Strategy

### Unit Tests:

- `computeVerdict` multi-character option, the multi-character instruction and prompt rules, and pinned N = 1 bodies (`tests/ai-services.test.ts`).
- Loop with N characters (`tests/scene-attempts.test.ts`):
  - all accepted, one rejected, one judge failing (`allSettled` cost);
  - `failedCharacters`, `character_results` and abort.

### Integration Tests:

- Route (`tests/scenes-route.test.ts` + harness):
  - 2-character success with link rows in order;
  - per-character rejection to exhaustion;
  - id validation (0, 6, duplicate, foreign id → 404);
  - call counts.
- Isolation (`tests/isolation.test.ts`): the `scene_characters` cross-account block; links cascade on scene delete.
- `has_scenes` and `sceneCount` through links (`tests/scene-gallery.test.ts`, `tests/character-edit.test.ts`).
- E2E: 2 updated specs plus one 2-character spec against the OpenRouter mock.

### Manual Testing Steps:

1. Phase 1: re-judge the F-03 misses and check that the 3 misses are rejected and at most 1 of 10 good characters is rejected.
2. Phase 2: check that pre-migration scenes survive the migration and still block deleting their character.
3. Phase 3: make one real 2-character API call, and run the abort check.
4. Phase 4: check the UI with 2 characters, the 5-checkbox limit and the 1-character regression.

## Performance Considerations

- At N = 5 one round is ≈ 38–40 s and 3 rounds ≈ 2 min (F-03). Wall time is not capped while the client is connected (`context/foundation/infrastructure.md:17`).
- The subrequest estimate for 5 characters × 3 rounds is about 55. That is under the Paid plan's 10,000 and over the Free plan's 50 (`infrastructure.md:40,54`).
- The judge encodes the candidate once per character. At N ≤ 5 this is acceptable, so it is not optimised in this slice.

## Migration Notes

- The Phase 2 migration is forward-only. It backfills `scene_characters` (position 0) from every scene, then drops `scenes.character_id`.
- Rollback requires a manual reverse migration: re-add the column from the `position = 0` link, then drop the table. It is not automated.
- Apply the migration to production together with the Phase 2+ deploy. The deploy is human-run, per the production-access boundary in `CLAUDE.md`.

## References

- Research: `context/changes/multi-character-scene/research.md`
- F-03 results and S-06 recommendation: `context/archive/2026-10-23-multi-reference-spike/spike-results.md`
- Roadmap S-06: `context/foundation/roadmap.md`; PRD v2: `context/foundation/prd-v2.md` (US-01, FR-001, FR-002, FR-010, FR-011)
- Pattern for per-character judging: `src/pages/api/spike/generate.ts:122-151`
- Owned-table template: `supabase/migrations/20261009222656_scenes.sql`, `20260929073753_per_user_isolation.sql`; `docs/reference/contract-surfaces.md`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Stricter multi-character judge

#### Automated

- [x] 1.1 AI service tests pass, with the N = 1 assertions unmodified: `npx vitest run tests/ai-services.test.ts` — 4e14128
- [x] 1.2 Full test suite passes: `npm test` — 4e14128
- [x] 1.3 Lint passes: `npm run lint` — 4e14128
- [x] 1.4 Type check passes: `npx astro sync && npx astro check` — 4e14128

#### Manual

- [ ] 1.5 `node scripts/rejudge-known.mjs`: all 3 known misses are rejected, and at most 1 of the other 10 characters in those images is rejected

### Phase 2: Scene–character link table

#### Automated

- [x] 2.1 Migration applies on a fresh local database: `npx supabase db reset` — 8da268e
- [x] 2.2 Full test suite passes, including isolation: `npm test` — 8da268e
- [x] 2.3 Lint passes: `npm run lint` — 8da268e
- [x] 2.4 Type check passes: `npx astro sync && npx astro check` — 8da268e
- [x] 2.5 Production build succeeds: `npm run build` — 8da268e
- [x] 2.6 Existing E2E specs still pass: `npx playwright test` — 8da268e

#### Manual

- [ ] 2.7 Pre-migration scenes still show in the gallery with their character name, and deleting their character is still refused

### Phase 3: Verified generation for N characters

#### Automated

- [x] 3.1 Full test suite passes: `npm test` — 18596b8
- [x] 3.2 Lint passes: `npm run lint` — 18596b8
- [x] 3.3 Type check passes: `npx astro sync && npx astro check` — 18596b8
- [x] 3.4 Production build succeeds: `npm run build` — 18596b8

#### Manual

- [x] 3.5 Real local 2-character `POST /api/scenes` returns 200 with both names (or 422 with `failedCharacters` logged), and `character_results` holds both characters — 18596b8
- [x] 3.6 Aborting the request mid-generation starts no further round (or the non-propagation is recorded and decided with the human) — 18596b8

### Phase 4: Character picker and browser tests

#### Automated

- [x] 4.1 E2E suite passes, including the new 2-character spec: `npx playwright test` — 21a09e3
- [x] 4.2 Full test suite passes: `npm test` — 21a09e3
- [x] 4.3 Lint passes: `npm run lint` — 21a09e3
- [x] 4.4 Type check passes: `npx astro sync && npx astro check` — 21a09e3
- [x] 4.5 Production build succeeds: `npm run build` — 21a09e3

#### Manual

- [x] 4.6 UI with 2 real characters: image with both, both names in the caption and in the gallery — 21a09e3
- [x] 4.7 A 6th checkbox cannot be checked, and unchecking all of them shows the validation error — 21a09e3
- [x] 4.8 With one character the generator behaves as before (caption shape, exhaustion message) — 21a09e3
