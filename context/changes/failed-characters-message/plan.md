# Generation status, judge feedback and unverified scenes (S-08) Implementation Plan

## Overview

Roadmap S-08 (FR-011), extended by the human on 2026-12-27 with parked idea 2. The scope has three parts:

- **Live status.** While a scene generates, the user sees which round is running and, after each round, the judge's verdict for every character (✓/✗, the features that failed, short evidence).
- **Unverified scene on exhaustion.** When the attempt limit runs out, the last rejected image is **saved as a scene marked "Not verified"**, with the characters that failed. The human's words: "lepsza taka niż żadna; użytkownik może ją usunąć". Today the user gets only a message.
- **Gallery labels.** The gallery labels unverified scenes and names the characters that failed.

This deliberately changes the product rule "only accepted images reach the user" (PRD v2 guardrail; S-03; E2E spec `scene-exhaustion-shows-no-image`). Verified scenes stay distinguishable.

## Current State Analysis

- **One synchronous request.** `SceneGenerator.tsx:99-107` makes a single `fetch("/api/scenes")` and awaits `response.json()`. The only progress signal is the client-side clock `useElapsedSeconds` (`src/components/hooks/useElapsedSeconds.ts:7-25`) plus copy hints (`SceneGenerator.tsx:225-249`). The repo has no streaming or polling. S-02 and S-03 deferred real per-attempt progress because it needs a protocol change.
- **Exhaustion response.** On exhaustion the route returns 422 `{ error: { kind: "no_matching_result", message } }` (`src/pages/api/scenes/index.ts:76-78,142-146`). `failedCharacters`, `attempts` and cost go only to `console.error` (`:135-141`). The UI shows `error.message` only (`SceneGenerator.tsx:115,207`).
- **Rejected images are discarded.** They live only as a local in the loop (`sceneAttempts.ts:196,210`). Only `lastRejectedCharacters` survives (`:126,247`). Only the accepted image is uploaded, to `<user>/scenes/<sceneId>.<ext>` (`scenes.ts:268-271`), and returned as a signed URL (`scenes.ts:313-320`).
- **Per-round data already exists.** Each round stores `CharacterVerdict { name, accepted, reasons }` (`judge.ts:252-256`) in `scene_attempts.character_results`, together with the round's `reasons`, `cost_usd` and `status` (`sceneAttempts.ts:30-38,237-259`). A reason has the form `"<feature>: <evidence>"`. N>1 scene-level reasons are additionally prefixed with `"Name: "` (S-06 review F7).
- **Scene–character links.** `scene_characters(scene_id, character_id, owner_id, position)` was added in S-06 (`supabase/migrations/20261226212839_scene_characters.sql`). The gallery reads names through the embed in `SCENE_GALLERY_COLUMNS` (`scenes.ts`). `deleteScene` (`scenes.ts:433`) already removes a scene with its links and file.
- **Platform.** A Worker request lives as long as the client is connected. Streaming the response is the recommended mitigation (`context/foundation/infrastructure.md:17,55,85`). WebSockets and Durable Objects are out (`:70`). Memory budget: at most one generated image in memory (`:86`).
- **UI language.** English, with no i18n (`src/layouts/Layout.astro:14`). The N=1 exhaustion text is matched word for word by an E2E spec.

## Desired End State

- `POST /api/scenes` returns an **NDJSON stream** (`application/x-ndjson`) once the request has passed validation, auth, character lookup and the daily-limit check. Earlier refusals stay plain JSON 4xx exactly as today. The stream carries:
  - `round_started` per round;
  - `round_result` per finished round (each character's verdict and the reasons that failed);
  - one terminal `done` event: a saved scene (verified or not) or an error.
- On exhaustion with at least one rejected image, the last rejected image is saved as a scene:
  - Its `scene_characters` rows carry `verified = false` for the characters that failed and `true` for the rest.
  - `done` returns it with `verified: false` and `failedCharacters`, plus the exhaustion message.
  - If no round produced an image (all rounds failed), the outcome is today's message and no scene.
- The generator shows the current round and the per-character ✓/✗ list with failed features and short evidence, and a note that this is an automatic check. The final image carries a "Not verified" label naming the failed characters when it did not pass.
- The gallery shows a "Not verified" label and the failed character names on such scenes. Deleting works as for any scene.
- E2E covers a per-character rejection in a 2-character scene and the reworked exhaustion flow.

### Key Discoveries:

- The loop already finishes every round with structured `CharacterVerdict[]` (`sceneAttempts.ts:229-259`). A per-round callback can emit exactly that, so no second source of truth is needed.
- `failedCharacters` is already computed from the last rejected round (`sceneAttempts.ts:126,134,247`). Saving "the last rejected image" means keeping that round's bytes next to it.
- Gallery, delete and isolation flows already treat `scene_characters` as the scene's character list. A per-link `verified` flag needs no new table.
- `request.signal` already threads into the loop and the AI calls (S-06 Phase 3). A stream's cancel must keep aborting it.

## What We're NOT Doing

- No polling, background jobs, WebSockets or Durable Objects. The loop stays synchronous and tied to the connection.
- No "save anyway / mark as verified" action, and no re-judging of a saved unverified scene.
- No storage of rejected images from earlier rounds. Only the last rejected image is kept, and only when the request ends in exhaustion.
- No change to `MAX_ATTEMPTS_PER_SCENE`, `DAILY_ATTEMPT_LIMIT`, cost accounting or judge prompts (S-06 review F1 stays open).
- No translation of judge evidence. It is shown in English, shortened, with an "automatic check" note.
- No gallery filter or sort by verified state.
- No change to how accepted scenes are saved or shown, apart from the stream envelope.

## Implementation Approach

Work goes data first, then protocol, then UI, then browser tests.

1. Phase 1 makes the service able to persist an unverified scene and to report every round through a callback, while the route still returns JSON. All behavior is unit-testable before any protocol change.
2. Phase 2 swaps the route's response for an NDJSON stream fed by that callback.
3. Phase 3 consumes the stream in the generator and labels unverified scenes in the generator and the gallery.
4. Phase 4 moves the E2E mock and specs to the new behavior and records the rule change in the PRD and the roadmap.

## Critical Implementation Details

- **Refusals before the stream.** Everything that can be refused cheaply must happen before the stream opens, so those cases keep their HTTP status and JSON body: zod validation, auth, `character_not_found`, the daily limit and a missing API key. After the stream starts, the HTTP status is 200 and every outcome (including `no_matching_result` and provider errors) travels in `done`. The client must treat `done` as the result, not the status code.
- **Abort and stream cancel.** A cancelled `ReadableStream` (the client closed the tab) must abort the same signal the loop uses. The loop must never keep generating after cancel. Writing to a closed stream must not throw into the loop.
- **Memory.** Keep at most one candidate image beyond the current round: the last rejected one. Release it once it is saved, or when a later round is accepted.

## Phase 1: Unverified scene and round reporting in the service

### Overview

Add the per-link `verified` flag. Let the loop remember the last rejected image and report each round. Make the scenes service save that image as an unverified scene on exhaustion. The route keeps its current JSON contract in this phase, except that an exhaustion with an image now returns 201 with the scene and `verified: false`.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/<timestamp>_scene_character_verified.sql` _(new)_

**Intent**: Record which characters of a scene passed the judge, so the gallery can label unverified scenes and name the failed characters.

**Contract**:
- `scene_characters.verified boolean not null default true`; existing rows become `true`.
- Header comment in the style of the S-06 migration.
- No new policy is needed: the insert and select policies already cover the column. Check whether `update` is granted on all columns or per column, and keep owners from flipping `verified` only if the existing grants already restrict columns; otherwise note it.

#### 2. Loop: remember the last rejected image and report rounds

**File**: `src/lib/services/sceneAttempts.ts`

**Intent**:
- Keep the image of the most recent rejected round (bytes and media type) next to `lastRejectedCharacters`, together with that round's `CharacterVerdict[]`.
- Report the start and the result of every round through optional callbacks, so Phase 2 can stream them.

**Contract**:
- `VerifiedGenerationInput` gains an optional `onRound?: (event: RoundEvent) => void`. `RoundEvent` is:
  - `{ type: "round_started", attempt }`
  - `{ type: "round_result", attempt, status: "accepted" | "rejected" | "failed", characters: CharacterVerdict[], errorKind?: string }`

  The callback is called synchronously and must not be able to fail the loop (wrap it in try/catch).
- The failure result for `no_matching_result` gains `lastRejected?: { image: { bytes, mediaType }, characters: CharacterVerdict[] }`. It is present when any round was rejected, even if a later round failed. It is absent when no round produced a judged image.
- Unchanged: limits, row writes, cost and `failedCharacters`. The N=1 judge request stays byte-identical.

#### 3. Scenes service: save the unverified scene

**File**: `src/lib/services/scenes.ts`, `src/types.ts`

**Intent**: On `no_matching_result` with `lastRejected`, save that image exactly like an accepted scene (upload, scene row, links, signed URL, same compensating cleanup), with `verified = false` on the links of the characters that failed. Return it as a saved scene that carries its verification state.

**Contract**:
- `GeneratedSceneResult` gains `verified: boolean` and `failedCharacters: string[]` (empty when verified).
- The service result for this case is a success that carries `verified: false`, plus the existing exhaustion message for the UI. The failure kind `no_matching_result` remains only for "no image at all".
- `SceneGalleryItem` gains `verified: boolean` (false when any link is false) and `failedCharacters: string[]` (link `position` order).
- `SCENE_GALLERY_COLUMNS` embeds `verified` from `scene_characters`.
- Accepted scenes write `verified = true` (the column default) and keep today's code path.

#### 4. Route: JSON contract for this phase

**File**: `src/pages/api/scenes/index.ts`

**Intent**: Keep the route working end to end before streaming.
- An unverified save returns 201 with `{ scene }`, where `scene.verified` is false, and `notice: <exhaustion message>`.
- With no image at all, the route keeps today's 422 and its word-for-word message.

**Contract**: Same request schema. The response gains `scene.verified`, `scene.failedCharacters` and an optional `notice`.

#### 5. Docs and tests

**Files**:
- `docs/reference/contract-surfaces.md`
- `tests/scene-attempts.test.ts`
- `tests/scenes-route.test.ts`
- `tests/scenes.test.ts` or the service tests
- `tests/scene-gallery.test.ts`
- `tests/isolation.test.ts`

**Intent**: Document the new column and the meaning of `verified`. Cover:
- `lastRejected` is kept from the last rejected round, including when a later round failed, and is absent when all rounds failed;
- `onRound` sees a start and a result per round, in order, and a throwing callback does not break the loop;
- an exhaustion with an image saves a scene whose links carry `verified=false` exactly for the failed characters;
- an exhaustion with no image keeps the 422 message word for word;
- the gallery maps `verified` and `failedCharacters`;
- isolation: B cannot read A's link rows (`verified` included). Extend the existing `scene_characters` block; add no new table cases.

**Contract**: The existing N=1 assertions keep their meaning. Tests that asserted "no scene after exhaustion" at the route or service level change deliberately, and each such change must cite this plan.

### Success Criteria:

#### Automated Verification:

- Migration applies on the local DB: `npx supabase migration up --local` (no `db reset`, which wipes local users)
- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`

#### Manual Verification:

- On local dev with the real provider, a prompt that the judge rejects three times ends with a saved scene in `/gallery`, and its `scene_characters` rows show `verified=false` only for the failed characters

**Implementation Note**: After the automated checks pass, pause for the human's manual check before Phase 2.

---

## Phase 2: Progress stream from POST /api/scenes

### Overview

Once the request passes the pre-stream checks, the route answers with an NDJSON stream fed by `onRound`, and ends it with one `done` event.

### Changes Required:

#### 1. Route streaming

**File**: `src/pages/api/scenes/index.ts`

**Intent**:
- Run the cheap checks first: validation, auth, characters, daily limit and API key. Their refusals stay JSON 4xx, unchanged.
- Then return `200` with `Content-Type: application/x-ndjson` and a `ReadableStream` that writes one JSON object per line as the loop reports rounds, then a terminal `done`.
- Cancelling the stream aborts the loop.

**Contract**: The event lines are:
- `{"type":"round_started","attempt":n,"maxAttempts":3}`
- `{"type":"round_result","attempt":n,"status":"accepted"|"rejected"|"failed","characters":[{"name","accepted","reasons":["feature: evidence"]}]}`

  For a failed round, `characters` holds whatever finished; `errorKind` is optional.
- `{"type":"done","ok":true,"scene":GeneratedSceneResult,"notice"?:string}`
- `{"type":"done","ok":false,"error":{"kind","message"}}`

There is exactly one `done` event, and it is always the last line. Logging of `failedCharacters`, attempts and cost stays as today. To decide which checks run before the stream, split the service into a "prepare" step (lookups, references, daily check) and a "run" step. Alternatively, run the limit check up front; either way, the refusal kinds and their texts stay unchanged.

#### 2. Test harness and route tests

**Files**: `tests/support/route-harness.ts`, `tests/scenes-route.test.ts`

**Intent**:
- The harness reads an NDJSON body into an event array.
- Route tests assert:
  - the event order (`round_started`, `round_result`, …, `done`);
  - every pre-stream refusal is still JSON with its status;
  - `no_matching_result` with no image arrives as `done.ok=false` with the word-for-word N=1 message;
  - an unverified save arrives as `done.ok=true` with `scene.verified=false`;
  - cancelling the stream aborts before the next round.

**Contract**: The meaning of the existing route assertions is kept. Only the envelope changes from a JSON body to the `done` event.

### Success Criteria:

#### Automated Verification:

- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`

#### Manual Verification:

- `curl -N` against local dev (with a session cookie and an `Origin` header) prints round events live, about one line per round, before the final `done`

**Implementation Note**: The generator UI is updated in Phase 3. Between the phases the dev UI cannot parse the new response, so do Phase 3 right after this one.

---

## Phase 3: Generator status and "Not verified" labels

### Overview

The generator reads the stream and shows the round and the per-character verdicts live. Unverified scenes are labelled in the generator and in the gallery.

### Changes Required:

#### 1. Generator

**File**: `src/components/scenes/SceneGenerator.tsx` (extract a stream-reading hook to `src/components/hooks/` if it keeps the component readable)

**Intent**:
- Read the NDJSON stream from `fetch` (`response.body` reader, split by newline).
- While pending, show "Round n of 3" and, after each `round_result`, a per-character list: ✓ name, or ✗ name with the failed features and the evidence shortened to about 120 characters, plus a small "Automatic check — can be wrong" note.
- The elapsed-seconds clock stays.
- On `done.ok`, show the image. When `scene.verified` is false, add a visible "Not verified" label naming `failedCharacters` and the notice.
- On `done.ok=false` or a pre-stream JSON error, show the message as today.

**Contract**:
- The status region stays `role="status"` and `aria-live="polite"`.
- The label is text, not colour alone.
- Locators for tests: the label is reachable with `getByText("Not verified")`, and per-character rows with role-based or text locators.
- S-09 styling (`font-hand`, `sketch-border`, tokens) and `cn()`; no new dependency.

#### 2. Gallery

**File**: `src/pages/gallery.astro`

**Intent**: On scenes with `verified=false`, show a "Not verified" label and "Didn't pass: <names>". Verified scenes look as today.

**Contract**: The img alt text is unchanged (`"<names>: <prompt>"`). The label is separate text near the card.

### Success Criteria:

#### Automated Verification:

- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`

#### Manual Verification:

- Local dev, 2 characters: rounds appear live with ✓/✗ per character, and an accepted scene shows without a label
- Local dev, a prompt that fails three times: the generator shows the last image labelled "Not verified" with the failed names; the gallery shows the same label, and deleting the scene works
- A 1-character accepted generation looks as before, apart from the round status

**Implementation Note**: Pause for the human's UI check.

---

## Phase 4: Browser tests and the rule change

### Overview

Move the E2E mock and specs to the streamed, labelled behavior. Record the deliberate change of the "only accepted images" rule.

### Changes Required:

#### 1. E2E mock and specs

**Files**:
- `tests/e2e/mocks/openrouter-mock.mjs`
- `tests/e2e/scene-exhaustion-shows-no-image.spec.ts` (rename to `scene-exhaustion-saves-unverified.spec.ts`)
- `tests/e2e/scene-unverified-character.spec.ts` _(new)_
- the other scene specs, if the stream changes their waits

**Intent**:
- **Mock.** It needs no change for streaming, since the server streams and the mock stays request/response. Check that the `[e2e:judge-rejects]` and `[e2e:judge-rejects:<Name>]` markers still drive rejections.
- **Exhaustion spec.** The business rule changes (decided by the human on 2026-12-27, recorded in this plan). The spec now asserts:
  - the round status is visible;
  - the final image is shown with "Not verified";
  - the gallery shows the scene with the label.
- **New spec.** Two characters with `[e2e:judge-rejects:<Name>]`. One character shows ✗ in the round status, and the saved scene is labelled "Not verified" naming only that character.
- **Cost safety.** Keep the guard against a reused server that would spend real money: assert the mock's call log, as suggested by the S-03 exhaustion review F1.

**Contract**: The M3L4 rules apply: role, label and text locators; no `waitForTimeout`; a fresh account and unique names; cleanup.

#### 2. Product docs

**Files**: `context/foundation/prd-v2.md` (dated note), `context/foundation/roadmap.md`

**Intent**:
- Record the rule change in the PRD guardrail: an unverified scene may reach the user and the gallery, always labelled; verified scenes remain the default outcome.
- Remove idea 2 from `## Parked` in the roadmap, noting that S-08 absorbed it.

**Contract**: Dated notes. The PRD is not restructured.

### Success Criteria:

#### Automated Verification:

- E2E suite passes, including the reworked exhaustion spec and the new per-character spec: `npx playwright test`
- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`

#### Manual Verification:

- PRD and roadmap notes read correctly and match the shipped behavior

**Implementation Note**: Production rollout (the migration, then `wrangler deploy`) is a human step after this phase. Old Worker code keeps working against the new column because of its default.

---

## Testing Strategy

### Unit Tests:

- Loop:
  - `lastRejected` selection: a rejected round followed by a failed round; all rounds failed;
  - `onRound` order and isolation from callback errors.
- Service: an unverified save writes the per-link flags and keeps the compensating cleanup on a link-insert failure.
- Gallery mapping of `verified` and `failedCharacters`.

### Integration Tests:

- Route stream: event order, the single terminal `done`, pre-stream refusals as JSON, the abort on cancel, and the N=1 word-for-word message when there is no image.
- Isolation for the `verified` column through the `scene_characters` block.

### Manual Testing Steps:

1. Generate with 2 real characters and watch the rounds update live.
2. Force exhaustion (a prompt the judge rejects) and check the labelled scene in the generator and the gallery, then delete it.
3. Generate a 1-character accepted scene and check nothing else changed.

## Performance Considerations

- Streaming adds only small JSON lines.
- One extra image buffer is held only between a rejection and the end of the request, within the "one image in memory" budget plus the current round's candidate.
- An unverified save costs the same upload and insert as an accepted one.

## Migration Notes

- The column is additive, with `default true`, so existing scenes stay verified and old code keeps working. Apply it before or together with the deploy.
- Rollback: drop the column after reverting the code.

## References

- Roadmap S-08 and Parked idea 2: `context/foundation/roadmap.md`
- S-06 plan and review (`failedCharacters`, `character_results`, findings F1, F6, F7): `context/archive/2026-12-25-multi-character-scene/`
- S-03 exhaustion decision: `context/archive/2026-10-10-judge-verified-scene/plan.md:211`
- Platform limits and the streaming mitigation: `context/foundation/infrastructure.md:17,55,85,86`
- Loop: `src/lib/services/sceneAttempts.ts:119-280`; route: `src/pages/api/scenes/index.ts`; generator: `src/components/scenes/SceneGenerator.tsx`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Unverified scene and round reporting in the service

#### Automated

- [x] 1.1 Migration applies on the local DB: `npx supabase migration up --local` — 8b93031
- [x] 1.2 Full test suite passes: `npm test` — 8b93031
- [x] 1.3 Lint passes: `npm run lint` — 8b93031
- [x] 1.4 Type check passes: `npx astro sync && npx astro check` — 8b93031
- [x] 1.5 Production build succeeds: `npm run build` — 8b93031

#### Manual

- [ ] 1.6 Three judge rejections on local dev save a scene with `verified=false` only for the failed characters

### Phase 2: Progress stream from POST /api/scenes

#### Automated

- [x] 2.1 Full test suite passes: `npm test` — ff6ed19
- [x] 2.2 Lint passes: `npm run lint` — ff6ed19
- [x] 2.3 Type check passes: `npx astro sync && npx astro check` — ff6ed19
- [x] 2.4 Production build succeeds: `npm run build` — ff6ed19

#### Manual

- [ ] 2.5 `curl -N` on local dev prints round events live before `done`

### Phase 3: Generator status and "Not verified" labels

#### Automated

- [x] 3.1 Full test suite passes: `npm test` — 49b606e
- [x] 3.2 Lint passes: `npm run lint` — 49b606e
- [x] 3.3 Type check passes: `npx astro sync && npx astro check` — 49b606e
- [x] 3.4 Production build succeeds: `npm run build` — 49b606e

#### Manual

- [ ] 3.5 2 real characters: rounds appear live with ✓/✗; an accepted scene shows without a label
- [ ] 3.6 Exhaustion shows the last image as "Not verified" in the generator and the gallery; delete works
- [ ] 3.7 1-character accepted generation looks as before, apart from the round status

### Phase 4: Browser tests and the rule change

#### Automated

- [x] 4.1 E2E suite passes, including the reworked exhaustion spec and the new per-character spec: `npx playwright test`
- [x] 4.2 Full test suite passes: `npm test`
- [x] 4.3 Lint passes: `npm run lint`
- [x] 4.4 Type check passes: `npx astro sync && npx astro check`
- [x] 4.5 Production build succeeds: `npm run build`

#### Manual

- [ ] 4.6 PRD and roadmap notes read correctly and match the shipped behavior
