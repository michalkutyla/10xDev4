# Multi-character Scene (S-06) — Plan Brief

> Full plan: `context/changes/multi-character-scene/plan.md`
> Research: `context/changes/multi-character-scene/research.md`

## What & Why

The user picks 1–5 characters, describes a scene, and gets an image only after the judge accepts **every** character. The per-scene and daily attempt limits do not change. This is the M-2 north star (PRD v2 US-01, FR-001/002/010).

F-03 showed that the generator handles 5 characters (92% per character) but the judge let through every real mismatch. S-06 therefore also tightens the judge.

## Starting Point

Today a scene has exactly one `character_id`. Its composite FK is both the cross-account guard and the only "can't delete a character with scenes" rule.

The loop calls one judge per round, and the API and UI take a single character name. The AI services already handle 1–5 references from F-03, but production does not use that yet.

## Desired End State

The generator has a "Characters" checkbox group (at most 5). An image appears only when every character passes a stricter judge, and the gallery lists all names.

Every scene, old and new, links its characters through `scene_characters`. Each attempt records per-character results, and a failure returns `failedCharacters`, ready for S-08. Closing the tab stops paid calls. N = 1 behaves exactly as before.

## Key Decisions Made

| Decision                      | Choice                                                                                               | Why (1 sentence)                                     | Source          |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------- |
| Limit                         | 1–5 characters                                                                                       | F-03: 92% per-character match at N = 5               | Research (F-03) |
| Judge strategy                | One judge per character, in parallel; scene accepted only if all accepted                            | Proven pattern in the spike; matches FR-002          | Research (F-03) |
| Old `character_id`            | Backfill into `scene_characters`, then drop the column                                               | One source of truth; S-07 gets ready-made data       | Plan            |
| Guarantees                    | Link table with composite FKs: cascade from scene, NO ACTION to character                            | Keeps isolation and the `has_scenes` block in the DB | Plan / Research |
| Per-character records         | `scene_attempts.character_results jsonb` + `failedCharacters` in the failure result                  | S-08 then only changes the message                   | Plan            |
| Judge strictness              | Stricter N > 1 instruction (age/size, cross-character, footwear) + `proportions` critical when N > 1 | F-03 false accepts were scale and footwear           | Plan            |
| Judge failure in a round      | `allSettled`; the round is `failed`, costs of finished judges are counted                            | Correct costs; same semantics as today               | Plan            |
| Character identity in the API | `characterIds` (uuid, 1–5, unique)                                                                   | Unambiguous; one `in` query under RLS                | Plan            |
| Picker UI                     | Native checkbox group, alphabetical order, first one checked by default                              | Accessible, no new dependency, deterministic order   | Plan            |
| Closed tab                    | Thread `request.signal`; no new round, abort in-flight AI calls                                      | Stops spending up to $0.25 per abandoned scene       | Plan            |
| Tests                         | Unit + integration + isolation + 2 updated E2E specs + 1 new 2-character E2E spec                    | Covers the PRD guarantees at the right level         | Plan            |

## Scope

**In scope:**

- stricter multi-character judge and generate prompt, with a judge-only spike mode to re-judge the F-03 misses;
- `scene_characters` migration, backfill and column drop; `character_results` on attempts;
- loop and API for N characters, `failedCharacters`, abort on a closed tab;
- checkbox picker, gallery and caption name lists, E2E mock per character.

**Out of scope:**

- failure message naming the failed characters (S-08) and gallery links/management (S-07);
- age or height fields on characters, user-chosen order, background jobs, a stronger or combined judge model;
- a DB-level maximum of 5, and an API shim for `characterName`.

## Architecture / Approach

`POST /api/scenes {characterIds, scenePrompt}` → load the characters under RLS (sorted by name) → download the references → loop ×3:

1. daily check and attempt row;
2. one generate with N references;
3. N parallel judges (`allSettled`);
4. a per-character verdict, with `proportions` critical when N > 1;
5. scene verdict = all accepted;
6. finish the row with `character_results`.

On success: upload, insert the scene, insert the `scene_characters` rows (compensating delete on failure), sign the URL. `request.signal` gates every round and every AI fetch.

## Phases at a Glance

| Phase                                   | What it delivers                                                                       | Key risk                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 1. Stricter multi-character judge       | New instruction and verdict option; judge-only spike mode; re-judge of the F-03 misses | Stricter judge causes false rejects (more rounds, more cost)        |
| 2. Scene–character link table           | Migration + backfill + drop; services, gallery and isolation tests on links            | Backfill or the drop goes wrong on production data; deploy ordering |
| 3. Verified generation for N characters | `characterIds` API, N-judge loop, `character_results`, `failedCharacters`, abort       | `workerd` may not propagate the client abort                        |
| 4. Character picker and browser tests   | Checkbox UI, per-character E2E mock, 2-character spec                                  | E2E locator churn                                                   |

**Prerequisites:** F-03 archived (done), local Supabase with Docker, `OPENROUTER_API_KEY` in `.dev.vars` for the manual checks.
**Estimated effort:** about 3–4 sessions across 4 phases. Phase 3 is the largest.

## Open Risks & Assumptions

- The stricter judge has not been measured beyond the 13 characters in the 3 re-judged images. Its false-reject rate on real use is unknown and may raise cost per scene (worst case still 3 rounds, $0.25 at N = 5).
- F-03 references were model-generated. User-drawn references may score lower for both the generator and the judge.
- Abort propagation in `workerd` is assumed and is checked in Phase 3. If it does not work, only the between-rounds check helps.
- The Phase 2 migration drops a column. Production needs the migration and the deploy applied together (human-run), with a brief break.

## Success Criteria (Summary)

- With 2 characters selected, the user gets an image with both, accepted only after both pass the judge, and the gallery shows both names.
- Old scenes are still visible and still block deleting their character; accounts stay isolated (isolation tests pass).
- The judge rejects the known F-03 misses, and N = 1 generation behaves exactly as before.
