# Judge-verified scene (S-03): Plan Brief

> Full plan: `context/changes/judge-verified-scene/plan.md`
> Research: `context/changes/judge-verified-scene/research.md`

## What & Why

Scene generation becomes a server-side loop: generate → judge → verdict, at most 3 attempts per request. Only a judge-accepted image reaches the user; otherwise they get a clear "no matching result" message. This meets the core PRD promise (US-01, FR-007). A per-user daily cap and a tamper-resistant attempt log close the cost hole S-02 left open, where only a client-side button lock limited spend.

## Starting Point

S-02 makes one `generateScene` call per click and saves whatever comes back (`src/lib/services/scenes.ts:133`). The judge (`judgeScene`) and the accept/reject rule (`computeVerdict`) were built and tested in the F-02 spike, but only the flag-gated spike route calls them. Nothing records attempts.

## Desired End State

A user clicks Generate and waits about 19–60 s. The progress text now says the scene is being generated *and checked*. They see either an image the judge accepted, or a message that 3 tries didn't keep the character's look. After 60 attempts in 24 h, further requests return a daily-limit message without calling any paid API. Every attempt's cost and verdict are stored per user.

## Key Decisions Made

| Decision | Choice | Why | Source |
| --- | --- | --- | --- |
| Attempts per scene | 3 (worst case ≈ $0.07) | P(≥1 true match) ≈ 94% with a good judge; matches the spike's cost table (answers #10) | Plan |
| Spend guard beyond one request | + 60 attempts per user per rolling 24 h (≈ $1.40/day) | Bounds scripted or multi-tab abuse S-02 flagged | Plan |
| What uses an attempt | Every round that starts a generate call; `content_filtered`/`auth`/`rate_limit` abort the request | Cost and wall time strictly bounded by the cap | Plan |
| Judge quality | Wire the current Haiku 4.5 checklist as is | Fastest delivery; tuning deferred, risk accepted | Plan |
| Attempt record | `scene_attempts`: select/insert, update only outcome columns via column grants, no delete | The owner can't erase or backdate rows, so the 24 h count is tamper-proof; keeps cost and verdict data | Plan |
| Closed tab mid-loop | Accept the loss, as in S-02 | Keeps the synchronous design; background jobs parked (answers #9) | Plan / Research |
| Progress UI | Keep the single fetch and timer; new copy, slow hint at 45 s | Meets the "continuous signal" NFR with no protocol change | Plan |
| Loop placement | Pure `runVerifiedGeneration` with injected generate, judge and store | Every branch unit-testable without Supabase or network | Plan |

## Scope

**In scope:**
- `scene_attempts` migration, constants, contract-surface docs, isolation tests
- Loop, new error kinds (`no_matching_result` 422, `daily_limit` 429), route mapping, unit tests
- Progress copy and the slow-hint threshold

**Out of scope:**
- Judge checklist tuning and judge comparison
- Job state or resume for closed tabs
- Streamed progress, attempt history UI, gallery (S-04)
- Env-configurable limits and a concurrency lock
- Changes to the spike route

## Architecture / Approach

`POST /api/scenes` → `generateSceneForCharacter` (lookup, reference download, `sceneId` created up front) → `runVerifiedGeneration`. Each round: count the last 24 h → insert a `pending` attempt row (`request_id = sceneId`) → generate → judge → `computeVerdict` → finish the row. On the first accept the image is uploaded, and a `scenes` row is inserted with the total request cost. All DB access uses the user's RLS session.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Attempts log and limits | Table, policies, column grants, constants, docs, isolation tests | Missing the default-grant revoke would let owners rewrite `created_at` and reset the cap |
| 2. Judge-verified generation loop | Bounded loop, new outcomes, route mapping, branch-complete unit tests | Error-accounting branches; making sure no paid call happens without a counted row |
| 3. Progress copy and end-to-end check | Honest waiting copy; manual run with a real key | Real-provider behaviour on the Worker (gpt-image latency there is unmeasured) |

**Prerequisites:** local Supabase running; an OpenRouter key with credit for manual checks; Workers Paid plan (the retry loop exceeds Free's 50 subrequests).
**Estimated effort:** about 2–3 sessions across 3 phases.

## Open Risks & Assumptions

- **Judge accuracy (accepted risk):** in the spike, 5 of the 13 images the judge accepted (38%) were ones you labelled as mismatches. "Only accepted images" will hold mechanically, but some accepted images won't truly match. Tuning is a follow-up change.
- Parallel tabs can overshoot the daily cap by their in-flight attempts. Accepted.
- A closed tab still pays for at least the in-flight attempt. Accepted, as in S-02.
- gpt-image latency and size on the Worker were not measured in the spike.

## Success Criteria (Summary)

- A user only ever receives a judge-accepted image, or an explicit "couldn't match after 3 tries" message.
- No account can trigger more than 60 paid attempts in 24 h, and cannot reset that count with its own session.
- Each user's attempts are invisible to other accounts, which the isolation tests prove.
