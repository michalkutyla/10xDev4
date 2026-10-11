-- =============================================================================
-- Migration: scene_attempts (generate + judge attempt log)
--
-- `scene_attempts` logs every generate+judge attempt made for a scene request.
-- It is insert-mostly: one row is inserted when an attempt starts and its
-- outcome columns are filled in when the attempt finishes. The daily attempt
-- cap counts these rows per owner over a rolling window, and each row carries
-- the attempt's cost (generate + judge) and the judge's verdict reasons.
--
-- `request_id` groups the attempts of one scene request; it equals the
-- `scenes.id` of the request when an attempt is accepted. It is deliberately
-- not a foreign key (the scene row does not exist until an attempt is
-- accepted). There is also no character foreign key: a plain `character_id`
-- FK would bypass RLS across owners, and a composite FK would couple attempt
-- history to character deletion.
--
-- `scene_attempts` follows the ownership pattern defined in
-- 20260929073753_per_user_isolation.sql (owner_id column, RLS, policies
-- `to authenticated` keyed on `(select auth.uid()) = owner_id`, no `anon`
-- policies) WITH A DOCUMENTED DEVIATION:
--   1. there is NO delete policy, and the delete privilege is revoked - an
--      owner cannot erase attempts to reset the daily cap;
--   2. update is limited by column privileges to the outcome columns
--      (status, judge_model, cost_usd, reasons, error_kind, finished_at).
--      RLS alone is not enough: Supabase grants table-wide update to
--      `authenticated` by default, so without the revoke an owner could
--      rewrite `created_at` (or `request_id`, `attempt_number`) through the
--      update policy and move attempts out of the 24 h window.
-- A disallowed column update or a delete surfaces as Postgres code 42501.
-- Do not "fix" this table back to the four-policy template.
--
-- `cost_usd` is nullable: the provider may not report a cost.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- scene_attempts
-- -----------------------------------------------------------------------------
create table public.scene_attempts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  request_id uuid not null,
  attempt_number smallint not null check (attempt_number >= 1),
  generator_model text not null,
  judge_model text,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'rejected', 'failed')),
  cost_usd numeric,
  reasons text[],
  error_kind text,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint scene_attempts_request_id_attempt_number_key unique (request_id, attempt_number)
);

-- serves both owner lookups and the daily-cap count (owner_id, created_at >= ...)
create index scene_attempts_owner_id_created_at_idx on public.scene_attempts (owner_id, created_at);

alter table public.scene_attempts enable row level security;

-- authenticated users can read only their own attempts
create policy "scene_attempts: owner can select"
  on public.scene_attempts
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

-- authenticated users can insert only attempts they own
create policy "scene_attempts: owner can insert"
  on public.scene_attempts
  for insert
  to authenticated
  with check ((select auth.uid()) = owner_id);

-- authenticated users can update only their own attempts and cannot reassign owner_id
-- (which columns may change is limited by the column grant below)
create policy "scene_attempts: owner can update"
  on public.scene_attempts
  for update
  to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

-- no delete policy (see header)


-- -----------------------------------------------------------------------------
-- privileges: no delete, update limited to the outcome columns (see header)
-- -----------------------------------------------------------------------------
revoke update, delete on public.scene_attempts from authenticated, anon;

grant update (status, judge_model, cost_usd, reasons, error_kind, finished_at)
  on public.scene_attempts to authenticated;
