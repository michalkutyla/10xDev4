-- =============================================================================
-- Migration: scene_attempts.image_path (stored image of every judged attempt, S-08 Phase 5)
--
-- Every judged round's image (accepted or rejected) is now stored, so the
-- generator can show each attempt and the user can save any rejected attempt
-- to the gallery as a "Not verified" scene. `image_path` points at that file:
--   `<user_id>/attempts/<request_id>/<attempt_number>.<ext>` in the `images` bucket.
-- It is null when the round produced no judged image, when the upload failed,
-- and after cleanup removed the file.
--
-- New storage kind `attempts` in the private `images` bucket. No new storage
-- policy: the four first-segment policies of 20260929073753_per_user_isolation.sql
-- (`(storage.foldername(name))[1] = auth.uid()::text`) already cover every kind.
-- Saving an attempt copies its file to `<user_id>/scenes/<attempt_id>.<ext>`, so a
-- scene never points into `attempts/`, and the cleanup of unsaved attempt files
-- (older than 24 h, at the start of the same user's next generation) can never
-- remove a file a scene uses.
--
-- `image_path` is an outcome column: the app sets it after the upload and clears
-- it after the cleanup, so it joins the column-level update grant of
-- 20261011055613_scene_attempts.sql. The table keeps its documented deviation
-- (no delete policy, no delete privilege, update limited to outcome columns);
-- `created_at`, `request_id`, `attempt_number` and `owner_id` stay non-updatable.
-- =============================================================================


alter table public.scene_attempts
  add column image_path text;

grant update (image_path)
  on public.scene_attempts to authenticated;
