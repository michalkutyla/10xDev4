# Generation status, judge feedback and unverified scenes (S-08) — Plan Brief

> Full plan: `context/changes/failed-characters-message/plan.md`

## What & Why

S-08 (FR-011) asked that a failed generation name the characters that did not pass. On 2026-12-27 the human folded in parked idea 2: show the generation status live together with the judge's feedback for each character. In addition, when all attempts fail, keep the last image as a scene marked "Not verified" ("lepsza taka niż żadna"), which the user can delete.

## Starting Point

Today the generator makes one synchronous `POST /api/scenes`, and the only progress signal is an elapsed-seconds clock. On exhaustion the user gets a generic 422 message: `failedCharacters` and the judge's reasons stay in the logs and in `scene_attempts`, and rejected images are thrown away. The E2E suite asserts "no image after failure".

## Desired End State

- **Live status:** the user sees "Round n of 3" and, after each round, a ✓/✗ for every character, with the failed features and short evidence.
- **Unverified scene:** if no round passes, the last rejected image is saved and shown with a "Not verified" label naming the failed characters. The same label appears in the gallery, and the scene can be deleted.
- **Accepted scenes** look as they do today.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Progress transport | NDJSON stream from `POST /api/scenes` | Matches the platform's "stream progress bytes" mitigation; no polling state or browser Supabase client. |
| Refusals before the stream | Validation, auth, characters, daily limit and API key stay JSON 4xx | Cheap refusals keep their status codes; only the long work streams. |
| Exhaustion with an image | Save the last rejected image as a scene, labelled | Human decision: better an unverified image than none; the user can delete it. |
| Which image | Last rejected round, even if a later round errored | The user gets an image whenever one was produced. |
| No image at all | Today's message, word for word, no scene | Nothing to save; keeps the N=1 copy stable. |
| Marking | `scene_characters.verified` per character, default `true` | The gallery can name failed characters; old rows and old code stay valid. |
| Judge reasons | Per character ✓/✗, failed features + evidence shortened to about 120 chars, "automatic check" note | Readable at 5 characters; honest that the judge can be wrong. |
| Actions on unverified | Delete only (no "mark verified") | Keeps verified and unverified clearly apart. |

## Scope

**In scope:**
- per-link `verified` column;
- the loop keeps the last rejected image and reports rounds;
- the unverified save;
- the NDJSON stream;
- generator status UI;
- gallery labels;
- E2E specs;
- PRD and roadmap notes on the rule change.

**Out of scope:**
- polling, background jobs, WebSockets;
- "save anyway" or re-judging;
- storing earlier rejected rounds;
- changes to limits and costs (S-06 F1);
- translating judge evidence;
- a gallery filter by verified state.

## Architecture / Approach

`runVerifiedGeneration` gains an `onRound` callback and returns `lastRejected` (image plus verdicts) on exhaustion. The scenes service saves that image the same way as an accepted one, but with `verified=false` on the failed characters' links. The route runs the cheap checks, then opens a `ReadableStream` and writes `round_started`, `round_result` and a single final `done` as NDJSON lines. Cancelling the stream aborts the loop's signal. The generator reads `response.body` line by line.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Unverified scene + round reporting | Migration, loop callback and `lastRejected`, unverified save; route still JSON | Tests that assumed "no scene after exhaustion" change deliberately |
| 2. Progress stream | NDJSON stream from `POST /api/scenes`, harness reads streams | Splitting pre-stream checks from the loop; abort on cancel |
| 3. Generator + gallery UI | Live rounds, ✓/✗ per character, "Not verified" labels | Readability with 5 characters; accessibility of the live region |
| 4. E2E + rule change | Reworked exhaustion spec, new per-character spec, PRD and roadmap notes | E2E spending real money on a reused server; must assert the mock's call log |

**Prerequisites:** S-06 deployed (it is). Local Supabase running. Apply migrations with `migration up --local`, not `db reset`.
**Estimated effort:** about 4 sessions, one per phase. Phases 2 and 3 should land close together, because the dev UI cannot read the stream between them.

## Open Risks & Assumptions

- The judge is weak (S-06 Phase 1), so the evidence shown to users will sometimes be wrong. The "automatic check — can be wrong" note is the mitigation.
- Unverified scenes enter the gallery, so the product rule "only accepted images" now holds only for scenes without the label.
- Response streaming through `workerd` and the Cloudflare edge is assumed to flush line by line. The Phase 2 manual `curl -N` check confirms it locally; production behavior is checked after deploy.

## Success Criteria (Summary)

- During generation the user sees which round is running and why a character failed.
- A failed generation leaves a labelled, deletable scene instead of nothing, whenever an image existed.
- All automated gates and the reworked E2E specs pass.
