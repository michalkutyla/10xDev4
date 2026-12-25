# Multi-reference Spike (F-03) Implementation Plan

## Overview

This is roadmap foundation F-03 for milestone M-2 ("Sceny z wieloma postaciami", source `context/foundation/prd-v2.md`). Before S-06 changes the scene data model and the verified-generation loop, it proves three things:

- the current generator keeps the appearance of 2–5 characters consistent in one attempt;
- the judge can verify each character separately;
- we know what an attempt costs and how long it takes as the number of characters N grows.

The spike generalises the two AI services to 1–5 named references. The single-character path stays byte-for-byte the same. It runs a 2/3/5 characters × 5 scenes matrix with per-character human labels, and makes one 5-character call from production. It records a limit decision in `spike-results.md`. Together that answers Open Roadmap Questions 1 and 2.

## Current State Analysis

- **Generator.** `generateScene` (`src/lib/services/ai/imageGenerator.ts:35`) takes one `reference` and sends `input_references` as a one-element list (`:48`). Its prompt is singular: "the exact character shown in the reference image" (`:15`). The default model is `openai/gpt-image-2.5-flare` (`:9`).
- **Judge.**
  - `judgeScene` (`src/lib/services/ai/judge.ts:127`) compares exactly one reference with one candidate, using a 7-feature strict-JSON checklist.
  - The `INSTRUCTION` text (`:41`) assumes a single character in the candidate.
  - `computeVerdict` (`:168`) is the server-side accept rule.
- **Production loop.** `src/lib/services/scenes.ts:197-199` wires `generate(ref, prompt)` and `judge(ref, candidate)` into `runVerifiedGeneration` with one reference. This change must not alter that behaviour.
- **Tests.** `tests/ai-services.test.ts` asserts the exact request bodies: `input_references` shape (`:119`, `:140`) and the instruction text (`:221-225`). These assertions protect the single-character path.
- **F-02 spike pattern** (`context/archive/2026-10-01-image-provider-spike/`):
  - `POST /api/spike/generate` is gated by `SPIKE_ENABLED` (default `false`, `astro.config.mjs:24`), returns JSON, takes one multipart `reference`, and requires sign-in.
  - `scripts/spike-client.mjs` handles sign-in and calls the endpoint.
  - `scripts/spike-call.mjs` (`npm run spike`) makes one call.
  - `scripts/bakeoff.mjs` has `run` (images + CSV with an empty `human_label`) and `score`.
- **F-02 baselines** (`spike-results.md`), for one character:
  - attempt cost ≈ $0.023 (generate) + $0.0047 (judge);
  - generate p50 11.6 s;
  - human match rate 60% (6/10) for gpt-image;
  - judge agreement with the human 60%.

## Desired End State

- **Generator.** `generateScene` accepts 1–5 references, each with a character name. With one reference it sends exactly today's request.
- **Judge.** `judgeScene` has a "find this character among several" variant. Without it, it sends exactly today's request.
- **Endpoint.** `POST /api/spike/generate` accepts 1–5 references with names. It runs one generate and N judges in parallel. It returns:
  - a verdict per character, plus a scene verdict that is accepted only if every character is accepted;
  - per-step timings;
  - the summed cost.
- **Experiment.** 5 generated, prop-free character references and 15 matrix images (2, 3 and 5 characters × 5 scenes) are labelled per character by the human, and scored.
- **Production proof.** One 5-character call has succeeded from the deployed Worker, and the flag is off again.
- **Results file.** `context/changes/multi-reference-spike/spike-results.md` records:
  - the per-N numbers;
  - the **limit decision**: the largest N whose per-character human match rate is **≥ 60%** (the F-02 single-character baseline);
  - answers to Open Roadmap Questions 1 and 2;
  - a recommendation for S-06 (judge strategy, cost per scene at N, worst case over the unchanged attempt limit).

### Key Discoveries:

- The request already uses a list (`input_references`). Whether the provider honours up to 5 entries, and how faithfully, is exactly what the spike measures (`imageGenerator.ts:48`).
- The judge's main F-02 failure modes were held props read as accessories, false accepts and proportions drift. The current `accessories` wording already addresses props (`judge.ts:34-36`). With several characters, a new failure mode appears: judging the wrong figure.
- The attempt-limit and isolation guardrails live in the production loop (`sceneAttempts.ts`, `scenes.ts`). The spike endpoint bypasses them by design, which is why it stays behind `SPIKE_ENABLED`.

## What We're NOT Doing

- **No change to the production scene flow.** No data model change, no generator UI, no gallery and no failure message. Those are S-06 to S-08.
- **No one-call-for-all-characters judge.** The chosen strategy is a separate judge call per character, and the alternative is not built or compared.
- **No second generator in the matrix.** Only the current default `openai/gpt-image-2.5-flare` runs.
- **No user-supplied or production references.** References are generated by a local script from text descriptions. The accepted risk is an optimistic result.
- **No retry loop and no attempt counting in the spike.** One attempt per matrix cell.
- **No tuning of the judge checklist or `computeVerdict`** beyond the multi-character instruction variant.
- **No agent-run production changes.** `wrangler secret put` and `wrangler deploy` are run by the human (production-access boundary in `CLAUDE.md`).

## Implementation Approach

Follow the F-02 shape: reusable services first (tested with mocked `fetch`), then the flag-gated endpoint, then local scripts that spend real money under a budget cap, then one production call and a results document. Single-character requests stay identical, so the production loop and its tests are untouched in behaviour.

## Critical Implementation Details

- **Single-reference requests must not change.** The single-reference request body is pinned by `tests/ai-services.test.ts:119,140,221-225`. The new multi-reference prompt and the judge's multi-character instruction apply **only** when there is more than one reference, or when the multi-character variant is requested. Those existing assertions must pass unmodified.
- **Telling the generator which reference is which.** The prompt names each reference in order ("Image 1 is <name>, Image 2 is <name>, …") and keeps the "identical appearance" and doodle-style constraints for every character. The order of `input_references` must match the order of the names.
- **One judge call per character, run in parallel.** Each call sends `(that character's reference, candidate)` with an instruction to locate the figure matching Image 1 among several. If no figure matches, its critical features must not come back as `match`. The scene is accepted only if `computeVerdict` accepts every character. Wall time is roughly generate plus the slowest judge.
- **Budget.** Matrix runs refuse to start when the projected spend exceeds `MULTIREF_BUDGET_USD` (default 3), and stop when the actual spend passes it. This mirrors `BAKEOFF_BUDGET_USD`.

## Phase 1: Multi-reference services

### Overview

Generalise the generator and judge to several characters without changing any single-character request.

### Changes Required:

#### 1. Generator

**File**: `src/lib/services/ai/imageGenerator.ts`

**Intent**: Accept 1–5 named references and build a multi-character prompt when there is more than one. With exactly one reference, keep today's prompt and request body.

**Contract**: `GenerateSceneInput` takes `references: CharacterReference[]` (length 1–5), where `CharacterReference = { name: string; image: ImageInput }`. Fewer than 1 or more than 5 references throws `AiProviderError("invalid_request", …)`. `input_references` follows the order of `references`. Export `MAX_SCENE_CHARACTERS = 5`.

#### 2. Judge

**File**: `src/lib/services/ai/judge.ts`

**Intent**: Add a multi-character variant whose instruction tells the judge the candidate may show several characters. It must evaluate only the figure matching Image 1, and if none matches, it must not report critical features as `match`. The checklist, schema and `computeVerdict` stay as they are.

**Contract**: `JudgeSceneInput` gains optional `multiCharacter?: { characterName: string; otherCharacterCount: number }`. When it is absent, the request body is identical to today's.

#### 3. Production callers

**File**: `src/lib/services/scenes.ts`

**Intent**: Adapt the call sites to the new signatures with no change in behaviour: one reference with the character's name, and no multi-character judge variant.

**Contract**: `generate: (ref, prompt) => generateScene({ references: [{ name: character.name, image: ref }], … })`. The `judge` call is unchanged apart from its argument shape.

#### 4. Tests

**File**: `tests/ai-services.test.ts`

**Intent**: Keep every existing single-reference assertion unmodified, and add cases for the multi-reference generator and the multi-character judge.

**Contract**: The new cases are:
- 3 references → `input_references` has 3 entries in order, and the prompt names "Image 1 is A", "Image 2 is B", "Image 3 is C";
- 0 and 6 references throw `invalid_request`;
- the multi-character judge instruction mentions the character name and that several characters may be present, and keeps reference-then-candidate image order;
- without `multiCharacter`, the judge request equals today's.

### Success Criteria:

#### Automated Verification:

- AI service tests pass, with the existing assertions unmodified: `npx vitest run tests/ai-services.test.ts`
- Full test suite passes, including the scene route and attempt tests: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`

**Implementation Note**: Phase 1 has no manual step. Go on to Phase 2 once the automated checks are green.

---

## Phase 2: Spike endpoint for 1–5 characters

### Overview

Extend the flag-gated spike endpoint and its clients to several named references, and prove it with one real local call.

### Changes Required:

#### 1. Endpoint

**File**: `src/pages/api/spike/generate.ts`

**Intent**: Accept 1–5 multipart `reference` files with matching `name` fields. Run one generate, then judge each character in parallel (the multi-character variant when N > 1). Return per-character and scene results. The gate order stays the same: flag → auth → key → validation.

**Contract**:
- Request fields: `reference` (repeated, 1–5, png/jpeg/webp, ≤ 4 MB each), `name` (repeated, same count, 1–50 characters), `scenePrompt` (1–1000), optional `generatorModel`.
- Response: `{ models, image, characters: [{ name, verdict, checks, judgeMs, judgeUsd }], scene: { accepted }, timings: { generateMs, judgesWallMs, totalMs }, cost: { generateUsd, judgeUsd, totalUsd }, sizes }`.
- A mismatch between the number of references and names, or more than 5 references, returns a 400 with field errors.
- Provider errors map to statuses exactly as today.

#### 2. Script client

**Files**: `scripts/spike-client.mjs`, `scripts/spike-call.mjs`

**Intent**: Let `callSpike` send several references with names. Let `npm run spike` take a comma-separated list, while a single reference keeps working as today.

**Contract**:
- `SPIKE_REF` accepts `a.png,b.png,…`, with optional `SPIKE_NAMES=Ala,Bob,…` (defaulting to the file base names).
- Output is saved to `tmp/spike/` as today, plus the per-character verdict lines.

### Success Criteria:

#### Automated Verification:

- Full test suite passes: `npm test`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Production build succeeds: `npm run build`
- With the flag off the endpoint still returns 404, checked against the local dev server: `curl -s -o /dev/null -w "%{http_code}" -X POST -H "Origin: http://localhost:4321" http://localhost:4321/api/spike/generate` prints `404`

#### Manual Verification:

- One real local call with 2 references (`SPIKE_ENABLED=true` in `.dev.vars` + restart `npm run dev`, then `npm run spike`) returns 200. It shows two per-character verdicts and a scene verdict, and the image in `tmp/spike/` shows both characters.
- `SPIKE_ENABLED` is set back to `false` in `.dev.vars` afterwards and dev is restarted (the flag is read only at startup).

**Implementation Note**: After the automated checks pass, pause for the human to run the real local call before starting Phase 3.

---

## Phase 3: References, matrix and scoring

### Overview

Generate the reference set, run the 2/3/5 × 5 matrix within budget, have the human label each character, and score the results.

### Changes Required:

#### 1. Reference generation

**File**: `scripts/multiref-references.mjs` _(new)_

**Intent**: Generate 5 distinct, prop-free, full-body character references in the app's doodle style (black ink on white) from text descriptions. This uses the generator's text-to-image call directly from Node, with `OPENROUTER_API_KEY` from `.env`. It is local only and adds no app code.

**Contract**:
- Descriptions come from `scripts/multiref-characters.json` _(new; 5 entries with `name` and `description`)_.
- Output goes to `tmp/multiref/references/<name>.png`, plus a `manifest.json` with names and costs.
- The script refuses to overwrite existing references unless `MULTIREF_FORCE=1`.

#### 2. Matrix run and scoring

**Files**: `scripts/multiref-bakeoff.mjs` _(new)_, `scripts/multiref-prompts.json` _(new)_

**Intent**: Model on `scripts/bakeoff.mjs`.
- `run` calls the local spike endpoint for N ∈ {2, 3, 5} × 5 scene prompts, using the first N references. It saves the images and writes one CSV row per character per image (50 rows).
- `score` reports per N:
  - the human match rate per character, against the 60% threshold;
  - judge agreement with the human (false accepts and false rejects);
  - the share of scenes where every character is a human match (informational);
  - mean cost per attempt and p50/max wall time.

  It then prints the limit decision.

**Contract**:
- Prompts use `{names}` placeholders filled with the N character names.
- CSV columns: `n, prompt_id, character, judge_accepted, judge_reasons, cost_usd, generate_ms, judges_wall_ms, human_label`.
- Output goes to `tmp/multiref/<n>/<prompt-id>.<ext>` and `tmp/multiref/results.csv`.
- `MULTIREF_BUDGET_USD` (default 3) caps the run (see Critical Implementation Details).
- `score` rejects rows whose `human_label` is not `match` or `mismatch`.

### Success Criteria:

#### Automated Verification:

- Lint passes, including the new scripts: `npm run lint`
- `score` runs on the labelled CSV and prints the per-N table and the limit decision: `node scripts/multiref-bakeoff.mjs score`

#### Manual Verification:

- The 5 generated references look like 5 clearly different characters with no held objects. Regenerate (`MULTIREF_FORCE=1`) if not.
- `run` completed 15/15 images within budget (`SPIKE_ENABLED=true` in `.dev.vars` + restart dev, then back to `false` + restart).
- All 50 `human_label` cells are filled (`match`/`mismatch`) by the human.

**Implementation Note**: After the human finishes labelling and `score` prints the decision, confirm before starting Phase 4.

---

## Phase 4: Production proof and results

### Overview

Prove one 5-character attempt from the deployed Worker and write the decision down.

### Changes Required:

#### 1. Production proof (human-run)

**Intent**: The human deploys with `SPIKE_ENABLED=true` (`wrangler secret put` or deploy, per the F-02 procedure). They run one call with the 5 references against the production URL (`BASE_URL=… npm run spike`) while watching `wrangler tail`, then switch the flag off again.

**Contract**: Recorded for the call:
- HTTP status;
- per-character verdicts;
- client wall time and server timings (generate and judges);
- cost;
- image size;
- any memory, CPU or limit error from `wrangler tail`.

#### 2. Results document

**File**: `context/changes/multi-reference-spike/spike-results.md` _(new)_

**Intent**: Record the evidence and the decision in the F-02 `spike-results.md` format, so S-06 is planned on facts.

**Contract**: The sections are:
- **Production proof:** a metrics table.
- **Matrix:** the `score` output plus a per-scene label table.
- **Limit decision:** the largest N with per-character human match rate ≥ 60%, or "none above 1" with what it implies.
- **Answers to Open Roadmap Questions 1 and 2.**
- **Cost per scene at N and worst case over the unchanged attempt limit.**
- **Judge observations and multi-character failure modes.**
- **Recommendation for S-06:** limit, judge strategy confirmed or changed, prompt notes.

### Success Criteria:

#### Automated Verification:

- After the flag is off again, the production endpoint returns 404: `curl -s -o /dev/null -w "%{http_code}" -X POST -H "Origin: <production-url>" <production-url>/api/spike/generate` prints `404`
- The results file exists with all required sections: `grep -cE "^## (Production proof|Matrix|Limit decision|Open Roadmap Questions|Cost|Judge|Recommendation for S-06)" context/changes/multi-reference-spike/spike-results.md` prints `7`

#### Manual Verification:

- One 5-character call from production returned 200, with no limit errors in `wrangler tail`, and its numbers are recorded.
- The human agrees with the limit decision and the S-06 recommendation in `spike-results.md`.

**Implementation Note**: After the automated checks pass, confirm the production proof and the decision before closing the change.

---

## Testing Strategy

### Unit Tests:

- `tests/ai-services.test.ts` covers the multi-reference generator request (order, names, the 1–5 bounds) and the multi-character judge instruction. The unchanged single-reference assertions guard the production path.

### Integration Tests:

- No new integration tests. The production loop is unchanged, and `tests/scenes-route.test.ts` and `tests/scene-attempts.test.ts` must stay green through `npm test`.

### Manual Testing Steps:

1. Phase 2: run one local 2-reference call and check both characters and both verdicts.
2. Phase 3: review the 5 references, run the matrix, label 50 rows, run `score`.
3. Phase 4: run the production 5-reference call with `wrangler tail`, then switch the flag off and check for the 404.

## Performance Considerations

At N = 5 an attempt takes one generate (about 12–14 s in F-02, possibly longer with more references) plus 5 parallel judges (about 7–8 s wall). Payloads hold up to 5 references of 4 MB or less plus a ~1.4 MB image. The production proof checks this against Worker limits before S-06 builds the retry loop on it.

## Migration Notes

None. No schema or storage changes.

## References

- Roadmap: `context/foundation/roadmap.md` (M-2, F-03; Open Roadmap Questions 1–2)
- PRD: `context/foundation/prd-v2.md` FR-001, FR-002, Open Questions 1–2
- Prior spike: `context/archive/2026-10-01-image-provider-spike/` (`plan.md`, `spike-results.md`)
- Code: `src/lib/services/ai/imageGenerator.ts`, `src/lib/services/ai/judge.ts`, `src/lib/services/scenes.ts:197-199`, `src/pages/api/spike/generate.ts`, `scripts/bakeoff.mjs`, `scripts/spike-client.mjs`, `scripts/spike-call.mjs`
- Tests: `tests/ai-services.test.ts`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Multi-reference services

#### Automated

- [x] 1.1 AI service tests pass, with the existing assertions unmodified: `npx vitest run tests/ai-services.test.ts` — 7074e71
- [x] 1.2 Full test suite passes, including the scene route and attempt tests: `npm test` — 7074e71
- [x] 1.3 Lint passes: `npm run lint` — 7074e71
- [x] 1.4 Type check passes: `npx astro sync && npx astro check` — 7074e71

### Phase 2: Spike endpoint for 1–5 characters

#### Automated

- [x] 2.1 Full test suite passes: `npm test` — 861586e
- [x] 2.2 Lint passes: `npm run lint` — 861586e
- [x] 2.3 Type check passes: `npx astro sync && npx astro check` — 861586e
- [x] 2.4 Production build succeeds: `npm run build` — 861586e
- [x] 2.5 With the flag off the endpoint still returns 404, checked against the local dev server: `curl -s -o /dev/null -w "%{http_code}" -X POST -H "Origin: http://localhost:4321" http://localhost:4321/api/spike/generate` prints `404` — 861586e

#### Manual

- [x] 2.6 One real local call with 2 references (`SPIKE_ENABLED=true` in `.dev.vars` + restart `npm run dev`, then `npm run spike`) returns 200. It shows two per-character verdicts and a scene verdict, and the image in `tmp/spike/` shows both characters. — 861586e
- [x] 2.7 `SPIKE_ENABLED` is set back to `false` in `.dev.vars` afterwards and dev is restarted (the flag is read only at startup). — 861586e

### Phase 3: References, matrix and scoring

#### Automated

- [x] 3.1 Lint passes, including the new scripts: `npm run lint` — 4231a12
- [x] 3.2 `score` runs on the labelled CSV and prints the per-N table and the limit decision: `node scripts/multiref-bakeoff.mjs score` — 4231a12

#### Manual

- [x] 3.3 The 5 generated references look like 5 clearly different characters with no held objects. Regenerate (`MULTIREF_FORCE=1`) if not. — 4231a12
- [x] 3.4 `run` completed 15/15 images within budget (`SPIKE_ENABLED=true` in `.dev.vars` + restart dev, then back to `false` + restart). — 4231a12
- [x] 3.5 All 50 `human_label` cells are filled (`match`/`mismatch`) by the human. — 4231a12

### Phase 4: Production proof and results

#### Automated

- [x] 4.1 After the flag is off again, the production endpoint returns 404: `curl -s -o /dev/null -w "%{http_code}" -X POST -H "Origin: <production-url>" <production-url>/api/spike/generate` prints `404` — 61ca7c9
- [x] 4.2 The results file exists with all required sections: `grep -cE "^## (Production proof|Matrix|Limit decision|Open Roadmap Questions|Cost|Judge|Recommendation for S-06)" context/changes/multi-reference-spike/spike-results.md` prints `7` — 61ca7c9

#### Manual

- [x] 4.3 One 5-character call from production returned 200, with no limit errors in `wrangler tail`, and its numbers are recorded. — 61ca7c9
- [x] 4.4 The human agrees with the limit decision and the S-06 recommendation in `spike-results.md`. — 61ca7c9
