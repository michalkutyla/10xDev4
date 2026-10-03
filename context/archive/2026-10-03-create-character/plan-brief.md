# Create Character — Plan Brief

> Full plan: `context/changes/create-character/plan.md`

## What & Why

Roadmap slice S-01: a signed-in user creates a character with a name and exactly one reference image, and sees a list of their own characters (PRD FR-002, minimal FR-004). It produces the input S-02 needs — a character found by name with its reference image — and settles Open Roadmap Question 1 (duplicate names) by making names unique per user.

## Starting Point

F-01 delivered the ownership pattern (`owner_id` + RLS, private `images` bucket under `<uid>/<kind>/<file>`, cross-account test), but no product tables exist yet. F-02 left the reference size cap to this slice; its spike endpoint already validates png/jpeg/webp ≤ 4 MB. Auth pages use form POST + redirect with `?error=`.

## Desired End State

On `/characters` the user submits a name and an image and returns to the same page with the new character at the top (name + thumbnail). Bad input — empty or > 50-character name, wrong type, > 4 MB, or a name they already use ignoring case and surrounding spaces — shows a readable error and leaves nothing behind. Other accounts never see the characters; anonymous users are sent to sign in.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Duplicate names | Unique per owner on `lower(name)`, name stored trimmed | S-02 looks up by name, so it always gets exactly one match; "Bartek" and "bartek " collide, but two accounts may both have "Bartek". |
| Image limit | png/jpeg/webp, ≤ 4 MB, checked in zod and as bucket `file_size_limit` | Same as the tested F-02 path; enforced in two layers. |
| Write order | Insert row → upload `<uid>/references/<id>.<ext>` → delete row if upload fails | A duplicate name is rejected before storage is touched; the path is deterministic from the id. |
| UI | One protected page `/characters`: form on top, list below | Fewest pages; reuses the auth form-POST pattern. |
| List | Name + thumbnail (batched signed URLs, 1 h), newest first, name 1–50 chars | The user can confirm the reference visually; the newest character appears where they just created it. |

## Scope

**In scope:** `characters` table + RLS + unique name index, bucket 4 MB limit, `POST /api/characters`, `/characters` page with form and list, nav links, isolation tests, smoke checks, contract-surfaces update.

**Out of scope:** edit/delete/replace image (S-05), multiple references per character, client-side resizing, scene gallery (S-04), any AI calls, background orphan cleanup, pagination.

## Architecture / Approach

```
CharacterForm (React) --multipart POST--> /api/characters
   -> services/characters.createCharacter(supabase of request)
        insert characters row (23505 -> duplicate error)
        upload images/<uid>/references/<id>.<ext>   (fail -> delete row)
   -> 303 /characters   |   /characters?error=...
/characters.astro -> listCharacters(): select desc + createSignedUrls batch
```

Everything uses the user's session client so RLS applies; no service-role key.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Data model and isolation | Migration, types, cross-account + uniqueness tests, contract doc | Missing a policy or the bucket limit also capping future scenes |
| 2. Create-character endpoint | Service + `POST /api/characters` with compensation | Upload failure leaving an orphan row |
| 3. Characters page | Form, newest-first list with thumbnails, nav, smoke checks | Form bundle accidentally importing server code |

**Prerequisites:** F-01 done (yes); local Supabase running for tests and smoke.
**Estimated effort:** ~2–3 sessions across 3 phases.

## Open Risks & Assumptions

- The 4 MB bucket limit also applies to future `scenes` objects; F-02 measured ~1.4 MB scenes (Gemini 1K), but gpt-image sizes are not yet proven in production.
- If the compensating delete itself fails, an orphan row without an image can remain; the list shows a placeholder and S-05 deletion can clean it up.
- Signed thumbnail URLs expire after 1 h; a page left open longer shows broken thumbnails until it is reloaded.

## Success Criteria (Summary)

- A user creates a character and sees it with its thumbnail at the top of `/characters`.
- Duplicate, oversized or wrong-type input is rejected with a clear message and leaves no data behind.
- Isolation tests prove a second account cannot read, change or forge another account's characters.
