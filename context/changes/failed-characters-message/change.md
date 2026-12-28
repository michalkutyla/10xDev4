---
change_id: failed-characters-message
title: Failed characters message with judge feedback and last attempt (S-08)
status: implementing
created: 2026-12-27
updated: 2026-12-28
archived_at: null
---

## Notes

Roadmap S-08 (FR-011), extended by the human on 2026-12-27 with parked idea 2: generation status with the judge's feedback per character, and on failure show the last rejected attempt (instead of only a message).

### Implementation notes (2026-12-28)

- The "no image" 422 is effectively unreachable with the real loop. Exhaustion always has a rejected image, and when every round fails the provider error is returned. The 422 is kept as a defensive `done.ok=false`.
- Owners can flip `scene_characters.verified` on their own rows, because the table-wide update grant from S-06 covers it. This affects only their own data.
- `context/foundation/test-plan.md` risk #2 and Phase 1 §3 still describe "no image after exhaustion". They need an update via `/10x-test-plan`, since this change did not edit that file.
- The E2E mock gained `GET /__e2e/calls` (generate and judge counters) and delays rejecting judge answers by 500 ms, so round status stays visible for web-first assertions.
