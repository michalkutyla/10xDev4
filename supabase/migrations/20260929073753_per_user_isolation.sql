-- =============================================================================
-- Migration: per-user data isolation (ownership pattern template)
--
-- This migration defines the ownership pattern that every user-owned table and
-- all user image storage must follow. Later tables (e.g. characters, scenes)
-- copy this shape.
--
-- Pattern for tables:
--   1. an `owner_id uuid not null default auth.uid()` column referencing
--      auth.users(id) on delete cascade, plus an index on it;
--   2. row level security enabled;
--   3. one policy per operation (select, insert, update, delete) granted
--      `to authenticated`, each keyed on `(select auth.uid()) = owner_id`:
--        - select, delete: `using (...)`
--        - insert:         `with check (...)` only
--        - update:         both `using (...)` and `with check (...)` so a row
--                          cannot be reassigned to another owner;
--   4. no `anon` policies - with RLS enabled, the absence of a policy means
--      anonymous access is denied.
--
-- `(select auth.uid())` is wrapped in a subselect so Postgres evaluates it once
-- per statement instead of once per row.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- isolation_probe
--
-- TEST-ONLY table. It holds no product data and exists solely to verify the
-- ownership + RLS pattern above end to end.
-- -----------------------------------------------------------------------------
create table public.isolation_probe (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  note text,
  created_at timestamptz not null default now()
);

create index isolation_probe_owner_id_idx on public.isolation_probe (owner_id);

alter table public.isolation_probe enable row level security;

-- authenticated users can read only their own rows
create policy "isolation_probe: owner can select"
  on public.isolation_probe
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

-- authenticated users can insert only rows they own
create policy "isolation_probe: owner can insert"
  on public.isolation_probe
  for insert
  to authenticated
  with check ((select auth.uid()) = owner_id);

-- authenticated users can update only their own rows and cannot reassign owner_id
create policy "isolation_probe: owner can update"
  on public.isolation_probe
  for update
  to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

-- authenticated users can delete only their own rows
create policy "isolation_probe: owner can delete"
  on public.isolation_probe
  for delete
  to authenticated
  using ((select auth.uid()) = owner_id);


-- -----------------------------------------------------------------------------
-- images storage bucket
--
-- Private bucket (public = false): objects are reachable only through the
-- policies below (or signed URLs), never via a public URL.
--
-- Storage path convention: <user_id>/<kind>/<file>
--   e.g. <uid>/references/abc.png
-- The first folder segment is the owner's user id; every policy checks it.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, allowed_mime_types)
values ('images', 'images', false, array['image/png', 'image/jpeg', 'image/webp']);

-- authenticated users can read only objects in their own folder
create policy "images: owner can select"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- authenticated users can upload only into their own folder
create policy "images: owner can insert"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- authenticated users can update only their own objects; `with check` stops a
-- move/rename (an UPDATE of `name`) into another user's folder
create policy "images: owner can update"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- authenticated users can delete only their own objects
create policy "images: owner can delete"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
