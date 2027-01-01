-- =============================================================================
-- Migration: scene_characters.verified (per-character judge outcome of a scene, S-08)
--
-- When the attempt limit runs out, the last rejected image is now saved as a
-- scene marked "Not verified" instead of being discarded. `verified` records,
-- per (scene, character) link, whether that character passed the judge in the
-- saved image:
--   - `true`  - the character was accepted (every link of an accepted scene);
--   - `false` - the character was rejected in the saved (last rejected) image.
-- A scene is verified when all of its links are `true`; the gallery labels a
-- scene with any `false` link as "Not verified" and names those characters.
--
-- `not null default true`, so every existing link (all from accepted scenes)
-- becomes `true`, and the accepted-scene insert keeps omitting the column.
--
-- No new policy: the four template policies of 20261226212839_scene_characters.sql
-- cover the new column. That table keeps Supabase's default table-wide update
-- grant (no column-level grant, unlike scene_attempts), so an owner can update
-- `verified` on their own links through RLS, as they can `position`. The flag
-- labels the owner's own scenes and guards nothing, so this is not restricted
-- here.
-- =============================================================================


alter table public.scene_characters
  add column verified boolean not null default true;
