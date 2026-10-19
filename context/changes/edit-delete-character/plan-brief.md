# Edit and Delete Character — Plan Brief

> Full plan: `context/changes/edit-delete-character/plan.md`

## What & Why

Roadmap S-05 (issue #4), PRD FR-005 (must-have). A user who uploaded a bad reference image, or mistyped a name, has no way to fix it today and is stuck with an inconsistent character. This change lets them replace the reference, rename the character, or delete it. Deletion keeps their generated scenes safe: a character with scenes can't be deleted until those scenes are deleted one by one in the gallery.

## Starting Point

`characters` and `scenes` already have owner-keyed RLS for update and delete, plus cross-account tests. The `scenes → characters` composite FK uses `on delete no action`, so deleting a character that has scenes already fails with `23503`. The reference file lives at `<uid>/references/<id>.<ext>`. No service, route or UI edits or deletes anything yet, and scenes can't be deleted at all.

## Desired End State

Each character card opens `/characters/[id]`, which shows the current image and offers:
- **Replace image.** Same rules as create: PNG, JPEG or WebP, at most 4 MB.
- **Rename.** Names stay unique per user, ignoring case.
- **Delete.** Behind a confirm step, and only when the character has no scenes. Otherwise the page shows "<Name> has N scenes — delete them in the gallery first" with a link.

Each `/gallery` card gets a Delete action with its own confirm step. Old scenes keep their images and show the new name after a rename.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Scenes on character delete | Block while scenes exist (existing `no action` FK, no migration) | Generated scenes are never lost as a side effect of deleting a character. |
| Closing the block gap | Add per-scene delete to `/gallery` | Without it, a character with any scene could never be deleted. |
| Placement | New page `/characters/[id]` | Pure Astro with form POST like S-01, room for the image and the scene-count warning. |
| Delete confirmation | Server-rendered confirm state (`?confirm=delete`, `?delete=<id>`), POST to mutate | Works without JS, shows exact names and counts, and is easy to test with role locators. |
| Rename | In scope | Fixes a typo without delete and recreate. Scenes point at the character by id, so old scenes follow the new name. |
| Replace mechanics | Path stays `<uid>/references/<id>.<ext>`. Same extension: overwrite (`upsert`). New extension: upload, update row, remove old file | Keeps the documented path contract, and a row never points at a missing file. |
| Cleanup failures | Compensate where possible, otherwise log and leave a file nothing points to | Same pattern as `createCharacter` and `generateSceneForCharacter`. |
| Testing | Integration tests for services against local Supabase, plus one e2e spec with 2 tests | Covers file and row consistency, isolation, and both real user flows. |

## Scope

**In scope:**
- `getCharacter`, `replaceCharacterReference`, `renameCharacter`, `deleteCharacter`, `deleteScene`
- `/characters/[id]` page
- `POST /api/characters/[id]/{reference,name,delete}` and `POST /api/scenes/[id]/delete`
- Gallery confirm state, links from the character list, a contract-surfaces note
- `tests/character-edit.test.ts`, `deleteScene` cases, `tests/e2e/character-edit-delete.spec.ts`

**Out of scope:**
- Cascading or detaching scenes, bulk scene delete, multiple references
- Regenerating scenes after a reference change
- A job to clean up leftover files, React islands for these forms, migrations or new RLS

## Architecture / Approach

Plain HTML forms on Astro pages POST to `src/pages/api/**` routes. These validate with zod (create's name and reference rules, factored out), call services that use the request's Supabase client (so RLS applies), and redirect 303 with `?error=` on failure. Every mutation `.select()`s what it changed, so an id hidden by RLS reads as `not_found`. The block is enforced by Postgres `23503`, not by the advisory scene count.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Character edit services | Four services and an integration test (replace with a changed extension, duplicate, blocked delete, isolation) | Removing the old file before the row points at the new one would leave a row pointing at a missing file |
| 2. Character page and routes | `/characters/[id]`, three POST routes, card links | Error and redirect mapping per kind; 404 for an id hidden by RLS or not a uuid |
| 3. Scene delete in gallery | `deleteScene`, its route, and the `?delete=` confirm on gallery cards | Attempts must stay untouched so the daily cap isn't reset |
| 4. E2E | One spec with 2 tests, plus a deliberate-break check | Generation needs fresh accounts and the OpenRouter mock |

**Prerequisites:** S-01, S-02 and S-04 done. Local Supabase running. Playwright and the OpenRouter mock set up.
**Estimated effort:** About 1–2 sessions across 4 phases.

## Open Risks & Assumptions

- The gallery shows only the newest 60 scenes. A character with more than 60 scenes is unblocked only after its newer scenes are deleted and the older ones come into view.
- Overwriting a same-extension reference at the same path relies on storage serving the new bytes under a fresh signed URL. Local Supabase has no CDN; hosted Smart CDN revalidates on overwrite.
- A scene saved after the page was rendered is still caught by `23503` at confirm time; the user then sees the "delete its scenes first" error.

## Success Criteria (Summary)

- A user can fix a character's reference image or name and sees the change everywhere, while old scenes keep their images.
- A character with no scenes can be deleted after a confirm step. One with scenes can be deleted once its scenes are deleted in the gallery. Nothing is lost without the user explicitly confirming it.
- Another account's ids change nothing, and no failure leaves a row pointing at a missing file.
