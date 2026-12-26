---
change_id: multi-character-scene
title: Multi-character scene (S-06)
status: archived
created: 2026-12-25
updated: 2026-12-26
archived_at: 2026-12-26T21:27:05Z
---

## Notes

Roadmap S-06 (M-2, north star): the user picks 1–5 characters, describes a scene and gets an image accepted only when every character passes appearance verification, within the unchanged attempt limit. Existing scenes stay single-character scenes.

Inputs from F-03 (`context/archive/2026-10-23-multi-reference-spike/spike-results.md`):
- Limit 5 characters. Per-character match is 92% at N = 5, but only 60% of scenes have every character right.
- One judge call per character, in parallel. The judge accepted all 50 checks and missed every real mismatch, so tighten its instruction on proportions and features copied between characters. Test it on the 3 known false accepts.
- Give relative height and age in the generate prompt.
- An attempt at N = 5 takes about 40 s; 3 attempts take about 2 min (progress UI; Open Roadmap Question 5).
- Worst case is $0.25 per scene at N = 5.

### Phase 1 result: judge re-check FAILED, risk accepted (2026-12-26)

`scripts/rejudge-known.mjs` re-judged the 3 F-03 images with the stricter multi-character instruction and with `proportions` critical when N > 1. That is 13 characters, 3 of them known misses (Tim in 5/01, 5/02 and 3/04).

| Run | Judge | Known misses rejected | Good characters rejected |
| --- | --- | --- | --- |
| 1 | Haiku 4.5 | 0/3 | 0/10 |
| 2 | Sonnet 5.5 | 0/3 | 2/10 (hidden footwear read as an outfit mismatch) |
| 3, 4 (footwear rule softened: hidden shoes are not evidence) | Haiku 4.5 | 0/3 | 1/10 (3/04 Max, judge hallucinated hair and proportions) |

A diagnostic look at Tim in 5/01 showed the judge describing him as "clearly smaller than the adults" and wearing "laced sneakers", although he is drawn adult-sized in boots. So this is a perception limit of both models, not a problem with the instruction wording.

Decision (human, 2026-12-26):
- Accept the risk and continue S-06 with Haiku 4.5.
- Keep the stricter rules and the softened footwear rule.
- Keep `judgeModel` selectable in the spike only.
- Plan a separate judge-quality change after S-06.

Progress row 1.5 stays unchecked, because its bar was not met. Total spend on the check was about $0.45.

### Phase 2 note: manual check 2.7 skipped (2026-12-26)

The human skipped the UI check of pre-migration scenes. The backfill was verified on the local database by the implementing agent instead:
- reset to `20261011055613`;
- seeded 2 scenes with psql;
- ran `supabase migration up`.

Result: 2 links at position 0, the column dropped, the character delete refused with 23503 on `scene_characters_character_id_owner_id_fkey`, and the user delete cascading cleanly. Row 2.7 stays unchecked.

`npx supabase db reset` (gate 2.1) wipes local auth users: the E2E user had to be re-created.

### Phase 3 manual checks (2026-12-26, run by the agent at the human's request)

- **3.5.** A real 2-character `POST /api/scenes` (Max and Tim, local dev) returned 200 with `characterNames: ["Max","Tim"]` after 79 s and 3 rounds:
  - round 1 rejected (Max, proportions);
  - round 2 rejected (Tim, outfit);
  - round 3 accepted.

  Each round cost about $0.042. `character_results` held both characters in every round, and `scene_characters` had Max at position 0 and Tim at position 1.
- **3.6.** The client aborted 8 s into round 1. No further round started (checked 150 s later). In local `workerd` the whole invocation is cancelled on disconnect, so the round-1 row stays `pending`: the in-code `aborted` finish never runs. Before S-06 a closed tab also left a `pending` row, so this is not new.
- Follow-up idea, not in scope: a sweep that marks stale `pending` rows as `failed`.
