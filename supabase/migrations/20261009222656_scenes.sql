-- =============================================================================
-- Migration: scenes (second product table)
--
-- `scenes` records each successfully generated scene: its source character,
-- the prompt, the stored image and generation metadata (model, cost).
--
-- `scenes` follows the ownership pattern defined in
-- 20260929073753_per_user_isolation.sql:
--   1. an `owner_id uuid not null default auth.uid()` column referencing
--      auth.users(id) on delete cascade, plus an index on it;
--   2. row level security enabled;
--   3. one policy per operation (select, insert, update, delete) granted
--      `to authenticated`, each keyed on `(select auth.uid()) = owner_id`
--      (update: both `using` and `with check` so a row cannot be reassigned);
--   4. no `anon` policies - anonymous access is denied.
--
-- Cross-owner references are blocked by a composite foreign key:
--   (character_id, owner_id) references characters (id, owner_id).
-- FK checks bypass RLS, so a plain `character_id` FK would let user B insert
-- a scene pointing at user A's character. The composite FK requires the
-- character to belong to the scene's owner; a violation surfaces as Postgres
-- code 23503. It needs `characters_id_owner_id_key unique (id, owner_id)`.
--
-- The FK uses the default `on delete no action`, NOT `restrict`: `restrict`
-- is checked immediately and would block the auth.users cascade that deletes
-- a user's characters and scenes in one statement; `no action` is checked at
-- end of statement, after the cascade has removed the scenes too. Deleting a
-- character that still has scenes is rejected (23503).
--
-- Prompt rule: 1-1000 characters, with no leading/trailing whitespace
-- (`prompt = btrim(prompt)`). A violation surfaces as Postgres code 23514.
--
-- `image_path` points at the scene image in the private `images` bucket:
--   <owner_id>/scenes/<scene_id>.<ext>
--
-- `cost_usd` is nullable: the provider may not report a cost.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- characters: (id, owner_id) unique, as the target of the scenes composite FK
-- -----------------------------------------------------------------------------
alter table public.characters
  add constraint characters_id_owner_id_key unique (id, owner_id);


-- -----------------------------------------------------------------------------
-- scenes
-- -----------------------------------------------------------------------------
create table public.scenes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  character_id uuid not null,
  prompt text not null
    constraint scenes_prompt_check
    check (char_length(prompt) between 1 and 1000 and prompt = btrim(prompt)),
  image_path text not null,
  model text not null,
  cost_usd numeric,
  created_at timestamptz not null default now(),
  -- the character must belong to the scene's owner (default `no action`, see header)
  constraint scenes_character_id_owner_id_fkey
    foreign key (character_id, owner_id) references public.characters (id, owner_id)
);

create index scenes_owner_id_idx on public.scenes (owner_id);

create index scenes_character_id_idx on public.scenes (character_id);

alter table public.scenes enable row level security;

-- authenticated users can read only their own scenes
create policy "scenes: owner can select"
  on public.scenes
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

-- authenticated users can insert only scenes they own
create policy "scenes: owner can insert"
  on public.scenes
  for insert
  to authenticated
  with check ((select auth.uid()) = owner_id);

-- authenticated users can update only their own scenes and cannot reassign owner_id
create policy "scenes: owner can update"
  on public.scenes
  for update
  to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

-- authenticated users can delete only their own scenes
create policy "scenes: owner can delete"
  on public.scenes
  for delete
  to authenticated
  using ((select auth.uid()) = owner_id);
