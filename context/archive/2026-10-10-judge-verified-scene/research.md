---
date: 2026-10-10T22:28:47+02:00
researcher: Claude (Opus 5.5) for Michal Kutyla
git_commit: f8140e1e8e08f8f5ea2d0c6abba9f4ae78a9c324
branch: main
repository: 10xDev4
topic: "S-03 judge-verified-scene: what exists, what was decided, what is open"
tags: [research, codebase, scenes, judge, openrouter, retry-budget, s-03]
status: complete
last_updated: 2026-10-10
last_updated_by: Claude (Opus 5.5)
---

# Research: S-03 judge-verified-scene

**Date**: 2026-10-10T22:28:47+02:00
**Researcher**: Claude (Opus 5.5) for Michal Kutyla
**Git Commit**: f8140e1
**Branch**: main
**Repository**: 10xDev4

## Research Question

Roadmap S-03 (issue #6) says: "the user gets only an image the judge accepted (after any retries), and once the attempt limit is used up, a clear failure message."

This research answers three questions:

1. What in the codebase already supports this outcome?
2. Where does the judge-and-retry loop plug into the shipped S-02 flow?
3. Which decisions are settled, which numbers were measured, and what is still open before `/10x-plan`?

## Summary

**Most of the AI building blocks exist; only the wiring is missing.**

- `judgeScene` and `computeVerdict` were built in F-02 (`src/lib/services/ai/judge.ts:121`, `:162`) and are unit-tested (`tests/ai-services.test.ts:62-96`, `:195-264`).
- The only code path that calls them is the flag-gated spike route (`src/pages/api/spike/generate.ts:89-101`). It does one generate → judge pass with no retry.
- The S-02 production path, `generateSceneForCharacter`, makes one `generateScene` call (`src/lib/services/scenes.ts:133`) and then uploads the result and inserts the row. It has no judge, no loop and no attempt counter.

**The insertion point is a single function.** S-03 replaces step 3 of `generateSceneForCharacter` (`scenes.ts:132-133`) with a bounded loop that runs generate → judge → `computeVerdict`. Upload and insert (`scenes.ts:146-181`) then run only for an accepted image. That keeps the current `scenes` rule: a row records a successful scene only (`supabase/migrations/20261009222656_scenes.sql:4`).

**Server-side enforcement needs new persistence.** The roadmap requires the attempt limit to be server-side (`roadmap.md:141`). The infra risk register suggests a DB attempt counter (`infrastructure.md:87`). Today there is no table, column or constant for attempts:

- `scenes` columns are listed at `20261009222656_scenes.sql:50-64`;
- `scenes-constants.ts` holds only `MAX_SCENE_PROMPT_LENGTH`;
- `astro.config.mjs` `env.schema` holds only `OPENROUTER_API_KEY` and `SPIKE_ENABLED`.

S-02 explicitly left S-03 to own the server-side budget, because S-02's only guard is a client-side button lock (`context/archive/2026-10-03-generate-scene-by-name/plan.md:32`).

**The judge is not trustworthy as is.**

- On the 20-image bake-off it agreed with the human labels in 12/20 cases: 5 false accepts and 3 false rejects. 38% of the images it accepted were human mismatches (`context/archive/2026-10-01-image-provider-spike/spike-results.md:82`).
- The spike lists concrete prompt and rule changes and a stronger-judge comparison that S-03 should do before relying on the judge (`spike-results.md:91-99`).
- The labelled regression set exists locally at `tmp/bakeoff/results.csv` (20 data rows plus a header). It is gitignored, and `scripts/bakeoff.mjs score` can re-score it.

**Product numbers are still open:** attempts per scene, the cost cap (Q-3, #10) and closed-tab behaviour (Q-2, #9). Measured inputs are available, below.

## Detailed Findings

### Current S-02 generation flow (the code S-03 changes)

`generateSceneForCharacter` (`src/lib/services/scenes.ts:96-205`) runs these steps:

1. Case-insensitive name lookup under RLS (`:105-117`).
2. Download the reference from the private bucket (`:120-130`).
3. **One `generateScene` call** (`:133`). An `AiProviderError` propagates to the route.
4. Media-type check (`:136-144`).
5. Upload to `<uid>/scenes/<sceneId>.<ext>` (`:147-154`).
6. Insert the row, removing the file if the insert fails (`:157-181`).
7. Create a signed URL, best effort (`:184-193`).

Return type: `GenerateSceneOutcome = {ok:true, scene} | {ok:false, kind, message}` (`:52-53`). The error kinds are `character_not_found | reference_missing | unsupported_image | upload_failed | db_failed` (`:49-50`).

Route `POST /api/scenes` (`src/pages/api/scenes/index.ts:57-112`):

- maps service kinds through `SERVICE_ERRORS` (`:34-44`);
- maps provider errors through `PROVIDER_ERRORS` (`:17-32`): `content_filtered`→422, `rate_limit`→429, `timeout`→504, and `auth`/`upstream`/`bad_response`→502 `generation_failed`;
- uses the error body `{error:{kind,message}}` (`:53-55`);
- returns `{scene}` with 200 on success (`:102`).

S-03 needs:

- a new service kind and route mapping for "attempts exhausted, nothing accepted";
- a decision on how a provider error *mid-loop* is treated. Should a judge `bad_response` on attempt 2 count as a used attempt, retry, or abort?

### Judge and verdict (already built)

`judgeScene` (`src/lib/services/ai/judge.ts:121-156`):

- model `anthropic/claude-haiku-4.5` (`:9`);
- strict `json_schema` keyed by feature (`:58-71`), `temperature: 0`, timeout 30 s (`:25`);
- returns `JudgeResult {checks, summary, costUsd, model, durationMs}` (`src/types.ts:30-38`).

`computeVerdict` (`judge.ts:162-177`) rejects in three cases:

- any critical mismatch (hair, face, outfit, accessories; `:22`);
- 2 or more minor mismatches (eyes, skin, proportions; `:23`);
- all critical features `not_visible`.

Otherwise it accepts. It returns `{accepted, reasons}` (`src/types.ts:41-44`).

The judge instruction (`judge.ts:38-45`) does not yet contain the spike's suggested changes:

- `accessories` is described as "signature accessories (glasses, hat, jewellery, bag, ...)" (`:34`), with no "worn, not held" wording;
- `eyes` is "eye shape and colour" (`:33`), with no expression exclusion;
- `proportions` is "body proportions" (`:35`);
- there is no colour/rendering check.

### Reference implementation: spike route

`src/pages/api/spike/generate.ts`:

- returns 404 unless `SPIKE_ENABLED` is set (`:55-57`);
- does one generate (`:89`) → `judgeScene` (`:90-94`) → `computeVerdict` (`:101`);
- reports per-step timings and costs (`:96-115`).

No app code calls it. It is driven by `scripts/spike-call.mjs`, `scripts/spike-client.mjs` and `scripts/bakeoff.mjs`. S-02 kept it deliberately so S-03 can re-score the judge (`generate-scene-by-name/plan.md:37`).

### Client (`/scenes` island)

`src/components/scenes/SceneGenerator.tsx` is the only caller of `POST /api/scenes`:

- It makes one `await fetch` with a JSON body (`:79-83`). There is no polling, streaming or `AbortController`.
- Progress is a local elapsed-seconds counter (`useElapsedSeconds`, `:49`; `src/components/hooks/useElapsedSeconds.ts`) with a "keep this tab open" hint after `SLOW_THRESHOLD_SECONDS` (30 s; `:11`, `:208`).
- On error it renders only `body.error.message` (`:95`), and never branches on `error.kind` (`:29-31`).

So for this file only: a new "attempts exhausted" error kind with a clear server message would display with no client change. Showing attempt-by-attempt progress (PRD NFR, `prd.md:111`) would require a protocol change: streaming or job polling.

### Persistence and isolation

`scenes` (`20261009222656_scenes.sql:50-64`):

- columns: `id, owner_id, character_id, prompt, image_path, model, cost_usd (nullable), created_at`;
- RLS with four per-operation policies `to authenticated` (`:73-99`);
- a composite FK to `characters (id, owner_id)` (`:62-63`).

There are no status, attempts or verdict columns.

Repo rules for any new table, such as attempt or job rows:

- it follows the F-01 template (`owner_id ... default auth.uid()`, four policies);
- it gets cross-account cases in `tests/isolation.test.ts`;
- the existing scenes block there (`:225-334`) inserts rows with `model: "test-model"` (`:228`), so new NOT NULL columns on `scenes` would need those helpers updated.

### Tests and CI surface

- `tests/ai-services.test.ts` stubs `fetch` globally (`vi.stubGlobal`, `:20-25`). It covers `computeVerdict`, `generateScene`, `judgeScene` and OpenRouter error mapping. It has no fake-provider module and no env flag.
- `tests/scenes.test.ts` (41 lines) covers only `escapeLikePattern` and `extensionForMediaType`. Nothing tests `generateSceneForCharacter` or the route yet.
- `scripts/smoke.mjs` does not call `/api/scenes`.
- CI `.env` holds only `SUPABASE_URL`/`SUPABASE_KEY` (`.github/workflows/ci.yml:46`), so no real AI calls happen in CI.

### Runtime limits relevant to a synchronous loop

Cloudflare Workers figures recorded in the foundation docs:

- memory 128 MB;
- CPU 30 s by default, and waiting on `fetch` does not count;
- wall clock has no cap while the client stays connected, and `waitUntil` gives only about 30 s after disconnect;
- the Free plan's 50-subrequest cap breaks the retry loop, so Paid is needed (`infrastructure.md:62`, `:84`).

The tech stack fixes "generate+judge loop run synchronously in-request (no background job system needed for MVP)" (`tech-stack.md:19`, `:25-26`).

Per-call timeouts: generate 120 s (`imageGenerator.ts:11`), judge 30 s (`judge.ts:25`). Worst-case wall time for N attempts is therefore N × 150 s plus cost lookups. Measured typical time is about 19 s per attempt (below).

## Measured facts (from the F-02 spike)

All figures are from `context/archive/2026-10-01-image-provider-spike/spike-results.md`. Sample: 1 reference × 10 scenes × 2 generators.

| Fact | Value | Condition | Source |
| --- | --- | --- | --- |
| Cost per attempt, gpt-image (generate + judge) | ≈ $0.0230 | `quality: medium`, 1:1, Haiku 4.5 judge | `spike-results.md:9`, `:75` |
| Worst case, 3 attempts, gpt-image | ≈ $0.069 | if budget = 3 | `spike-results.md:73-75` |
| Judge cost per call | ≈ $0.0047 (~20% of a gpt-image attempt) | Haiku 4.5 | `spike-results.md:78` |
| Generate latency, gpt-image | p50 11.6 s, max 13.9 s | bake-off, local runner | `spike-results.md:10` |
| Judge latency | 7.6 s | one production call (Gemini candidate) | `spike-results.md:24` |
| Generator match rate (human) | gpt-image 6/10 | n = 10 | `spike-results.md:8` |
| P(≥1 true match in 3 attempts) | ≈ 94% | **only with a perfect judge** | `spike-results.md:123` |
| Judge agreement with human | 12/20; 5 false accepts, 3 false rejects | both generators | `spike-results.md:82` |
| Share of judge accepts that were human mismatches | 5/13 (38%) | both generators | `spike-results.md:82` |
| Memory per attempt | ~1.8 MB base64, "well under 128 MB" | Gemini, production | `spike-results.md:32` |

gpt-image was **not** measured on the Worker in the spike (`spike-results.md:32`, `:125`). This research did not check whether S-02's deploy measured it.

## Code References

- `src/lib/services/scenes.ts:96-205`: `generateSceneForCharacter`, the S-03 insertion point (single `generateScene` at `:133`)
- `src/lib/services/scenes.ts:49-53`: service error kinds and outcome type to extend
- `src/pages/api/scenes/index.ts:17-44`: provider and service error → HTTP mappings
- `src/lib/services/ai/judge.ts:9`: `JUDGE_MODEL`
- `src/lib/services/ai/judge.ts:28-45`: feature descriptions and instruction (the spike's suggested changes go here)
- `src/lib/services/ai/judge.ts:162-177`: `computeVerdict` (the verdict rule)
- `src/lib/services/ai/imageGenerator.ts:9`, `:11`: default generator and its 120 s timeout
- `src/pages/api/spike/generate.ts:89-101`: existing single-pass generate → judge → verdict
- `src/components/scenes/SceneGenerator.tsx:79-98`, `:200-214`: request, error display, elapsed-time progress
- `src/types.ts:21-44`, `:71-79`: judge types and `GeneratedSceneResult`
- `supabase/migrations/20261009222656_scenes.sql:50-64`: `scenes` table (no attempt or status columns)
- `tests/ai-services.test.ts:20-25`: fetch-stub pattern, reusable for reject, reject, accept sequences
- `tests/isolation.test.ts:225-334`: scenes isolation cases
- `scripts/bakeoff.mjs:5-9`, `:20-21`: bake-off runner and `score` mode; output in `tmp/bakeoff/results.csv`

## Architecture Insights

- **Verdict is computed by the server, not taken from the model.** The model returns a per-feature checklist. `computeVerdict` decides (`judge.ts:1-2`). This keeps the threshold a code-level, unit-testable rule.
- **Different vendor for generator and judge** (OpenAI generator, Anthropic judge) to avoid self-preference bias (`image-provider-spike/plan-brief.md:25`).
- **The scenes service is free of `astro:env`, and the key is passed in.** So vitest can import it (`scenes.ts:3`). A retry loop placed there stays testable with the fetch-stub pattern.
- **RLS everywhere, never `service_role`** (CLAUDE.md). A server-side attempt counter written with the user's session is subject to that user's own RLS. Whether that counter can be bypassed is a design question for the plan: a user owns their rows and could update or delete them through PostgREST with their session.

## Historical Context (from prior changes)

- `context/archive/2026-10-01-image-provider-spike/spike-results.md:12` says to keep Haiku 4.5, but that it is "not good enough as is". **Supported:** the judge code is unchanged since the spike (`judge.ts:33-35`).
- `spike-results.md:91-99` lists suggested judge and rule changes, with the target of 0 false accepts on the 20-image set. **Not yet applied** in `judge.ts`.
- `spike-results.md:13` says "S-02 should switch the default" generator. **Done:** `imageGenerator.ts:9` defaults to gpt-image.
- `spike-results.md:94` asks for prop-free references in S-01. This research did not check whether S-01's upload UI recommends them. It is out of S-03 scope unless the plan pulls it in.
- `context/archive/2026-10-03-generate-scene-by-name/plan.md:31-38`: S-02 explicitly left to S-03 the judge, verdict, retries, server-side attempt budget and rate limit. It also left job/pending rows, closed-tab recovery and streamed progress undone and unassigned.
- Spike impl-review F1 proposed recording a lesson that every money-spending route needs a per-user cap. Its decision was left PENDING, and `context/foundation/lessons.md` does not exist (per worker report; this research did not re-read the review file).

## Related Research

- `context/archive/2026-10-01-image-provider-spike/research.md`: provider and judge options, judge cost estimates
- `context/archive/2026-10-01-image-provider-spike/spike-results.md`: measured results and S-03 recommendations

## Open Questions

Owner for all: user/product. They must be resolved in `/10x-plan` before approval.

1. **Attempts per scene.** "3" appears in the spike's worst-case table as "S-03 retry budget" (`spike-results.md:73`), but the roadmap (`roadmap.md:140`) and issue #6 still list it as an unknown.
2. **Cost cap per scene (Q-3, #10).** Open, with no comments on the issue. Input: ≈ $0.023 per gpt-image attempt with Haiku, and more with a stronger judge.
3. **What the budget counts.** Per scene request only, or also per user per time window? A per-request cap alone does not stop a script or several tabs from starting many requests. S-02 flagged exactly that risk (`generate-scene-by-name/plan.md:32`).
4. **How to make the counter tamper-proof under RLS.** A user can write their own rows, so counting attempts in user-writable rows needs a design that the user's session cannot reset. Options include insert-only policies or a check enforced in the DB.
5. **Closed tab mid-loop (Q-2, #9).** In a synchronous loop the cost of in-flight calls is incurred anyway. Is that accepted as in S-02, or does S-03 add persisted job state (`infrastructure.md:85`)? Background jobs are parked (`tech-stack.md`; `roadmap.md:194`).
6. **Progress during retries (PRD NFR, `prd.md:111`).** Keep the client elapsed-time counter, or add server-sent per-attempt progress (stream or polling)? The current 30 s "keep tab open" hint would show on every retried scene, since one attempt takes about 19 s.
7. **Judge quality before ship.** Apply the spike's checklist changes and compare `claude-sonnet-5.5` against Haiku 4.5 on `tmp/bakeoff/results.csv`? This costs real API money and needs `SPIKE_ENABLED` locally. The PRD promise (`prd.md:52`, `:121`) does not hold at a 38% false-accept share.
8. **Mid-loop provider errors.** Does a `timeout`/`bad_response` from the generator or judge consume an attempt, retry, or abort the whole request?
9. **Should rejected attempts be persisted** (cost, verdict reasons) for cost tracking and judge tuning, or only logged via `console.error` / Workers observability as in S-02?
