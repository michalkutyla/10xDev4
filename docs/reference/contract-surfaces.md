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
- **Verified by**: `tests/isolation.test.ts` (storage cases, including an over-limit upload).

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
- **Unique constraint `characters_id_owner_id_key`**: `unique (id, owner_id)`, added in `supabase/migrations/20261009222656_scenes.sql` as the target of the `scenes` composite foreign key. Do not drop it while `scenes` references it.
- **Verified by**: `tests/isolation.test.ts` (`table characters` cases).

## Table `scenes`

- **Defined in**: `supabase/migrations/20261009222656_scenes.sql`
- **Columns**: `id uuid` (default `gen_random_uuid()`), `owner_id uuid` (per the `owner_id` contract above), `character_id uuid not null`, `prompt text not null` (1–1000 characters, equal to `btrim(prompt)`; a violation surfaces as Postgres `23514`), `image_path text not null`, `model text not null`, `cost_usd numeric` (nullable — the provider may not report a cost; the total across all generate+judge attempts of the request, see `scene_attempts`), `created_at timestamptz not null default now()`. Indexes on `owner_id` and `character_id`.
- **Composite FK**: `(character_id, owner_id) references characters (id, owner_id)` (`scenes_character_id_owner_id_fkey`) — a scene can only reference a character of the same owner. FK checks bypass RLS, so this is what stops one account from attaching a scene to another account's character; a violation surfaces as Postgres `23503`. Uses the default `on delete no action` (checked at end of statement), not `restrict` (checked immediately, which would block the `auth.users` cascade that deletes a user's characters and scenes in one statement). Deleting a character that still has scenes is rejected (`23503`). The app surfaces `23503` as 'delete its scenes first' (S-05).
- **`image_path`**: `<uid>/scenes/<scene_id>.<ext>` in the `images` bucket.
- **Verified by**: `tests/isolation.test.ts` (`table scenes` cases, plus the `scenes` storage case).

## Table `scene_attempts`

- **Defined in**: `supabase/migrations/20261011055613_scene_attempts.sql`
- **Columns**: `id uuid` (default `gen_random_uuid()`), `owner_id uuid` (per the `owner_id` contract above), `request_id uuid not null`, `attempt_number smallint not null` (`>= 1`), `generator_model text not null`, `judge_model text`, `status text not null default 'pending'` (one of `pending`, `accepted`, `rejected`, `failed`), `cost_usd numeric` (nullable; generate + judge for this attempt), `reasons text[]` (judge verdict reasons), `error_kind text`, `created_at timestamptz not null default now()`, `finished_at timestamptz`. Unique `(request_id, attempt_number)`; index on `(owner_id, created_at)`.
- **`request_id`**: groups the attempts of one scene request; when an attempt is accepted it equals the `scenes.id` of that request. Not a foreign key, and there is no character foreign key (avoids the cross-owner FK problem and coupling with character deletion).
- **Deliberate deviation from the `owner_id` template**: RLS enabled with exactly three policies `to authenticated` — `scene_attempts: owner can select`, `scene_attempts: owner can insert` (`with check`), `scene_attempts: owner can update` (`using` + `with check`). **No delete policy.** Privileges: `update, delete` revoked from `authenticated` and `anon`, then `update (status, judge_model, cost_usd, reasons, error_kind, finished_at)` granted to `authenticated`. A disallowed column update or a delete fails with Postgres `42501`.
- **Why the cap depends on this**: the daily attempt limit (`DAILY_ATTEMPT_LIMIT` per `DAILY_ATTEMPT_WINDOW_HOURS` in `src/lib/scenes-constants.ts`) counts these rows by `created_at`. If an owner could delete rows or rewrite `created_at`, they could reset their own count. Supabase grants table-wide update by default, so the column grant — not RLS alone — is what makes the log tamper-resistant. Do not "fix" this table back to the four-policy template.
- **Verified by**: `tests/isolation.test.ts` (`table scene_attempts` cases, including the column-grant and no-delete tamper cases).
