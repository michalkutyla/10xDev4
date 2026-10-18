# Scene Gallery — Plan Brief

> Full plan: `context/changes/scene-gallery/plan.md`

## What & Why

A signed-in user gets a `/gallery` page that lists their judge-accepted scenes: image, character name, prompt and date, newest first. This is roadmap S-04 (issue #7) and completes PRD FR-004 (must-have). Without it, a user has no way to see that anything was ever generated once they leave the scene page.

## Starting Point

Accepted scenes are already saved in `public.scenes`, with their files in the private `images` bucket. RLS and cross-account isolation are already tested for both. Nothing lists scenes yet. `SceneGenerator` shows only the scene from the current request.

## Desired End State

From the Topbar, or from a link on `/scenes`, the user opens `/gallery` and sees their newest 60 scenes. Each card shows the image (which opens in a new tab), character name, prompt and a UTC date. With no scenes, an empty state links to `/scenes`. With more than 60, a note says only the newest 60 are shown. When an image fails to sign, a placeholder appears instead. Anonymous visitors are redirected to sign-in.

## Key Decisions Made

| Decision          | Choice                                         | Why (1 sentence)                                                                                          |
| ----------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| What "history" is | Accepted scenes only (`scenes` rows)           | Matches FR-004 and the S-03 rule that only judge-accepted images reach the user. `scene_attempts` has no prompt or image. |
| Placement         | Separate server-rendered `/gallery` page       | Pure Astro, the same as `characters.astro`, with no state shared between React islands. `SceneGenerator` stays untouched. |
| Refresh           | New scene appears on the next visit or reload  | Follows from the placement choice. Live prepend was rejected as extra state for little gain.              |
| Volume            | Newest 60, `created_at desc, id desc`, with a "more exist" note | Keeps the query and signing cost bounded, and daily limits keep MVP volumes small.          |
| Filtering         | None (no pagination, no character filter)      | Smallest scope for the MVP. Pagination is a follow-up if 60 turns out too few.                            |
| Testing           | Integration test for `listScenes` plus one e2e | Covers the data contract and the real generate → gallery path, reusing the existing mock and fresh-account helpers. |

## Scope

**In scope:**
- `listScenes` service, `SceneGalleryItem`/`SceneGalleryPage` types, `GALLERY_SCENE_LIMIT = 60`
- `src/pages/gallery.astro` (list, empty and error states, `hasMore` note)
- `/gallery` in `PROTECTED_ROUTES`, a Topbar "Gallery" link, a "View gallery →" link on `/scenes`
- `tests/scene-gallery.test.ts` (local Supabase) and `tests/e2e/scene-appears-in-gallery.spec.ts`

**Out of scope:**
- Failed or exhausted requests, cost, model or attempt counts on cards
- Pagination, "load more", character filter, a detail page, deleting or downloading scenes
- Live update of the gallery from `SceneGenerator`
- Migrations, RLS changes, new isolation cases, Playwright in CI

## Architecture / Approach

The plan copies the S-01 character-list pattern. `listScenes(supabase)` runs one RLS-scoped query. It embeds the character name through the named composite FK, fetches `limit + 1` rows to derive `hasMore`, and signs all image paths in one batched call (1 h TTL, `null` per failed entry). The page renders the result inside the existing page shell, with no React.

## Phases at a Glance

| Phase                        | What it delivers                                                 | Key risk                                                                    |
| ---------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 1. Scene listing service     | `listScenes` and types, plus an integration test against local Supabase | Equal `created_at` from batch inserts makes the order nondeterministic without the `id` tiebreak |
| 2. `/gallery` page and nav   | Page with list, empty and error states; middleware; Topbar and `/scenes` links | Missing `/gallery` in `PROTECTED_ROUTES` would expose an unauthenticated page shell |
| 3. E2E on the user path      | Spec: generate through the mock → scene visible in `/gallery`, with a deliberate-break check | Must run on a fresh account, because generation writes undeletable attempt rows |

**Prerequisites:** S-02 done (scenes are saved). Local Supabase running with migrations applied. The Playwright setup from M3L4 is in place.
**Estimated effort:** About 1 session across 3 small phases.

## Open Risks & Assumptions

- The embedded name relies on PostgREST resolving the composite FK by name. If the embed fails, the plan's fallback is to log the error and show an empty name, not to throw.
- Signed URLs expire after 1 h, so a page left open longer than that shows broken images until it is reloaded. This is accepted and matches the characters page.
- Scenes beyond the newest 60 can't be reached until pagination is added.

## Success Criteria (Summary)

- A signed-in user sees their own accepted scenes on `/gallery`, newest first, and never sees another account's.
- A scene generated on `/scenes` is visible in the gallery after navigating there, verified by e2e.
- Empty, error, "more than 60" and failed-signing states render sensibly, and anonymous access is redirected.
