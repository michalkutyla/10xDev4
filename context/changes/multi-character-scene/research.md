---
date: 2026-12-25T22:35:21+01:00
researcher: Claude (Opus 5.5) for Michal Kutyla
git_commit: 9df92e2
branch: main
repository: michalkutyla/10xDev4
topic: "S-06 multi-character scene: what in the scene data model, generation loop, API, UI and tests assumes one character, and what has to change for 1–5"
tags: [research, scenes, sceneAttempts, judge, supabase, rls, scene-generator, e2e]
status: complete
last_updated: 2026-12-25
last_updated_by: Claude (Opus 5.5)
---

# Research: S-06 multi-character scene

**Date**: 2026-12-25T22:35:21+01:00
**Researcher**: Claude (Opus 5.5) for Michal Kutyla
**Git Commit**: 9df92e2
**Branch**: main
**Repository**: michalkutyla/10xDev4

## Research Question

Roadmap S-06 (`context/foundation/roadmap.md`, M-2): the user picks 1–5 characters, describes a scene and gets an image only when every character passes appearance verification, within the unchanged per-scene and daily attempt limits. Existing scenes become single-character scenes. Which parts of today's code assume exactly one character per scene, how do they work, and what are the touch points and open decisions for a plan?

Scope: S-06 only (FR-001, FR-002, FR-010 + guardrails). Gallery display of all characters (FR-003) is S-07, and the message naming the failed characters (FR-011) is S-08. Both are noted only where S-06 must leave hooks for them.

## Summary

- **Data model.** A scene has exactly one required `character_id`, guarded by the composite FK `scenes_character_id_owner_id_fkey (character_id, owner_id) → characters (id, owner_id)` with the default `NO ACTION` (`supabase/migrations/20261009222656_scenes.sql:53,61-63`). This one FK does two jobs:
  - It blocks cross-account references, because FK checks bypass RLS (header `:17-22`).
  - It blocks deleting a character that has scenes. Postgres raises 23503, which `deleteCharacter` maps to `has_scenes` (`src/lib/services/characters.ts:335-337`).

  `scene_attempts` has no character column (`20261011055613_scene_attempts.sql:10-15`). A multi-character model therefore needs a new owned link table. That table carries both guarantees, and existing rows are backfilled from `scenes.character_id`.

- **Generation loop.** `runVerifiedGeneration` (`src/lib/services/sceneAttempts.ts:82-201`) takes one `reference` (`:54-61`) and calls `deps.judge` once per round (`:161`). It records one `scene_attempts` row per generate+judge round (`:128-132`, `:165-170`). That row is the unit for both limits: the per-scene loop up to `MAX_ATTEMPTS_PER_SCENE = 3` and the daily count against `DAILY_ATTEMPT_LIMIT = 60` (`src/lib/scenes-constants.ts:8,11`; `src/lib/services/scenes.ts:109-118`). If one row per round is kept, N judges inside a round leave both limits unchanged, as FR-002 requires.
- **AI services are already ready.** F-03 made `generateScene` take 1–5 named references (`imageGenerator.ts`, `MAX_SCENE_CHARACTERS`). `judgeScene` has a `multiCharacter` variant (`judge.ts:55-70`). The production wiring still passes a single-element `references` list and no `multiCharacter` (`scenes.ts:195-210`).
- **No scene-level verdict exists in production code.** `computeVerdict` scores one character (`judge.ts:205-220`). The only "every character must pass" combinator is inline in the spike endpoint (`src/pages/api/spike/generate.ts:122-151`).
- **Judge quality is a known gap** (F-03: 0 of 3 real mismatches rejected). The multi-character instruction has no rule on relative size or age, and none on features copied from another character. In addition `proportions` is a minor feature (`judge.ts:23`), so `computeVerdict` (`:219`) does not reject on a proportions mismatch alone.
- **API, UI and tests are single-character throughout:**
  - the request is `{ characterName, scenePrompt }` (`scenes.ts:27-40`; `SceneGenerator.tsx:81-84`);
  - the UI is a native `<select>` (`SceneGenerator.tsx:110-137`), and the S-09 ui set has no multi-select or checkbox primitive;
  - the results carry one `characterName` (`src/types.ts:83-102`);
  - integration tests, isolation tests, the route harness, the E2E mock and 2 E2E specs pin this shape (see "Tests").

## Detailed Findings

### Data model and guarantees

- **`characters`** (`supabase/migrations/20261003132858_characters.sql:30-74`) follows the owned-table template:
  - `owner_id` with default `auth.uid()` and cascade;
  - 4 RLS policies, one per operation, `to authenticated`;
  - unique `(owner_id, lower(name))` (`:43`).
- **The scenes migration adds `characters_id_owner_id_key unique (id, owner_id)`** (`20261009222656_scenes.sql:43-44`) as the composite FK target. Its `scenes` columns (`:50-64`) are `id`, `owner_id`, `character_id not null`, `prompt` (1–1000, trimmed), `image_path`, `model`, `cost_usd`, `created_at`. It has indexes on `owner_id` and `character_id` (`:66,68`) and 4 RLS policies (`:70-99`).
- **Why the FK is not `RESTRICT`:** the header (`:24-28`) says `RESTRICT` would block the `auth.users → owner_id` cascade. `NO ACTION` still rejects a character delete with 23503.
- **`scene_attempts`** (`20261011055613_scene_attempts.sql:39-54`):
  - Columns: `request_id` (equal to `scenes.id` on accept, not an FK), `attempt_number` (unique per request, `:53`), `generator_model`, `judge_model`, `status`, `cost_usd`, `reasons text[]`, `error_kind`, timestamps.
  - Deliberate deviations from the template: no delete policy, and column-level `grant update(status, judge_model, cost_usd, reasons, error_kind, finished_at)` (`:62-93`). A new column on this table must be added to that grant.
- **The "can't delete a character with scenes" rule (FR-004, preserved)** is enforced by the database only. The service just translates 23503 (`characters.ts:321-339`). `sceneCount` is advisory, for the UI only (`characters.ts:205-208`; `src/pages/characters/[id].astro:51,158-160`), and counts `scenes.character_id`.
- **Storage:** references live at `<owner>/references/<character_id>.<ext>`, scene images at `<owner>/scenes/<scene_id>.<ext>` (migration headers `characters.sql:21`, `scenes.sql:34`). Neither path involves the character count.
- **Conventions a link table must follow** (CLAUDE.md "Per-user data isolation"; `docs/reference/contract-surfaces.md:45-51`):
  - `owner_id` template, RLS on, 4 policies;
  - composite `(x_id, owner_id)` FKs to stop cross-owner links;
  - explicit FK names, because PostgREST embeds name them (`scenes.ts:87`);
  - an entry in `contract-surfaces.md`;
  - cross-account cases in `tests/isolation.test.ts`.

### Generation path today (`POST /api/scenes`)

1. **Route** (`src/pages/api/scenes/index.ts`):
   - returns 401 without a user (`:73-75`) and 503 when not configured (`:92-97`);
   - parses JSON (`:99-104`), then runs zod `safeParse` and returns 400 with `fields` (`:106-111`);
   - returns `{ scene }` with 200 on success (`:131-132`).

   Error tables:
   - `SERVICE_ERRORS` (`:37-57`): `character_not_found` 404, `no_matching_result` 422 ("…keeps your character's look after 3 tries…", `:47-51`), `daily_limit` 429, `upload_failed`/`db_failed` 500.
   - `PROVIDER_ERRORS` (`:18-35`): `content_filtered` 422, `rate_limit` 429, `timeout` 504, everything else 502. `invalid_request` is marked "Not reachable here (one reference per scene)" (`:33-34`). It becomes reachable for N references.

2. **Character and reference** (`scenes.ts:166-191`): one `ilike` lookup by name with escaped wildcards, then an exact lowercase match, then one `storage.download`. A missing reference gives `reference_missing` → 500.
3. **Wiring** (`scenes.ts:195-210`):
   - `generate: (ref, prompt) => generateScene({ references: [{ name: character.name, image: ref }] … })`;
   - `judge: (ref, candidate) => judgeScene({ reference, candidate … })`, with no `multiCharacter`.
4. **Loop** (`sceneAttempts.ts:82-201`). For each round:
   - check the daily count (`:124-127`);
   - insert a `pending` row (`:128-132`);
   - generate (`:148`);
   - check the media type (`:152-157`);
   - run **one** judge (`:161`) and `computeVerdict` (`:162`);
   - finish the row with cost = generate + judge and `reasons` (`:163-170`).

   Error handling:
   - `content_filtered`, `auth` and `rate_limit` are fatal and rethrown (`:19`, `:187-189`).
   - Other provider errors use up the round as `failed`, with cost = generate cost only (`:175-191`).
   - After the loop, `no_matching_result` wins if any round was rejected (`:194-200`).

5. **On success** (`scenes.ts:220-292`): upload the image, insert `scenes` with **one** `character_id` (`:248-254`; the file is removed if the insert fails), then sign a URL. The result is `GeneratedSceneResult` with one `characterName` (`types.ts:83-91`).
6. **On failure:** the result is `{ ok: false, kind, attempts, totalCostUsd }` (`sceneAttempts.ts:63-67`). No per-character information is kept: `reasons` are `"feature: evidence"` strings with no character name (`judge.ts:208`). S-08 can only name the failing characters if S-06 records which character each reason belongs to.

### Judge and generator details relevant to S-06

- **Multi-character instruction** (`judge.ts:55-70`):
  - locate the figure matching Image 1, evaluate only that figure, "do not borrow features from them";
  - if not found, do not answer `match` for the critical features.

  Gaps:
  - No size or age rule relative to the other figures. The judge sees only one reference, so it cannot compare heights unless it is told.
  - No rule that a feature belonging to another character counts as a mismatch.
  - Footwear is not named anywhere. It falls under `outfit` (critical) or `accessories`. F-03's sneakers-to-boots case came back as `accessories: match`.

- **Feature weights:** critical are hair, face, outfit and accessories; minor are eyes, skin and proportions (`judge.ts:22-23`). `computeVerdict` rejects on any critical mismatch, ≥ 2 minor mismatches, or no critical feature visible (`:205-220`). So a stricter `proportions` rule only rejects if, in multi-character mode, `proportions` is promoted or the verdict rule changes. The single-character `INSTRUCTION` (`:41-49`) and the N = 1 request bodies are pinned by tests and must stay identical (see Tests).
- **Generator prompt for N > 1** is built from a multi-character prefix (`imageGenerator.ts:25-38`). Relative height and age can be added there without touching the pinned N = 1 prompt (`imageGenerator.ts:17`).
- **Timeouts:** each call uses `AbortSignal.timeout`: generate 120 s (`imageGenerator.ts:11`), judge 30 s (`judge.ts:25`), cost lookup 10 s (`openrouter.ts:9`, mapping `:93-106`). There is no request-wide deadline, and `context.request.signal` is not used in `src/`, so a closed tab does not stop paid calls (`context/foundation/infrastructure.md:55,62`).
- **Per-judge encoding:** each judge call base64-encodes both the reference and the candidate (`openrouter.ts:60`). At N judges the same candidate is encoded N times.

### Worker limits at N = 5 (derived, not measured)

- **Subrequests.** My estimate for one request with N = 5 and 3 attempts is about 52–55:
  - before the loop: character lookup plus 5 downloads;
  - per attempt: count, insert, generate, 5 judges, finish, plus possible cost lookups;
  - after the loop: upload, insert, link insert, sign;
  - plus the middleware auth call.

  That is above the Free plan's 50 and far under Paid's 10,000 (`context/foundation/infrastructure.md:40,54`). Production is on Paid per that document, but this was not re-verified against the Cloudflare account.

- **Memory:** F-03 measured ≈ 4.3 MB of references plus ≈ 1.6 MB of image at N = 5, under the 128 MB limit (`context/archive/2026-10-23-multi-reference-spike/spike-results.md`, Production proof).
- **CPU:** awaiting `fetch` does not count toward the 30 s Paid CPU default (`infrastructure.md:17,40`).

### UI

- **`src/pages/scenes.astro`**:
  - loads names only via `listCharacterNames` (`:18`; `characters.ts:155-164`), with no ids or images;
  - renders inside S-09 `PageShell`/`Card` (`:29-30`), with an empty state (`:39-43`) and `<SceneGenerator characterNames client:load />` (`:45`).
- **`src/components/scenes/SceneGenerator.tsx`**:
  - single `characterName` state, defaulting to the first name (`:43`);
  - native `<select>` labelled "Character" with icons (`:110-137`);
  - "Scene" textarea with a 1000-character counter (`:143-169`);
  - submits with fetch JSON to `/api/scenes` (`:72-85`);
  - while pending: a spinner, elapsed seconds, and at `SLOW_THRESHOLD_SECONDS = 45` the hint "…trying again (up to 3 times). Please keep this tab open." (`:15,191-209`);
  - result figure alt text `"{characterName}: {prompt}"` (`:211-230`).
- **No multi-select primitive:** `src/components/ui/` has alert, button, card, input.ts and text-link only. A grep for "checkbox" in `src/` found nothing.
- **No entry point preselects a character.** `characters.astro:44-45` and the Topbar link to `/scenes` without parameters.
- **Gallery** (`src/pages/gallery.astro:77-119`) shows `scene.characterName` as plain text, built from the embed `characters!scenes_character_id_owner_id_fkey(name)` (`scenes.ts:77-87,333-345`). The gallery is S-07's scope, but it reads the FK that S-06 changes, so S-06 must keep it working (old FK kept, or the embed switched).

### Tests that pin the one-character shape

- **`tests/isolation.test.ts`**, scenes block (`:225-334`):
  - inserts and reads `character_id`, and uses `toEqual` on `{id, owner_id, character_id, prompt}` (`:268-271,289`);
  - checks "B cannot insert a scene referencing A's character" → 23503 (`:318-323`).
  - A link table needs its own cross-account block: B links A's character to B's scene, and B links B's character to A's scene.
- **`tests/scene-gallery.test.ts`** and **`tests/character-edit.test.ts`**:
  - `seedScene` inserts `character_id` (`:88-97`, `:91-100`);
  - `has_scenes` and `sceneCount` assertions (`scene-gallery:324-325`; `character-edit:230-258`).
- **`tests/scene-attempts.test.ts`**:
  - single-`reference` input (`:16-22`);
  - one judge step per round in the fakes (`:35-57,82-87`);
  - cost assertions assume generate 0.04 + one judge 0.01 (`:127-136`).
- **`tests/scenes-route.test.ts`**:
  - body `{characterName, scenePrompt}` (`:31-33`);
  - `{generateCalls: 1, judgeCalls: 1}` (`:59`);
  - `judgeCalls === generateCalls` (`:222`);
  - exhaustion → 3 `rejected` rows (`:183-202`).
- **`tests/support/route-harness.ts`**: `stubOpenRouter` scripts one judge outcome per call (`:126-160,173-225`). It cannot express "A passes, B fails" without per-character scripting.
- **`tests/ai-services.test.ts`**:
  - pins the N = 1 prompt and request bodies byte-for-byte (`:194-211`);
  - pins multi-reference order and names (`:213-238`) and the 0/6 bounds (`:241-255`);
  - has a multi-character judge instruction test (`:295-332`, exact asserted strings not read).
- **E2E:**
  - The mock judges by the second `image_url` (`tests/e2e/mocks/openrouter-mock.mjs:50-52`). Every judge call for one candidate returns the same answer (`:76-98`).
  - `scene-appears-in-gallery.spec.ts:55` and `scene-exhaustion-shows-no-image.spec.ts:60` assert `getByRole("combobox", { name: "Character" })` and alt `"${name}: ${prompt}"`. A multi-select UI breaks both locators.

## Code References

- `supabase/migrations/20261009222656_scenes.sql:43-44,53,61-63` – composite FK target and the one-character FK (NO ACTION)
- `supabase/migrations/20261011055613_scene_attempts.sql:39-54,90-93` – attempt row shape and the column-level update grant
- `src/lib/services/characters.ts:205-208,335-337` – advisory `sceneCount`; the 23503 → `has_scenes` mapping
- `src/lib/services/scenes.ts:27-40,166-210,248-254,77-87,333-345` – schema, lookup and download, AI wiring, insert, gallery embed
- `src/lib/services/sceneAttempts.ts:47-61,124-200` – deps and input types; the verified-generation loop
- `src/lib/services/ai/judge.ts:22-23,41-70,205-220` – feature weights, instructions, `computeVerdict`
- `src/lib/services/ai/imageGenerator.ts:11,17,25-38` – timeout, pinned N = 1 prompt, multi-character prefix
- `src/pages/api/spike/generate.ts:122-151` – the parallel per-character judging and "every character accepted" pattern
- `src/pages/api/scenes/index.ts:18-57` – error tables and messages
- `src/components/scenes/SceneGenerator.tsx:15,43,72-85,110-137,191-230` – UI state, submit, select, progress, result
- `src/types.ts:83-102` – `GeneratedSceneResult`, `SceneGalleryItem` (single `characterName`)
- `tests/e2e/mocks/openrouter-mock.mjs:50-52,76-98` – mock judge keyed by the candidate image

## Architecture Insights

- The isolation guarantee for cross-table references relies on composite `(id, owner_id)` FKs, not on RLS alone. A link table must repeat this for both sides.
- Business guarantees are enforced in the database where possible (FK for `has_scenes`; attempt rows as the server-side limit ledger, with no delete and a column-restricted update). The service layer maps DB errors to domain kinds.
- AI calls are injected into the loop through `deps`, which is why the loop is unit-tested with fakes. Changing the deps signature to N references and per-character results is the main refactor of the loop.
- The N = 1 AI request bodies are pinned byte-for-byte, so all multi-character behaviour must branch on N > 1 or on `multiCharacter`.

## Historical Context (from prior changes)

- `context/archive/2026-10-23-multi-reference-spike/spike-results.md`, "Recommendation for S-06" (accepted by the human on 2026-12-25):
  - limit 5;
  - one judge call per character, in parallel;
  - strengthen the instruction for proportions and copied features, and test on the 3 known false accepts;
  - consider a stronger judge for N ≥ 3;
  - relative heights and ages in the prompt;
  - ≈ 2 min for 3 attempts at N = 5 (Open Roadmap Question 5);
  - worst case $0.25 per scene.

  It also notes that judge quality is "not a blocker for the data-model work". The note on the abandoned parallel Phase 1 lists a combined judge and a stronger judge model as ideas.

- `context/archive/2026-10-03-generate-scene-by-name/plan.md:33-34,43`: fetch from a React island rather than a form POST; no job rows and no streamed progress (accepted).
- `context/archive/2026-10-10-judge-verified-scene/plan.md:7,38-40,57,270-271`: a closed tab is an accepted loss; no judge tuning (accepted risk); every round that starts a generate uses an attempt; the slow hint moved to 45 s.
- `context/archive/2026-11-13-drawing-look/plan.md:24,33`: S-09 expected S-06 to edit `scenes.astro` and `SceneGenerator.tsx`, and kept the multi-character UI out of its own scope.
- `context/foundation/roadmap.md:170,180`: Open Roadmap Question 5 (closed tab) applies to S-06 with "Block: no". Background generation is parked unless Question 5 becomes critical.
- `context/foundation/test-plan.md:15-18,49,54,67,72`: E2E only where cost × signal justifies it, at most 1–2 critical-flow specs, and no live AI provider on any CI path.
- `context/foundation/lessons.md` does not exist.

## Related Research

- `context/archive/2026-10-23-multi-reference-spike/` (plan, spike-results), the source of the AI-service generalisation and judge findings.
- Archived research for S-02, S-03 and S-04 under `context/archive/2026-10-0*-*/` and `2026-10-1*-*/` (not re-read for this document).

## Open Questions

Product and design decisions for `/10x-plan`. The code facts above are settled.

1. **Link-table shape and the old column.** Keep `scenes.character_id` as the "first/primary" character, so the gallery embed and old tests keep working, or replace it fully with the link table plus a backfill? This decides how much of S-07 is pulled into S-06.
2. **Per-character verdict storage.** Store per-character results per attempt (for example a `jsonb` column on `scene_attempts`, which also goes into the update grant, or name-prefixed `reasons`)? S-08 needs this to name failing characters.
3. **Judge strictness in S-06 or a follow-up.** F-03 calls it a follow-up, not a blocker. Options:
   - stricter instruction only (size, age, copied features, footwear);
   - make `proportions` critical in multi-character mode;
   - a stronger judge for N ≥ 3.

   Each has cost or false-reject implications that were not measured.

4. **Partial judge failure.** With N parallel judges, `Promise.all` loses the costs of the judges that succeeded when one fails. Use `allSettled`? Stop early on the first rejection?
5. **Character identification in the request.** Names (today, case-insensitive unique per owner) or ids? This affects `listCharacterNames`, which returns names only.
6. **Multi-select UI** with no existing primitive: a native checkbox group in the S-09 style, or a new shadcn component? This affects the E2E locators.
7. **Closed tab at ≈ 2 min (Open Roadmap Question 5).** Keep the accepted loss plus a longer "keep this tab open" hint, or wire `request.signal` to stop paid calls?
