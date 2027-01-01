---
change_id: failed-characters-message
title: Failed characters message with judge feedback and last attempt (S-08)
status: archived
created: 2026-12-27
updated: 2026-12-28
archived_at: 2026-12-28T17:16:35Z
---

## Notes

Roadmap S-08 (FR-011), extended by the human on 2026-12-27 with parked idea 2: generation status with the judge's feedback per character, and on failure show the last rejected attempt (instead of only a message).

### Implementation notes (2026-12-28)

- The "no image" 422 is effectively unreachable with the real loop. Exhaustion always has a rejected image, and when every round fails the provider error is returned. The 422 is kept as a defensive `done.ok=false`.
- Owners can flip `scene_characters.verified` on their own rows, because the table-wide update grant from S-06 covers it. This affects only their own data.
- `context/foundation/test-plan.md` risk #2 and Phase 1 §3 still describe "no image after exhaustion". They need an update via `/10x-test-plan`, since this change did not edit that file.
- The E2E mock gained `GET /__e2e/calls` (generate and judge counters) and delays rejecting judge answers by 500 ms, so round status stays visible for web-first assertions.
- Manual 2.5 and 3.5 were run by the agent on 2026-12-28. The setup was a local production preview (`astro preview`, workerd) on port 4323 with the real provider. The dev server on 4321 was broken: its stale vite deps cache gave a 500.
  - A 2-character request (Max, Tim) returned 200 `application/x-ndjson`, with events arriving live:
    - round 1 started at +0.1 s;
    - its result came at +31.7 s: rejected, Max ✗ proportions, Tim ✓;
    - round 2 was accepted at +61.8 s;
    - `done` carried `verified: true`.
  - 3.5 was checked at the event level only. The rendering of ✓/✗ is covered by E2E, but nobody has eyeballed it yet. Cost was about $0.085.
- Phase 5 notes:
  - After the user deletes a saved scene, its attempt can be saved again, until cleanup removes the attempt file after 24 h.
  - Cleanup is awaited before the stream opens: at most 50 files, best effort.
  - A forged `image_path` outside `<uid>/attempts/` is cleared but never removed.
  - Failed or pending attempts return 404 on save.
