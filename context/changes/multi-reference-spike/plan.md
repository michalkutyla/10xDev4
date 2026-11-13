# Multi-reference Spike (F-03) Implementation Plan

## Overview

M-2's main goal (S-06) is a scene with 1–5 characters that is accepted only when **every** character passes the appearance judge. That rests on two unverified external facts: whether the image generator can keep 2–5 reference characters consistent in one attempt, and whether a judge can check each character separately in a crowded image. This spike answers both before S-06 changes the scene data model and the retry loop. It generalizes the real AI services to take a list of named references, bakes off two generators and four judge configurations against human labels, proves the 5-character path on the production Worker, and records the character limit, generator, judge design and judge model for S-06. The decisions come from a rule agreed in advance.

## Current State Analysis

- **Generator takes one reference.** `generateScene` sends a one-element `input_references` array with a single-character prompt (`src/lib/services/ai/imageGenerator.ts:14-19`, `:47`). The default is `openai/gpt-image-2.5-flare` (`:9`), and `google/gemini-3.1-flash-image` is the other allowed model (`:6`).
- **Judge compares one reference with one candidate.** `judgeScene` sends `[reference, candidate, instruction]` with a strict per-feature JSON schema (`src/lib/services/ai/judge.ts:131-163`). `computeVerdict` is the server-side rule for one checklist (`:174-183`). The judge model `anthropic/claude-haiku-4.5` is a constant (`:9`).
- **The live loop calls both functions with one reference.** `runVerifiedGeneration` injects `generate(reference, prompt)` and `judge(reference, candidate)` (`src/lib/services/sceneAttempts.ts:47-52`), wired up in `src/lib/services/scenes.ts:197-199`.
- **The E2E mock depends on the judge request's shape.** It reads the candidate as the *second* `image_url` of the first message (`tests/e2e/mocks/openrouter-mock.mjs:47-51`).
- **F-02 tooling is reusable.** The spike route (`src/pages/api/spike/generate.ts`) is flag-gated by `SPIKE_ENABLED` (default false, `astro.config.mjs:24`), auth-protected and multipart with one `reference`. `scripts/spike-client.mjs` handles sign-in, the cookie jar and `Origin`. `scripts/bakeoff.mjs` has run and score modes, a CSV and a budget cap. The scripts are `.mjs` and cannot import TS, so they talk to the app over HTTP.
- **F-02 baseline (one character):** gpt-image ≈ $0.023 per attempt and Gemini ≈ $0.0725; generation p50 ≈ 11 s. The Haiku judge agreed with human labels 12/20 times, and 38% of its accepts were human mismatches (`context/archive/2026-10-01-image-provider-spike/spike-results.md`). S-03 already redefined `accessories` to ignore held props (`judge.ts:33-36`).
- **OpenRouter's reference limit varies by model.** `GET /api/v1/images/models` reports each endpoint's `input_references` range and `supported_parameters`. The docs give no cap for gpt-image or Gemini, so it must be checked.

## Desired End State

- `generateScene` and `judgeScene` accept 1–5 named references. With one reference, the requests are byte-identical to today's, so the live single-character flow, its unit tests and the E2E suite are unchanged.
- A second judge design (`judgeSceneCombined`: one call returns a checklist per character) and a scene-level verdict (`computeSceneVerdict`: accepted only if every character is accepted, plus the list of failed characters) exist with unit tests, ready for S-06/S-08.
- Flag-gated spike endpoints can generate with 1–5 references and re-judge a saved image with any design × model.
- One 5-character generate + judge call has succeeded from the deployed Worker, with time, cost and absence of limit errors recorded, and the flag is off again.
- `context/changes/multi-reference-spike/spike-results.md` records the provider reference limits, the bake-off scores and the decisions for S-06: max characters, generator, judge design, judge model and cost per attempt at N characters. It also answers roadmap Open Questions 1–2.

### Key Discoveries:

- `input_references` items must be `{ type: "image_url", image_url: { url } }` objects; bare data-URL strings get HTTP 400 (F-02 results, "Prompt changes").
- Astro's `checkOrigin` rejects multipart POSTs without a matching `Origin`; `spike-client.mjs` already sets it.
- `scripts/bakeoff.mjs` duplicates `GENERATOR_MODELS` (`:17-18`) and must stay in sync with `imageGenerator.ts`.
- The Workers Paid plan is already required (S-03). One 5-character attempt makes ≤ 1 generate + 5 judge calls + cost lookups, ≈ 12 subrequests, far below the limit.

## What We're NOT Doing

- No change to the scene data model, the `/api/scenes` route, the generator UI, the gallery or the "failed characters" message. Those belong to S-06/S-07/S-08.
- No switch of the live loop's judge model or design. The spike *recommends*; S-06 adopts.
- No catalogue scan beyond the two F-02 generators, and no direct (non-OpenRouter) Gemini adapter.
- No 4-character test row. If 5 fails and 3 passes, the limit is 3 (the largest tested count that passes).
- No judge checklist tuning beyond what per-character targeting needs (the features and `computeVerdict` rules stay the same).
- No style or humour judging, and no multiple references per character (PRD v2 Non-Goals).
- No agent-run production changes: `wrangler secret put` and `deploy` are done by a human (CLAUDE.md production-access boundary).

## Implementation Approach

Follow the F-02 shape that worked: services first with mocked-fetch tests, then thin flag-gated endpoints, then a production proof, then the bake-off. Generalize the real services instead of writing spike copies, so S-06 starts from proven code. Protect today's flow with one invariant: **one reference ⇒ the same request body as before**. Separate generation from judging. Generate the 30 images once and save them, then re-judge them offline through a judge endpoint with each of the 4 configurations (per-character vs combined × Haiku 4.5 vs Sonnet 5.5). Labelling is done once and shared by all configurations, so the judge comparison costs only judge calls.

**Decision rule (agreed before the data):** the max characters for S-06 is the largest N ∈ {2, 3, 5} where the best generator gets every character right (all human labels `match`) in ≥ 2 of 5 scenes, **and** the chosen judge configuration accepts at most 1 scene that the human labels a mismatch. The chosen judge configuration is the one with the fewest scene-level false accepts at that N, with ties broken by fewer false rejects and then lower cost. If N = 2 already fails, the results say so and escalate to the user: change provider or narrow the scope. Gemini is chosen over gpt-image only if it passes at a higher N, or passes at the same N with ≥ 2 more all-match scenes in total.

## Critical Implementation Details

- **Byte-identical single-reference requests.** For one reference, `generateScene` must keep today's `PROMPT_PREFIX` and the one-item `input_references`, and `judgeScene` must keep the order `[reference, candidate, instruction]` with today's instruction text. Add a unit test that asserts this. The E2E mock and the live judge behaviour depend on it.
- **Image numbering in prompts.** For N > 1, the prompts name images by position ("Image 1 is Leon, Image 2 is Mia, …"). For the judge, the candidate is always the **last** image, and the instruction says so explicitly.
- **Combined-judge schema keys.** Key the per-character checklists by position (`character_1` … `character_N`), not by name. Names are user text and can contain characters a JSON-schema property name shouldn't carry, and they can collide. Map the keys back to names after parsing.

## Phase 1: Capability check + multi-reference services

### Overview

First confirm for free that the providers can take 5 references, then generalize the services and add the combined judge and the scene verdict, all with mocked-fetch unit tests.

### Changes Required:

#### 1. Capability check script

**File**: `scripts/spike-models.mjs` (new)

**Intent**: Query OpenRouter's image-model and model listings and print, for each candidate generator, the `input_references` min/max and whether `input_references` is in `supported_parameters`. For each judge model, print whether image input and structured outputs are supported. This settles "does the provider take 5?" before any paid call.

**Contract**: `OPENROUTER_API_KEY=… node scripts/spike-models.mjs` → prints a table for `openai/gpt-image-2.5-flare`, `google/gemini-3.1-flash-image`, `anthropic/claude-haiku-4.5`, `anthropic/claude-sonnet-5.5`. Exits non-zero if a model is missing. Zero dependencies, like the other scripts.

#### 2. Shared types

**File**: `src/types.ts`

**Intent**: Add the multi-character shapes that the services and S-06 will share.

**Contract**: `NamedReference { name: string; image: ImageInput }` (`ImageInput` stays in `openrouter.ts`; import its type). `CharacterJudgement { name: string; checks: FeatureCheck[]; verdict: Verdict }`. `SceneJudgeResult { characters: CharacterJudgement[]; summary: string; costUsd: number | null; model: string; design: "per_character" | "combined"; durationMs: number }`. `SceneVerdict { accepted: boolean; failedCharacters: string[] }`.

#### 3. Generator with 1–5 references

**File**: `src/lib/services/ai/imageGenerator.ts`

**Intent**: `generateScene` takes `references: NamedReference[]` (1–5) instead of `reference`. For N > 1 it uses a multi-character prompt that names every image by position and asks for every character with an identical appearance. For N = 1 it sends exactly today's body.

**Contract**: `GenerateSceneInput.references: NamedReference[]`. It throws a plain `RangeError` for 0 or > 5 references (a caller bug, not a provider error; `MAX_SCENE_CHARACTERS = 5` exported). `input_references` holds one item per reference, in order. The single-reference prompt and body are unchanged.

#### 4. Per-character judge + combined judge + verdicts

**File**: `src/lib/services/ai/judge.ts`

**Intent**:
- `judgeScene` gains optional targeting for scenes with several characters: the character's name and the total count. It tells the judge the candidate may show several characters and to check only the one that should look like the reference.
- Add an optional `model` (default `JUDGE_MODEL`) so the spike can compare Sonnet 5.5.
- Add `judgeSceneCombined` (all references + candidate last → one checklist per character).
- Add `computeSceneVerdict` over per-character verdicts.

**Contract**:
- `judgeScene({ reference, candidate, apiKey, baseUrl?, model?, target?: { name: string; characterCount: number } })`. Without `target`, or with `characterCount === 1`, the body is byte-identical to today's.
- `JUDGE_MODELS = ["anthropic/claude-haiku-4.5", "anthropic/claude-sonnet-5.5"] as const`.
- `judgeSceneCombined({ references: NamedReference[], candidate, apiKey, baseUrl?, model? }): Promise<SceneJudgeResult>`. It uses a schema built per request: `characters.character_1..N`, each with the existing 7-feature checklist, plus `summary`. Validation is with zod, and the keys are mapped back to names.
- `judgeScenePerCharacter({ references, candidate, apiKey, baseUrl?, model? }): Promise<SceneJudgeResult>` runs N `judgeScene` calls **in parallel** and sums the costs (null if any is null, like the spike route's `sumCosts`).
- `computeSceneVerdict(characters: CharacterJudgement[]): SceneVerdict`: accepted iff every character's `computeVerdict` is accepted; `failedCharacters` lists the names in input order.
- `computeVerdict` is unchanged.

#### 5. Callers

**Files**: `src/lib/services/scenes.ts`, `src/pages/api/spike/generate.ts`

**Intent**: Pass `references: [{ name, image }]` where one reference is passed today. Behaviour is unchanged. `sceneAttempts.ts` keeps its single-reference `deps` signature; S-06 will widen it.

**Contract**: The `scenes.ts:197-199` wiring wraps the one reference into a one-item list. No change to `VerifiedGenerationDeps`.

#### 6. Unit tests

**File**: `tests/ai-services.test.ts`

**Intent**: Cover the new contracts with the existing mocked-fetch pattern.

**Contract**:
- (a) Single-reference generate and judge bodies are identical to snapshots of today's bodies.
- (b) The multi-reference generate body has N `input_references` in order, and the prompt names every image.
- (c) 0 or 6 references → `RangeError`.
- (d) A targeted judge prompt contains the name and count; the candidate is the last image.
- (e) The combined judge maps `character_k` → name and rejects a response with a missing character key (`bad_response`).
- (f) Per-character judging runs N calls and sums costs; a null cost → null total.
- (g) `computeSceneVerdict`: all accepted → accepted; one failing → rejected with only that name in `failedCharacters`.
- (h) An explicit `model` reaches the request body.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Existing E2E suite still passes against the OpenRouter mock: `npx playwright test`

#### Manual Verification:

- `node scripts/spike-models.mjs` output shows the `input_references` max for both generators and image + structured-output support for both judges; results noted for `spike-results.md`. If gpt-image's max is < 5, the user decides before Phase 2 whether the bake-off caps that generator lower.

**Implementation Note**: After automated verification passes, pause for the human to confirm the capability check result before Phase 2.

---

## Phase 2: Spike endpoints (local)

### Overview

Expose generation with 1–5 references and judging on a saved image through flag-gated, auth-protected JSON endpoints, and update the client. Verify both locally with a real key at 2 characters.

### Changes Required:

#### 1. Generate endpoint with 1–5 references

**File**: `src/pages/api/spike/generate.ts`

**Intent**: Accept 1–5 `reference` files with a matching `name` field each. Generate once, and by default judge with the configuration closest to production (per-character, Haiku) so the production proof measures a full attempt. A `skipJudge` field returns only the image, for the bake-off.

**Contract**: multipart `reference` (repeated, 1–5, same type and size rules as today), `name` (repeated, same count, trimmed, 1..`MAX_NAME_LENGTH`, unique case-insensitively), `scenePrompt`, `generatorModel?`, `skipJudge?` (`"true"`). Response: today's fields, plus `characterCount`, plus a `judge` block (`SceneJudgeResult` and `sceneVerdict`) unless skipped. `sizes.referenceBytes` becomes the sum. 400 on a count mismatch or duplicate names. The flag, auth and `OPENROUTER_API_KEY` checks are unchanged.

#### 2. Judge-only endpoint

**File**: `src/pages/api/spike/judge.ts` (new)

**Intent**: Re-judge a saved candidate image against its references with a chosen design and model, so the bake-off compares 4 judge configurations without generating again.

**Contract**: `POST`, `prerender = false`, the same flag/auth/key gate as generate. Multipart `reference` + `name` (repeated, 1–5), `candidate` (file), `design` (`per_character` | `combined`), `judgeModel` (enum `JUDGE_MODELS`). Response: `{ judge: SceneJudgeResult, sceneVerdict, timings, cost }`. Share the validation helpers with generate by moving them to `src/lib/spike-form.ts`, not by copying.

#### 3. Client

**File**: `scripts/spike-client.mjs`, `scripts/spike-call.mjs`

**Intent**: `callSpike` takes `references: { path, name }[]` and `skipJudge`. Add `callSpikeJudge(session, { references, candidatePath, design, judgeModel })`. `spike-call.mjs` accepts several references via `SPIKE_REFS=path:Name,path:Name` and still accepts `SPIKE_REF` for a single reference.

**Contract**: Same zero-dependency, cookie-jar and `Origin` handling as today.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Build passes: `npm run build`
- With `SPIKE_ENABLED=false`, both spike endpoints return 404 (route-harness test in `tests/`)

#### Manual Verification:

- Local dev with a real key and 2 references: `npm run spike` returns 200 with an image showing both characters, a per-character judge block and a total cost.
- Local `callSpikeJudge` on that saved image returns 200 for `combined` × Sonnet 5.5.

**Implementation Note**: Pause for the human to confirm both local calls before the production proof.

---

## Phase 3: Production proof

### Overview

Run one 5-character generate + per-character judge call from the deployed Worker to prove time, memory and subrequests hold at the worst case, then switch the flag off.

### Changes Required:

#### 1. Human-run deploy steps (no code)

**Intent**: The human sets `SPIKE_ENABLED=true` on the Worker, deploys, runs the call, sets the flag back to `false` and redeploys. The agent supplies the exact commands but does not run them.

**Contract**: `npx wrangler secret put SPIKE_ENABLED` (true) → `npx wrangler deploy` → `BASE_URL=<prod> SPIKE_EMAIL=… SPIKE_PASSWORD=… SPIKE_REFS=… npm run spike` with 5 references and gpt-image → `wrangler tail` running during the call → flag back to `false` → deploy → check that the endpoint returns 404.

#### 2. Results draft

**File**: `context/changes/multi-reference-spike/spike-results.md` (new)

**Intent**: Record the capability check (Phase 1) and the production numbers: client wall time, server generate/judge/total, cost per part, sizes, `wrangler tail` findings and confirmation that the flag is off.

**Contract**: Same section style as the F-02 results file. Status `draft` until Phase 4.

### Success Criteria:

#### Automated Verification:

- `spike-results.md` exists with a "Production proof" table filled in (file check)

#### Manual Verification:

- The 5-character call from the deployed Worker returns 200 with a per-character judge block and a non-null total cost.
- `wrangler tail` shows no memory, CPU or subrequest-limit errors during the call.
- After the flag is switched off and the Worker redeployed, the production spike endpoint returns 404.

**Implementation Note**: Pause for the human to confirm that the flag is off in production before Phase 4.

---

## Phase 4: Bake-off + results

### Overview

Generate 30 images (2 generators × N ∈ {2, 3, 5} × 5 scenes) locally, re-judge each with the 4 judge configurations, collect one human label per character per image, score, apply the decision rule, and finalize `spike-results.md`.

### Changes Required:

#### 1. Bake-off prompts

**File**: `scripts/multiref-prompts.json` (new)

**Intent**: 5 scene prompts per N, each naming all N characters, covering full body, interaction, overlap/occlusion, from behind and side by side. The characters are the first N of the 5 references, in a fixed order.

**Contract**: `[{ id, characterCount, prompt }]`, 15 entries. Reference paths and names come from env (`MULTIREF_REFS=path:Name,…`, exactly 5).

#### 2. Multi-reference bake-off script

**File**: `scripts/multiref-bakeoff.mjs` (new; reuses CSV helpers by extracting them from `bakeoff.mjs` into `scripts/csv.mjs`)

**Intent**: Three modes.
- `generate`: for each generator × prompt, calls generate with `skipJudge`, saves the image and appends one CSV row per character with an empty `human_label`.
- `judge`: for each saved image × 4 configurations, calls the judge endpoint and fills the per-character verdict columns.
- `score`: prints the tables the decision rule needs and applies the rule.

Every paid call checks a running budget.

**Contract**:
- Images go to `tmp/multiref/<model-slug>/<prompt-id>.<ext>`. The CSV goes to `tmp/multiref/results.csv` with columns `model, prompt_id, character_count, character, gen_cost_usd, generate_ms, <config>_accepted, <config>_reasons, <config>_cost_usd` (for each of `per_character_haiku`, `per_character_sonnet`, `combined_haiku`, `combined_sonnet`), plus `human_label`.
- `MULTIREF_BUDGET_USD` defaults to 7 and covers generate + judge spend together. The script stops before a call that would exceed it.
- `score` prints, per generator × N: the human all-match scenes (k/5) and cost per attempt (generate + each judge configuration). Per judge configuration × N: the scene-level false accepts and false rejects, and character-level agreement. Then it prints the max N, the generator and the judge configuration the rule chooses.
- `GENERATOR_MODELS` and `JUDGE_MODELS` are duplicated with a pointer comment to the TS source, as in `bakeoff.mjs`.

#### 3. Final results

**File**: `context/changes/multi-reference-spike/spike-results.md`

**Intent**: Finalize with the score tables, per-scene labels, observed failure patterns (wrong figure checked, merged characters, a character missing) and the decisions for S-06: max characters, generator, judge design and model, cost per attempt and worst case (3 attempts) at each N, and answers to roadmap Open Questions 1–2. Status `final`.

**Contract**: The decision section states the rule outcome as computed by `score`, with no override. Any disagreement is recorded as a risk for S-06, not as a different decision.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- `node scripts/multiref-bakeoff.mjs score` runs without errors on the labelled CSV and prints a rule outcome
- Unit tests still pass: `npm test`

#### Manual Verification:

- 30 images generated with 0 unhandled errors, and total spend ≤ $7 as reported by the script.
- Every character row in the CSV has a human label (`match` / `mismatch`).
- `spike-results.md` is `final` and names the max characters, generator, judge design and judge model for S-06, plus cost per attempt at each N.

**Implementation Note**: After `spike-results.md` is final, the roadmap's Open Questions 1–2 can be answered and S-06 planned.

---

## Testing Strategy

### Unit Tests:

- Single-reference request bodies stay byte-identical (generate + judge). This protects the live flow and the E2E mock.
- Multi-reference body ordering and the image naming in prompts; reference count bounds.
- Combined judge: key mapping, missing or extra character keys, schema built per request.
- Per-character judge fan-out and cost summing; `computeSceneVerdict` all/one-failing cases.
- Spike endpoints: flag off → 404 (route harness).

### Integration Tests:

- The existing E2E suite (`npx playwright test`) against the OpenRouter mock must pass unchanged after Phase 1.

### Manual Testing Steps:

1. Run `node scripts/spike-models.mjs`. Both generators show an `input_references` max; both judges support images and structured outputs.
2. Make a local 2-character `npm run spike` call. Check the image and the per-character judge block.
3. Make the production 5-character call with `wrangler tail` running. Check for 200, no limit errors, and 404 after the flag is off.
4. Run the bake-off `generate` → `judge` → label → `score`, and confirm the spend reported is ≤ $7.

## Performance Considerations

- Per-character judging runs in parallel, so judge wall time is about one call, not N. The production proof records the real 5-character total. S-06 needs it for the progress copy (the NFR on a visible progress signal).
- At 5 references, request bodies carry 5 base64 references (typically ≈ 60 KB each, at most 4 MB each) plus a ~1.4 MB image, i.e. ≤ ~30 MB in the worst case. This is well under the 128 MB Worker memory limit.

## Migration Notes

None. No schema or data changes. The live single-character flow is protected by the byte-identical-request invariant and its tests.

## References

- Roadmap item: `context/foundation/roadmap.md` (F-03, Open Questions 1–2)
- PRD: `context/foundation/prd-v2.md` (FR-001, FR-002, Open Questions 1–2)
- Prior spike: `context/archive/2026-10-01-image-provider-spike/spike-results.md`, `plan.md`
- Loop: `src/lib/services/sceneAttempts.ts:47-52`, `src/lib/services/scenes.ts:197-199`
- E2E mock constraint: `tests/e2e/mocks/openrouter-mock.mjs:47-51`
- OpenRouter reference-limit discovery: https://openrouter.ai/blog/announcements/image-api/, https://openrouter.ai/blog/tutorials/image-generation/

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Capability check + multi-reference services

#### Automated

- [x] 1.1 Unit tests pass: `npm test`
- [x] 1.2 Lint passes: `npm run lint`
- [x] 1.3 Type check passes: `npx astro sync && npx astro check`
- [x] 1.4 Existing E2E suite still passes against the OpenRouter mock: `npx playwright test`

#### Manual

- [x] 1.5 Capability check shows reference limits for both generators and image + structured-output support for both judges

### Phase 2: Spike endpoints (local)

#### Automated

- [ ] 2.1 Unit tests pass: `npm test`
- [ ] 2.2 Lint passes: `npm run lint`
- [ ] 2.3 Type check passes: `npx astro sync && npx astro check`
- [ ] 2.4 Build passes: `npm run build`
- [ ] 2.5 With `SPIKE_ENABLED=false`, both spike endpoints return 404

#### Manual

- [ ] 2.6 Local 2-character generate call returns an image with both characters, a per-character judge block and a total cost
- [ ] 2.7 Local judge-only call returns 200 for combined × Sonnet 5.5

### Phase 3: Production proof

#### Automated

- [ ] 3.1 `spike-results.md` exists with a "Production proof" table filled in

#### Manual

- [ ] 3.2 5-character call from the deployed Worker returns 200 with a per-character judge block and a non-null total cost
- [ ] 3.3 `wrangler tail` shows no memory, CPU or subrequest-limit errors during the call
- [ ] 3.4 After switching the flag off and redeploying, the production spike endpoint returns 404

### Phase 4: Bake-off + results

#### Automated

- [ ] 4.1 Lint passes: `npm run lint`
- [ ] 4.2 `node scripts/multiref-bakeoff.mjs score` runs on the labelled CSV and prints a rule outcome
- [ ] 4.3 Unit tests still pass: `npm test`

#### Manual

- [ ] 4.4 30 images generated with 0 unhandled errors and total spend ≤ $7
- [ ] 4.5 Every character row in the CSV has a human label
- [ ] 4.6 `spike-results.md` is final and names max characters, generator, judge design and judge model for S-06, plus cost per attempt at each N
