# Generate scene by name — Plan Brief

> Full plan: `context/changes/generate-scene-by-name/plan.md`

## What & Why

Roadmap slice S-02: a signed-in user picks one of their characters by name, describes a scene, and gets back an image generated with that character's stored reference image. A progress signal stays visible the whole time. This is the earliest proof of product value (US-01, FR-006). The judge comes later (S-03).

## Starting Point

The generator works (`generateScene()`, F-02 spike) but is reachable only through a flag-gated spike route, and it still defaults to Gemini. Characters exist (S-01), with names unique per owner case-insensitively, and the `scenes` storage kind is already reserved in the `images` bucket.

## Desired End State

`/scenes` lets the user choose a character, write a description and click Generate. They see a spinner with elapsed seconds and, after 30 s, a "keep this tab open" hint. After about 12–20 s the image appears. Each successful scene is saved as a `scenes` row plus `<uid>/scenes/<id>.<ext>`, isolated per account, ready for the S-04 gallery.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| Name collisions | Not possible: name → character is unique per owner | Unique index `(owner_id, lower(name))` from S-01 | Research |
| Generator model | `openai/gpt-image-2.5-flare` as default | Same consistency, about 3× cheaper than Gemini | Spike |
| Judge | Not in S-02 | Roadmap splits verification into S-03 | Roadmap |
| Name input | Pick from a list of the user's names + free-text scene; server re-resolves the name case-insensitively | No parsing, no typos, server never trusts a client id | Plan |
| Persistence | Save successful scenes only (table + storage); failures only logged | Gives S-04 its data with minimal states | Plan |
| Progress signal | Client-side: spinner, elapsed seconds, slow hint after 30 s | Enough for one attempt; S-03 adds real per-attempt progress | Plan |
| UI placement | New protected `/scenes` page + topbar link | Natural home for the S-04 gallery | Plan |
| Cost guard | Client-side button lock only | S-03 owns the server-side attempt budget | Plan |
| Spike route | Kept, flag-gated | S-03 needs it to re-score the judge | Plan |
| Cross-owner reference | Composite FK `(character_id, owner_id)` → `characters(id, owner_id)` | FK checks bypass RLS, so this blocks pointing at someone else's character | Plan |

## Scope

**In scope:**
- `scenes` table (RLS, composite FK, prompt check) + isolation tests + contract-surfaces doc
- Default model switch to gpt-image
- `scenes` service (lookup → download reference → generate → upload → insert → signed URL)
- `POST /api/scenes` JSON endpoint with error → status mapping
- `/scenes` page with the `SceneGenerator` React island; middleware, topbar and `/characters` links

**Out of scope:**
- Judge, retries, server-side attempt or rate limits (S-03)
- Pending/job rows, closed-tab recovery, streamed progress
- Gallery or history of past scenes (S-04)
- Deleting characters that have scenes (S-05). The FK blocks it until then.
- Changes to the spike route or the style prompt

## Architecture / Approach

The React island calls `fetch POST /api/scenes {characterName, scenePrompt}`. The endpoint checks the user and the API key, validates with zod, then calls `generateSceneForCharacter`, which uses the request's Supabase client (RLS). That function finds the character with an escaped `ilike` query, downloads the reference from storage, and calls `generateScene` via OpenRouter (gpt-image). It then uploads the image to `<uid>/scenes/`, inserts the `scenes` row (removing the file if the insert fails) and signs the image URL. The endpoint returns `{ scene }`, or `{ error: { kind, message } }`.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. `scenes` data model | Migration, cross-account + FK tests, contract doc | `restrict` FK would block the user-delete cascade; use `no action` |
| 2. Service + `POST /api/scenes` | End-to-end generate + save via JSON API, gpt-image default | LIKE wildcards in names; partial save (file without row) |
| 3. `/scenes` page + progress UI | User-facing generation with continuous progress | gpt-image never ran on Workers; verify after deploy |

**Prerequisites:** Local Supabase running for tests; `OPENROUTER_API_KEY` set in `.env`/`.dev.vars` and as a Worker secret; Workers Paid plan (already in place).
**Estimated effort:** ~2–3 sessions across 3 phases.

## Open Risks & Assumptions

- A closed tab mid-generation costs about $0.023 and saves nothing (roadmap Open Q2, accepted for S-02).
- No server-side cost cap: a script or several tabs can trigger many paid generations until S-03.
- Images are shown unverified; the generator matched the character in only 6/10 spike scenes.
- gpt-image latency and size on Workers haven't been measured in production; covered by the last manual check in Phase 3.

## Success Criteria (Summary)

- A user generates a scene of their own character by picking its name, with visible progress the whole time.
- Saved scenes and their images are visible only to their owner (isolation tests pass).
- Errors come back as readable messages and the form recovers.
