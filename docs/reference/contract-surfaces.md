# Contract surfaces

Load-bearing names: renaming or reshaping any of these breaks migrations, storage policies, app code or tests that depend on them. Change them only through a planned change that updates every dependent listed here.

## Storage bucket `images`

- **Defined in**: `supabase/migrations/20260929073753_per_user_isolation.sql`
- **Visibility**: private (`public = false`) — objects are reachable only through storage policies or signed URLs, never via a public URL.
- **Allowed MIME types**: `image/png`, `image/jpeg`, `image/webp`.
- **File size limit**: `file_size_limit = 4194304` (4 MB), set in `supabase/migrations/20261003132858_characters.sql`. Applies to every kind in the bucket, including `scenes`.
- **Path convention**: `<user_id>/<kind>/<file>` (e.g. `<uid>/references/abc.png`). The first folder segment must be the owner's `auth.uid()`; all four policies (select/insert/update/delete, `to authenticated`) check `(storage.foldername(name))[1] = auth.uid()::text`.
- **Kinds**:
  - `references` — reference images.
  - `scenes` — scene images.
  - `attempts` — the stored image of every judged scene attempt (S-08 Phase 5): `<uid>/attempts/<request_id>/<attempt_number>.<ext>`, recorded in `scene_attempts.image_path`. Covered by the existing first-segment policies (no new policy). Unsaved attempt files older than `ATTEMPT_IMAGE_RETENTION_HOURS` (24) are removed, at most `ATTEMPT_IMAGE_CLEANUP_BATCH` (50) per call, at the start of the same user's next generation (`cleanupExpiredAttemptImages` in `src/lib/services/scenes.ts`, best effort, driven by `image_path`; it removes only paths under `<uid>/attempts/`). A saved attempt gets its own copy under `scenes/`, so the cleanup never touches a file a scene uses.
- **Verified by**: `tests/isolation.test.ts` (storage cases, including an over-limit upload and the `attempts` kind: unreadable and uncopyable by another account).

## Column contract `owner_id`

Every user-owned table carries:

```sql
owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade
```

plus an index on `owner_id`, RLS enabled, and one policy per operation `to authenticated` keyed on `(select auth.uid()) = owner_id` (select/delete: `using`; insert: `with check`; update: `using` + `with check`). No `anon` policies. App code never sets `owner_id` explicitly and never uses a `service_role` key.

- **Template**: `supabase/migrations/20260929073753_per_user_isolation.sql`
- **Verified by**: `tests/isolation.test.ts` — every new owned table gets cross-account cases there.

## Table `isolation_probe` (test-only)

- **Defined in**: `supabase/migrations/20260929073753_per_user_isolation.sql`
- **Columns**: `id uuid`, `owner_id uuid` (per the contract above), `note text`, `created_at timestamptz`.
- **Purpose**: holds no product data; exists only so `tests/isolation.test.ts` can verify the `owner_id` + RLS pattern end to end. Do not use it from app code.

## Table `characters`

- **Defined in**: `supabase/migrations/20261003132858_characters.sql`
- **Columns**: `id uuid` (default `gen_random_uuid()`), `owner_id uuid` (per the `owner_id` contract above), `name text not null` (1–50 characters, equal to `btrim(name)`), `image_path text not null`, `created_at timestamptz not null default now()`.
- **Uniqueness**: unique index on `(owner_id, lower(name))` — names are unique per owner, case-insensitively; a violation surfaces as Postgres `23505`. Different owners may reuse the same name.
- **`image_path`**: `<uid>/references/<character_id>.<ext>` in the `images` bucket. Replacing keeps `<uid>/references/<character_id>.<ext>`; the extension follows the new file.
- **Unique constraint `characters_id_owner_id_key`**: `unique (id, owner_id)`, added in `supabase/migrations/20261009222656_scenes.sql` as the target of a composite foreign key — since `supabase/migrations/20261226212839_scene_characters.sql`, the `scene_characters` one. Do not drop it while `scene_characters` references it.
- **Verified by**: `tests/isolation.test.ts` (`table characters` cases).

## Table `scenes`

- **Defined in**: `supabase/migrations/20261009222656_scenes.sql`; reshaped in `supabase/migrations/20261226212839_scene_characters.sql`.
- **Columns**: `id uuid` (default `gen_random_uuid()`), `owner_id uuid` (per the `owner_id` contract above), `prompt text not null` (1–1000 characters, equal to `btrim(prompt)`; a violation surfaces as Postgres `23514`), `image_path text not null`, `model text not null`, `cost_usd numeric` (nullable — the provider may not report a cost; the total across all generate+judge attempts of the request, see `scene_attempts`), `created_at timestamptz not null default now()`. Index on `owner_id`.
- **Characters**: a scene's characters live in `scene_characters` (below). `scenes.character_id`, its FK `scenes_character_id_owner_id_fkey` and its index `scenes_character_id_idx` were dropped by the `scene_characters` migration, after backfilling one link per scene.
- **Unique constraint `scenes_id_owner_id_key`**: `unique (id, owner_id)`, the target of the `scene_characters` scene-side composite FK. Do not drop it while `scene_characters` references it.
- **`image_path`**: `<uid>/scenes/<scene_id>.<ext>` in the `images` bucket.
- **Verified by**: `tests/isolation.test.ts` (`table scenes` cases, plus the `scenes` storage case).

## Table `scene_characters`

- **Defined in**: `supabase/migrations/20261226212839_scene_characters.sql`; `verified` added in `supabase/migrations/20261228130637_scene_character_verified.sql`.
- **Columns**: `scene_id uuid not null`, `character_id uuid not null`, `owner_id uuid` (per the `owner_id` contract above), `position smallint not null` (0-based order in which the scene's characters are listed), `verified boolean not null default true`, `created_at timestamptz not null default now()`. Primary key `(scene_id, character_id)`; unique `(scene_id, position)` (`scene_characters_scene_id_position_key`). Indexes on `owner_id` and `character_id`. RLS with the four template policies (`scene_characters: owner can select|insert|update|delete`). At most 5 characters per scene is enforced by the API, not the database.
- **Composite FK `scene_characters_scene_id_owner_id_fkey`**: `(scene_id, owner_id) references scenes (id, owner_id) on delete cascade` — a link can only point at a scene of the same owner; deleting a scene deletes its links.
- **Composite FK `scene_characters_character_id_owner_id_fkey`**: `(character_id, owner_id) references characters (id, owner_id)` — a link can only point at a character of the same owner. Uses the default `on delete no action` (checked at end of statement), not `restrict` (checked immediately, which would block the `auth.users` cascade that deletes a user's characters, scenes and links in one statement). Deleting a character that still appears in any scene is rejected (`23503`); the app surfaces it as `has_scenes`, 'delete its scenes first' (S-05). The gallery embed names this FK (`characters!scene_characters_character_id_owner_id_fkey(name)`), so renaming it breaks `listScenes`.
- **Why composite**: FK checks bypass RLS, so plain FKs would let one account link another account's character to its own scene, or link anything to another account's scene; either violation surfaces as Postgres `23503`.
- **`verified`**: whether this character passed the judge in the scene's saved image. Every link of an accepted scene is `true` (the insert omits the column). A rejected attempt the user saves (`POST /api/scenes/attempts/[id]/save`, S-08 Phase 5) becomes an unverified scene: its links are `false` for the characters the judge rejected in that attempt (`scene_attempts.character_results`) and `true` for the rest. Nothing is saved automatically when the attempt limit runs out. A scene is verified when all its links are `true`; `listScenes` (`SCENE_GALLERY_COLUMNS` embeds `verified`) returns `verified` and `failedCharacters` (the `false` links' names in `position` order), and `POST /api/scenes` and the save route return the same pair on the new scene. The table keeps the default table-wide update grant, so an owner can change `verified` on their own links; the flag only labels the owner's own scenes.
- **Write order**: the app inserts the `scenes` row, then its links (two PostgREST calls, no transaction). If the link insert fails, the scene row is deleted and then its file removed (`src/lib/services/scenes.ts`).
- **Verified by**: `tests/isolation.test.ts` (`table scene_characters` cases, including both cross-owner link cases, `verified` in the read-backs and the cascade on scene delete); `tests/character-edit.test.ts` and `tests/scene-gallery.test.ts` (`sceneCount` and `has_scenes` through links; `verified` / `failedCharacters` mapping); `tests/scene-attempt-save.test.ts` (`verified = false` links exactly for the rejected characters of a saved attempt).

## Table `scene_attempts`

- **Defined in**: `supabase/migrations/20261011055613_scene_attempts.sql`
- **Columns**: `id uuid` (default `gen_random_uuid()`), `owner_id uuid` (per the `owner_id` contract above), `request_id uuid not null`, `attempt_number smallint not null` (`>= 1`), `generator_model text not null`, `judge_model text`, `status text not null default 'pending'` (one of `pending`, `accepted`, `rejected`, `failed`), `cost_usd numeric` (nullable; generate + judge for this attempt), `reasons text[]` (judge verdict reasons), `error_kind text`, `character_results jsonb` (nullable; an array of `{ name, accepted, reasons }` per character judged in this attempt, added in `supabase/migrations/20261226212839_scene_characters.sql`), `image_path text` (nullable; the attempt's stored image `<uid>/attempts/<request_id>/<attempt_number>.<ext>`, set for every judged round whose upload succeeded and cleared by the cleanup, added in `supabase/migrations/20261228141050_scene_attempt_images.sql`), `created_at timestamptz not null default now()`, `finished_at timestamptz`. Unique `(request_id, attempt_number)`; index on `(owner_id, created_at)`.
- **`request_id`**: groups the attempts of one scene request; when an attempt is accepted it equals the `scenes.id` of that request. A saved rejected attempt becomes the scene whose `id` equals the attempt's `id` (which makes a second save a 409). Not a foreign key, and there is no character foreign key (avoids the cross-owner FK problem and coupling with character deletion).
- **Deliberate deviation from the `owner_id` template**: RLS enabled with exactly three policies `to authenticated` — `scene_attempts: owner can select`, `scene_attempts: owner can insert` (`with check`), `scene_attempts: owner can update` (`using` + `with check`). **No delete policy.** Privileges: `update, delete` revoked from `authenticated` and `anon`, then `update (status, judge_model, cost_usd, reasons, error_kind, finished_at)` granted to `authenticated`, plus `update (character_results)` granted by the `scene_characters` migration and `update (image_path)` granted by the `scene_attempt_images` migration. A disallowed column update or a delete fails with Postgres `42501`.
- **Why the cap depends on this**: the daily attempt limit (`DAILY_ATTEMPT_LIMIT` per `DAILY_ATTEMPT_WINDOW_HOURS` in `src/lib/scenes-constants.ts`) counts these rows by `created_at`. If an owner could delete rows or rewrite `created_at`, they could reset their own count. Supabase grants table-wide update by default, so the column grant — not RLS alone — is what makes the log tamper-resistant. Do not "fix" this table back to the four-policy template.
- **Verified by**: `tests/isolation.test.ts` (`table scene_attempts` cases, including the column-grant and no-delete tamper cases and `image_path`); `tests/scenes-route.test.ts` (`image_path` per judged round, the cleanup).

## Route `POST /api/scenes/attempts/[id]/save`

- **Defined in**: `src/pages/api/scenes/attempts/[id]/save.ts`, service `saveSceneAttempt` in `src/lib/services/scenes.ts` (S-08 Phase 5).
- **Body**: `{ characterIds: uuid[1..5], scenePrompt }` (the `generateSceneSchema`); the client sends what it generated with.
- **Effect**: loads the attempt under RLS; it must be `rejected` with `image_path` set under `<uid>/attempts/`; the characters must resolve under RLS with the names in `character_results`. Copies the file to `<uid>/scenes/<attempt_id>.<ext>` (Storage `copy`) and inserts the scene (`id` = attempt id, `cost_usd` = the request's total) and its links (`verified` per character, positions in name order). Returns 201 `{ scene }` (`GeneratedSceneResult`, `verified: false`).
- **Errors** (`{ error: { kind, message } }`): 401 `unauthorized`; 400 `invalid_request` (body, or characters that don't match the attempt); 404 `attempt_not_found` (unknown, another account's, or a failed/unfinished attempt); 409 `already_saved` (an accepted attempt, or a second save); 410 `attempt_expired` (no stored file any more); 500 `save_failed`; 503 `not_configured`.
- **Stream contract**: `POST /api/scenes` `round_result` lines carry `attemptId` and `imageUrl` (signed, same TTL as scenes; `null` for a failed round or a failed upload), the input to this route.
- **Verified by**: `tests/scene-attempt-save.test.ts`; E2E `tests/e2e/scene-exhaustion-save-attempt.spec.ts` and `tests/e2e/scene-unverified-character.spec.ts`.
