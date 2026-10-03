-- =============================================================================
-- Migration: characters (first product table) + reference upload size limit
--
-- `characters` follows the ownership pattern defined in
-- 20260929073753_per_user_isolation.sql:
--   1. an `owner_id uuid not null default auth.uid()` column referencing
--      auth.users(id) on delete cascade, plus an index on it;
--   2. row level security enabled;
--   3. one policy per operation (select, insert, update, delete) granted
--      `to authenticated`, each keyed on `(select auth.uid()) = owner_id`
--      (update: both `using` and `with check` so a row cannot be reassigned);
--   4. no `anon` policies - anonymous access is denied.
--
-- Name rule (enforced here, not only in app code):
--   - 1-50 characters, with no leading/trailing whitespace (`name = btrim(name)`);
--   - unique per owner, case-insensitively: unique index on
--     (owner_id, lower(name)). A violation surfaces as Postgres code 23505.
--     Two different owners may each have a character with the same name.
--
-- `image_path` points at the reference image in the private `images` bucket:
--   <owner_id>/references/<character_id>.<ext>
--
-- The `images` bucket gets a 4 MB file size limit (also applies to `scenes`).
-- =============================================================================


-- -----------------------------------------------------------------------------
-- characters
-- -----------------------------------------------------------------------------
create table public.characters (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null
    constraint characters_name_check
    check (char_length(name) between 1 and 50 and name = btrim(name)),
  image_path text not null,
  created_at timestamptz not null default now()
);

create index characters_owner_id_idx on public.characters (owner_id);

-- one name per owner, case-insensitive ("Bartek" and "bartek" collide)
create unique index characters_owner_id_lower_name_key on public.characters (owner_id, lower(name));

alter table public.characters enable row level security;

-- authenticated users can read only their own characters
create policy "characters: owner can select"
  on public.characters
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

-- authenticated users can insert only characters they own
create policy "characters: owner can insert"
  on public.characters
  for insert
  to authenticated
  with check ((select auth.uid()) = owner_id);

-- authenticated users can update only their own characters and cannot reassign owner_id
create policy "characters: owner can update"
  on public.characters
  for update
  to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

-- authenticated users can delete only their own characters
create policy "characters: owner can delete"
  on public.characters
  for delete
  to authenticated
  using ((select auth.uid()) = owner_id);


-- -----------------------------------------------------------------------------
-- images storage bucket: 4 MB file size limit (4 * 1024 * 1024 bytes)
-- -----------------------------------------------------------------------------
update storage.buckets set file_size_limit = 4194304 where id = 'images';
