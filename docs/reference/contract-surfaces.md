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
- **`image_path`**: `<uid>/references/<character_id>.<ext>` in the `images` bucket.
- **Verified by**: `tests/isolation.test.ts` (`table characters` cases).
