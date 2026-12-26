-- =============================================================================
-- Migration: scene_characters (scene <-> character link table, S-06)
--
-- A scene now shows 1-5 characters. The scene -> character relation moves from
-- `scenes.character_id` into the owned link table `scene_characters`, one row
-- per (scene, character), with `position` giving the order the characters are
-- listed in (0-based). The "at most 5 characters per scene" rule is enforced
-- by the API, not here; the database enforces one row per character per scene
-- (primary key) and one character per position (unique (scene_id, position)).
--
-- `scene_characters` follows the ownership pattern defined in
-- 20260929073753_per_user_isolation.sql:
--   1. an `owner_id uuid not null default auth.uid()` column referencing
--      auth.users(id) on delete cascade, plus an index on it;
--   2. row level security enabled;
--   3. one policy per operation (select, insert, update, delete) granted
--      `to authenticated`, each keyed on `(select auth.uid()) = owner_id`
--      (update: both `using` and `with check` so a row cannot be reassigned);
--   4. no `anon` policies - anonymous access is denied.
--
-- Cross-owner links are blocked by two composite foreign keys (FK checks
-- bypass RLS, so plain `scene_id` / `character_id` FKs would let user B link
-- user A's character, or link anything to user A's scene):
--   (scene_id, owner_id)     references scenes (id, owner_id)     on delete cascade
--   (character_id, owner_id) references characters (id, owner_id)
-- A violation surfaces as Postgres code 23503. The scenes side needs the new
-- `scenes_id_owner_id_key unique (id, owner_id)`; the characters side reuses
-- `characters_id_owner_id_key` (20261009222656_scenes.sql).
--
-- Deleting a scene deletes its links (`on delete cascade`).
--
-- The character FK uses the default `on delete no action`, NOT `restrict`,
-- for the same reason as the old scenes FK: `restrict` is checked immediately
-- and would block the auth.users cascade that deletes a user's characters,
-- scenes and links in one statement; `no action` is checked at end of
-- statement, after the cascade has removed the links too. Deleting a
-- character that still appears in any scene is rejected (23503), which the
-- app maps to `has_scenes`. This FK now carries that rule; the old
-- `scenes_character_id_owner_id_fkey` is dropped with `scenes.character_id`.
--
-- Backfill: every existing scene becomes a single-character scene - one link
-- row at position 0 from its `character_id` - before the column is dropped.
-- Forward-only; a rollback re-adds the column from the position-0 link.
--
-- `scene_attempts.character_results` (nullable jsonb, an array of
-- `{ name, accepted, reasons }`) records the per-character judge results of an
-- attempt. It is an outcome column, so it joins the column-level update grant
-- (see 20261011055613_scene_attempts.sql).
-- =============================================================================


-- -----------------------------------------------------------------------------
-- scenes: (id, owner_id) unique, as the target of the scene_characters composite FK
-- -----------------------------------------------------------------------------
alter table public.scenes
  add constraint scenes_id_owner_id_key unique (id, owner_id);


-- -----------------------------------------------------------------------------
-- scene_characters
-- -----------------------------------------------------------------------------
create table public.scene_characters (
  scene_id uuid not null,
  character_id uuid not null,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  position smallint not null,
  created_at timestamptz not null default now(),
  constraint scene_characters_pkey primary key (scene_id, character_id),
  constraint scene_characters_scene_id_position_key unique (scene_id, position),
  -- the scene must belong to the link's owner; deleting the scene deletes its links
  constraint scene_characters_scene_id_owner_id_fkey
    foreign key (scene_id, owner_id) references public.scenes (id, owner_id) on delete cascade,
  -- the character must belong to the link's owner (default `no action`, see header)
  constraint scene_characters_character_id_owner_id_fkey
    foreign key (character_id, owner_id) references public.characters (id, owner_id)
);

create index scene_characters_owner_id_idx on public.scene_characters (owner_id);

create index scene_characters_character_id_idx on public.scene_characters (character_id);

alter table public.scene_characters enable row level security;

-- authenticated users can read only their own links
create policy "scene_characters: owner can select"
  on public.scene_characters
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

-- authenticated users can insert only links they own
create policy "scene_characters: owner can insert"
  on public.scene_characters
  for insert
  to authenticated
  with check ((select auth.uid()) = owner_id);

-- authenticated users can update only their own links and cannot reassign owner_id
create policy "scene_characters: owner can update"
  on public.scene_characters
  for update
  to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

-- authenticated users can delete only their own links
create policy "scene_characters: owner can delete"
  on public.scene_characters
  for delete
  to authenticated
  using ((select auth.uid()) = owner_id);


-- -----------------------------------------------------------------------------
-- backfill: one link per existing scene, then drop scenes.character_id
-- -----------------------------------------------------------------------------
insert into public.scene_characters (scene_id, character_id, owner_id, position)
select id, character_id, owner_id, 0
from public.scenes;

alter table public.scenes
  drop constraint scenes_character_id_owner_id_fkey;

drop index public.scenes_character_id_idx;

alter table public.scenes
  drop column character_id;


-- -----------------------------------------------------------------------------
-- scene_attempts: per-character judge results (outcome column, see header)
-- -----------------------------------------------------------------------------
alter table public.scene_attempts
  add column character_results jsonb;

grant update (character_results)
  on public.scene_attempts to authenticated;
