# Image Provider Spike (F-02) Implementation Plan

## Overview

Prove that a reference-image generator and a separate judge model can be called from the production Cloudflare Worker. Measure what one attempt really costs and how long it takes. Pick the generator with a small bake-off.

Both models are reached through OpenRouter, behind two functions we own: `generate()` and `judge()`. These functions stay as the foundation for S-02/S-03. The spike endpoint that exercises them is protected and switched off by default.

## Current State Analysis

- **No AI code exists.** `src/lib/` contains only `supabase.ts`, `config-status.ts` and `utils.ts`, and `package.json` has no AI SDK and no zod.
- **Server secrets** are declared in `astro.config.mjs:17-22` (`SUPABASE_URL`, `SUPABASE_KEY`, both `optional: true` so that the CI build at `.github/workflows/ci.yml:23-25` passes without them). They are read through `astro:env/server`.
- **`.env.example` is missing**, although `README.md:41` and `AGENTS.md:47` reference it.
- **API routes** (`src/pages/api/auth/*.ts`) read `formData()`, redirect on error, do not export `prerender`, and use no validation library.
- **Auth:** `PROTECTED_ROUTES = ["/dashboard"]` (`src/middleware.ts:4`). `/api/*` routes have to check `context.locals.user` themselves (`src/env.d.ts:1-5`).
- **Characters (S-01) do not exist yet**, so the spike cannot look up a reference image by character name.
- **Tests:** vitest runs `tests/**/*.test.ts` in node and does not load Astro, so anything imported by tests must not import `astro:env` (`vitest.config.ts:1-11`).
- **Script pattern:** `scripts/smoke.mjs` has zero dependencies, takes `BASE_URL` from env, keeps a cookie jar and signs in via form POST to `/api/auth/signin`.
- **Research** (`context/changes/image-provider-spike/research.md`) picked these candidates:
  - generator: `gemini-3.1-flash-image`, with `gpt-image-2.5-flare` as the alternative;
  - judge: Claude Haiku 4.5;
  - provider access: OpenRouter behind our own interfaces (research follow-up section).

## Desired End State

1. `src/lib/services/ai/` exposes `generateScene()` and `judgeScene()`, plus a pure `computeVerdict()`. They call OpenRouter with plain `fetch` and an API key passed in as a parameter. Unit tests with a mocked `fetch` cover them.
2. `POST /api/spike/generate` works for a logged-in user when `SPIKE_ENABLED=true`. In all other cases it returns 404 or 401. Called once, it runs one generate and one judge and returns the image, the verdict, timings, cost and payload sizes.
3. One call has succeeded against the production Worker, its measured numbers are recorded, and the flag is off again in production.
4. A bake-off of 10 scenes × 2 generators has been run, hand-labelled and scored.
5. `context/changes/image-provider-spike/spike-results.md` records:
   - the chosen generator and the judge;
   - measured cost per attempt, latency and payload sizes;
   - judge agreement with the human labels;
   - the consequences for S-02/S-03.

### Key Discoveries:

- **Strict JSON from the judge is available through OpenRouter.** Both `anthropic/claude-haiku-4.5` and `anthropic/claude-sonnet-5.5` list `response_format` and `structured_outputs` in OpenRouter `supported_parameters` (checked 2026-10-03 via `GET https://openrouter.ai/api/v1/models`).
- **OpenRouter's image endpoint has no Gemini "character" slot.** `POST /api/v1/images` takes a generic `input_references` list:
  - `google/gemini-3.1-flash-image`: up to 14 references, `resolution` (`512|1K|2K|4K`), `n` = 1;
  - `openai/gpt-image-2.5-flare`: up to 16 references, `quality` (`auto|low|medium|high|xhigh|max`).
  - Source: `GET https://openrouter.ai/api/v1/images/models`, 2026-10-03.
- **OpenRouter responses carry cost** (`usage.cost`, plus `usage.cost_details.upstream_inference_cost`; https://openrouter.ai/docs/use-cases/usage-accounting). This was confirmed for chat completions; the images endpoint is verified in Phase 2.
- **Workers limits fit this loop:** 128 MB of memory, waiting on `fetch` does not count as CPU time, and there is no wall-clock limit while the client stays connected (research.md "Cloudflare Workers constraints").

## What We're NOT Doing

- No characters table, no reference upload UI, and no storage reads or writes; that is S-01. The spike takes the reference image in the request and stores nothing.
- No retry loop and no server-side attempt counter; that is S-03. The spike runs generate and judge exactly once per call.
- No DB persistence of attempts or costs. Costs are returned in the response and recorded in `spike-results.md`.
- No direct Gemini or Anthropic adapters. If the bake-off shows Gemini consistency suffers without its character slot, that goes into the results as a follow-up for S-02.
- No UI page for the spike, and no banner entry in `src/lib/config-status.ts`.
- No Cloudflare AI Gateway.
- No change to `wrangler.jsonc` limits unless Phase 3 hits a CPU error.
- No `prerender` back-fill on the existing auth routes.

## Implementation Approach

The work is split into a pure, testable service layer and a thin route on top:

- **Service layer:** OpenRouter client → generator → judge → verdict rule. It gets the API key as a parameter, so it runs in vitest, in the Worker and in any Node host.
- **Route:** handles the flag, auth, validation and timing, and calls the services.

Proof and comparison are driven by zero-dependency Node scripts in the `scripts/smoke.mjs` style. They sign in with an existing account and call the endpoint over HTTP. The production proof therefore exercises the real Worker, and the bake-off reuses exactly the same code path from local dev.

## Critical Implementation Details

- **Debug & observability:** Workers cannot report heap usage from inside the isolate, so "memory headroom" is evidenced by two things:
  - the byte sizes the endpoint returns (reference, base64 payloads, generated image);
  - the absence of memory or CPU limit errors in `npx wrangler tail` during the production call.
- **Cost source:** if the images endpoint does not include `usage.cost` in its response, the client must read the cost via OpenRouter's generation lookup using the returned generation id. The cost must not be computed from list prices. Phase 2 verifies which case applies.
- **Spend guard:**
  - the OpenRouter account is prepaid, so it is topped up with only ~$10, which caps worst-case spend;
  - the bake-off script also stops once the accumulated `cost` reaches its budget (default $5).

## Phase 1: AI services and configuration

### Overview

Add the config surface and the OpenRouter-backed `generateScene` / `judgeScene` / `computeVerdict` functions, with unit tests and no network access.

### Changes Required:

#### 1. Environment schema and examples

**File**: `astro.config.mjs`, `.env.example` (new), `.gitignore`

**Intent**:
- Declare the OpenRouter key and the spike flag as optional server values, so builds without them still pass.
- Create the missing `.env.example`, listing all keys without values.
- Ignore local spike and bake-off output.

**Contract**:
- `env.schema` gains:
  - `OPENROUTER_API_KEY: envField.string({ context: "server", access: "secret", optional: true })`;
  - `SPIKE_ENABLED: envField.boolean({ context: "server", access: "secret", optional: true, default: false })`.
- `.env.example` lists `SUPABASE_URL`, `SUPABASE_KEY`, `OPENROUTER_API_KEY` and `SPIKE_ENABLED=false`.
- `.gitignore` adds `tmp/`.

#### 2. Dependency

**File**: `package.json`

**Intent**: Install zod for request validation, as the `CLAUDE.md` API-route convention requires.

**Contract**: Run `npm i zod`, so that zod is a direct dependency.

#### 3. Shared AI types

**File**: `src/types.ts` (new)

**Intent**: Give S-02/S-03 one shared definition of the attempt result shapes.

**Contract**: Export these types:
- `GeneratedImage { mediaType; base64; bytes; costUsd; model; durationMs }`
- `JudgeFeature`: `"hair" | "face" | "eyes" | "skin" | "outfit" | "accessories" | "proportions"`
- `FeatureCheck { feature; result: "match" | "mismatch" | "not_visible"; evidence }`
- `JudgeResult { checks: FeatureCheck[]; summary; costUsd; model; durationMs }`
- `Verdict { accepted; reasons: string[] }`

#### 4. OpenRouter client

**File**: `src/lib/services/ai/openrouter.ts` (new)

**Intent**:
- One `fetch` wrapper that handles auth headers, timeouts and error mapping, and extracts cost.
- It must not import `astro:env`.

**Contract**:
- `openRouterRequest(path, body, { apiKey, timeoutMs })` returns the parsed JSON and the cost in USD.
- On failure it throws `AiProviderError` with `kind` set to `"auth" | "rate_limit" | "content_filtered" | "timeout" | "bad_response" | "upstream"` and the HTTP status.
- Base URL is `https://openrouter.ai/api/v1`.
- Bytes are encoded to base64 with `Buffer` (available under `nodejs_compat`), never with `String.fromCharCode(...bytes)`.

#### 5. Scene generator

**File**: `src/lib/services/ai/imageGenerator.ts` (new)

**Intent**: Generate one scene from one reference image and a scene description, keeping the character's appearance. The model is chosen from an allowlist.

**Contract**:
- `GENERATOR_MODELS = ["google/gemini-3.1-flash-image", "openai/gpt-image-2.5-flare"] as const`; the default is the first entry.
- `generateScene({ reference: { bytes, mediaType }, scenePrompt, model, apiKey })` returns a `GeneratedImage`.
- It calls `POST /images` with:
  - `input_references: [<data URL>]`;
  - `aspect_ratio: "1:1"`;
  - for Gemini, `resolution: "1K"`; for gpt-image, `quality: "medium"`.
- The prompt prefix tells the model to draw the exact character from the reference image in the described scene, in the default comic doodle style (PRD: one default style).
- Timeout is 120 s.

#### 6. Judge and verdict rule

**File**: `src/lib/services/ai/judge.ts` (new)

**Intent**:
- Compare the candidate image against the reference using a per-feature checklist returned as strict JSON from a different vendor's model.
- The server, not the model, decides accept or reject.

**Contract**:
- `JUDGE_MODEL = "anthropic/claude-haiku-4.5"`.
- `judgeScene({ reference, candidate, apiKey })` returns a `JudgeResult`. It calls `POST /chat/completions` as follows:
  - images come first in a fixed order, labelled "Image 1 (REFERENCE)" and "Image 2 (CANDIDATE)";
  - the instruction tells the model to ignore pose, expression, background, lighting and composition;
  - `response_format: { type: "json_schema", json_schema: { strict: true, schema } }`, where the schema requires exactly one check per `JudgeFeature` and sets `additionalProperties: false`;
  - `temperature: 0`.
  - Timeout is 30 s.
- `computeVerdict(checks)` returns a `Verdict`. It is pure:
  - **Critical features:** `hair`, `face`, `outfit`, `accessories`. **Minor features:** `eyes`, `skin`, `proportions`.
  - Reject on any critical `mismatch`.
  - Reject on 2 or more minor `mismatch`es.
  - Reject when every critical feature is `not_visible`.
  - Otherwise accept.
  - `reasons` lists the evidence for each mismatch.

#### 7. Unit tests

**File**: `tests/ai-services.test.ts` (new)

**Intent**: Pin down the verdict rule and the request and response handling without any network access.

**Contract**:
- Uses `vi.stubGlobal("fetch", …)` and no `.env` keys.
- Cases:
  - verdict boundaries: 1 critical mismatch → reject; 1 minor → accept; 2 minor → reject; all critical `not_visible` → reject; all match → accept;
  - generator request body contains the data URL and the model-specific option;
  - generator parses `b64_json`, `media_type` and cost;
  - judge request has the images before the text and a `json_schema` `response_format`;
  - judge rejects a malformed or missing-feature response with `bad_response`;
  - HTTP 401, 429 and 5xx map to `auth`, `rate_limit` and `upstream`;
  - an aborted request maps to `timeout`.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npx vitest run tests/ai-services.test.ts`
- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Build passes without AI keys set: `npm run build`

#### Manual Verification:

- `.env.example` lists every key the app reads, and README's `cp .env.example .dev.vars` step works

**Implementation Note**: After automated verification passes, pause for human confirmation before Phase 2.

---

## Phase 2: Spike endpoint

### Overview

Add a protected, flag-gated route that runs one generate and one judge on an uploaded reference image. Verify it locally against real OpenRouter.

### Changes Required:

#### 1. Spike route

**File**: `src/pages/api/spike/generate.ts` (new)

**Intent**:
- Thin orchestration: gate, authenticate, validate, time, call the services, and report.
- It returns JSON rather than redirects, because the caller is a script, not a form.

**Contract**:
- `export const prerender = false`.
- `POST` with multipart fields:
  - `reference` (File): png/jpeg/webp, at most 4 MB;
  - `scenePrompt` (string): 1–1000 characters;
  - `generatorModel` (optional): must be one of `GENERATOR_MODELS`.
- Fields are validated with zod.
- Order of checks:
  1. `SPIKE_ENABLED` is not true → 404.
  2. No `locals.user` → 401.
  3. `OPENROUTER_API_KEY` is missing → 503.
  4. Validation fails → 400 with field errors.
- `AiProviderError` maps as follows: `rate_limit` → 429; `timeout` → 504; everything else → 502. The body is `{ error: { kind, message } }`.
- A 200 response body has the shape `{ models: { generator, judge }, image: { mediaType, base64 }, verdict, checks, timings: { generateMs, judgeMs, totalMs }, cost: { generateUsd, judgeUsd, totalUsd }, sizes: { referenceBytes, imageBytes, responseBase64Chars } }`.
- Errors are logged with `console.error` (observability is enabled in `wrangler.jsonc`), without image payloads.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Type check passes: `npx astro sync && npx astro check`
- Build passes: `npm run build`
- Unit tests still pass: `npx vitest run tests/ai-services.test.ts`

#### Manual Verification:

- With `SPIKE_ENABLED=false` in `.dev.vars`, `POST /api/spike/generate` returns 404
- With the flag on and no session, it returns 401; with a session and a 6 MB file, it returns 400
- With the flag on, a session and a real reference doodle, the Gemini default returns 200 with an image that visibly depicts the character, a verdict with 7 checks, and a non-zero `cost.totalUsd`
- It is noted whether the images endpoint returned `usage.cost` directly or needed the generation lookup

**Implementation Note**: After automated verification passes, pause for human confirmation before Phase 3.

---

## Phase 3: Production proof

### Overview

Run one generate and one judge call from the deployed Worker, and record time, sizes and cost. Production changes (secrets and deploy) are performed by the human, per the production-access boundary in `CLAUDE.md`.

### Changes Required:

#### 1. Spike client script

**File**: `scripts/spike-client.mjs` (new), `scripts/spike-call.mjs` (new), `package.json`

**Intent**: A reusable zero-dependency client, plus a one-shot entry point, in the style of `scripts/smoke.mjs`.

**Contract**:
- `spike-client.mjs` exports `signIn(baseUrl, email, password)`, which returns a cookie jar.
  - It uses the same form POST and cookie handling as `scripts/smoke.mjs`.
  - It must use an existing account, because hosted signup may require email confirmation.
- It also exports `callSpike(session, { referencePath, scenePrompt, generatorModel })`, which sends multipart `FormData` with a `Blob` and returns the parsed JSON plus the client-observed wall time.
- `spike-call.mjs` reads `BASE_URL`, `SPIKE_EMAIL`, `SPIKE_PASSWORD`, `SPIKE_REF` and `SPIKE_PROMPT` from env.
  - It prints models, verdict, timings, cost and sizes.
  - It saves the image to `tmp/spike/`.
  - It exits non-zero on any non-200 response.
- `package.json` gains the script `"spike": "node scripts/spike-call.mjs"`.

#### 2. Production run (human steps)

**File**: none (operational)

**Intent**: Prove the loop inside the real Workers runtime with production secrets, then switch it off.

**Contract**:
1. Top up OpenRouter with ~$10.
2. `npx wrangler secret put OPENROUTER_API_KEY`.
3. `npx wrangler secret put SPIKE_ENABLED` with the value `true`.
4. `npm run build && npx wrangler deploy`.
5. Run `npx wrangler tail` while running `BASE_URL=<worker-url> npm run spike`.
6. Set `SPIKE_ENABLED` back to `false`.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Script runs against local dev end-to-end: `BASE_URL=http://localhost:4321 npm run spike` exits 0

#### Manual Verification:

- `BASE_URL=<production worker url> npm run spike` exits 0 and saves an image that depicts the character
- `npx wrangler tail` shows no memory, CPU or limit errors for that request
- Wall time, `cost.totalUsd`, `sizes.*` and the models are copied into a draft of `spike-results.md`
- After `SPIKE_ENABLED=false`, the production endpoint returns 404

**Implementation Note**: After automated verification passes, pause for human confirmation before Phase 4.

---

## Phase 4: Bake-off and results

### Overview

Compare the two generators on one reference with 10 scenes, label the results by hand, score generator quality and judge agreement, and write the decision.

### Changes Required:

#### 1. Bake-off script and prompts

**File**: `scripts/bakeoff.mjs` (new), `scripts/bakeoff-prompts.json` (new)

**Intent**: Run the matrix through the same endpoint against local dev, stop at a cost budget, and produce a CSV for labelling. A `score` mode turns the labelled CSV into metrics.

**Contract**:
- `bakeoff-prompts.json` holds 10 scene prompts that vary pose, setting and other props, written in the diary-comic genre.
- `node scripts/bakeoff.mjs run`:
  - env: `BASE_URL`, `SPIKE_EMAIL`, `SPIKE_PASSWORD`, `SPIKE_REF`, `BAKEOFF_BUDGET_USD` (default 5);
  - runs each prompt for each model in `GENERATOR_MODELS`, sequentially;
  - writes images to `tmp/bakeoff/<model-slug>/<nn>.<ext>`;
  - appends rows to `tmp/bakeoff/results.csv` with columns `model, prompt_id, judge_accepted, judge_reasons, cost_usd, generate_ms, judge_ms, human_label`, with `human_label` left empty;
  - stops before the next call if accumulated cost ≥ budget;
  - records failed calls as rows with the error kind.
- `node scripts/bakeoff.mjs score` reads the labelled CSV (`match` or `mismatch`) and prints, per model:
  - human match rate;
  - judge false-accept count (judge accepted, human `mismatch`) and false-reject count (judge rejected, human `match`);
  - mean cost;
  - p50 and max generate time.

#### 2. Results document

**File**: `context/changes/image-provider-spike/spike-results.md` (new)

**Intent**: The spike's deliverable, so that S-02/S-03 can be planned on measured facts.

**Contract**: Sections:
- Chosen generator and judge (model ids, accessed via OpenRouter).
- Production proof numbers from Phase 3.
- Bake-off table, the output of `score`.
- Cost per attempt and a worst case for 3 attempts, as input to roadmap Open Question 3.
- Judge observations, and verdict-rule changes suggested for S-03.
- Whether a direct Gemini adapter (character slot) is worth a follow-up.
- Rate limits observed.
- Risks carried into S-02.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- `node scripts/bakeoff.mjs score` runs on the labelled CSV and prints per-model metrics

#### Manual Verification:

- Bake-off completed with 20 rows (or stopped at the budget, with that noted), total spend ≤ $5
- Every row is hand-labelled `match` or `mismatch`
- `spike-results.md` names one generator with its rationale, gives the measured cost per attempt, and states judge false-accept and false-reject counts

**Implementation Note**: After automated verification passes, pause for human confirmation; the spike is then ready for review and archive.

---

## Testing Strategy

### Unit Tests:

- `computeVerdict` boundaries: critical vs minor features, the 2-minor threshold, and all critical features not visible.
- Request shaping for both generator models and for the judge; response parsing including cost; error-kind mapping including timeout.

### Integration Tests:

- None automated; they would cost real money per run. End-to-end coverage comes from the manual calls in Phase 2 (local) and Phase 3 (production), and from the bake-off run.

### Manual Testing Steps:

1. With the flag off: expect 404. Flag on with no session: expect 401. Flag on, a session and an oversized file: expect 400.
2. Run a real local call with a reference doodle and check the image and the verdict.
3. Run against production with `wrangler tail` open, then switch the flag off and confirm the endpoint returns 404.
4. Run the bake-off, label the results, score them and write the results document.

## Performance Considerations

- The loop is I/O-bound: the generator takes ~10–120 s and the judge a few seconds. Default CPU limits apply, and `limits.cpu_ms` should be raised only if Phase 3 shows a CPU error.
- Memory: at most one reference (≤ 4 MB) and one generated image are held at a time, as bytes plus base64 strings, well under 128 MB. This is confirmed by the Phase 3 sizes and the absence of errors in `wrangler tail`.

## Migration Notes

None. There are no schema or storage changes. The new env values are optional, so existing deploys and CI are unaffected.

## References

- Research: `context/changes/image-provider-spike/research.md` (including the "Follow-up: direct vendor APIs vs a router" section)
- Roadmap item: `context/foundation/roadmap.md:88-101` (F-02)
- Script pattern: `scripts/smoke.mjs:4-75`
- Env pattern: `astro.config.mjs:17-22`, `src/lib/supabase.ts:3-8`
- Auth/locals: `src/middleware.ts:4-16`, `src/env.d.ts:1-5`
- Infrastructure risks: `context/foundation/infrastructure.md` (risk register)

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: AI services and configuration

#### Automated

- [x] 1.1 Unit tests pass: `npx vitest run tests/ai-services.test.ts` — 36de4c2
- [x] 1.2 Lint passes: `npm run lint` — 36de4c2
- [x] 1.3 Type check passes: `npx astro sync && npx astro check` — 36de4c2
- [x] 1.4 Build passes without AI keys set: `npm run build` — 36de4c2

#### Manual

- [x] 1.5 `.env.example` lists every key the app reads, and README's `cp .env.example .dev.vars` step works — 36de4c2

### Phase 2: Spike endpoint

#### Automated

- [x] 2.1 Lint passes: `npm run lint` — 3929469
- [x] 2.2 Type check passes: `npx astro sync && npx astro check` — 3929469
- [x] 2.3 Build passes: `npm run build` — 3929469
- [x] 2.4 Unit tests still pass: `npx vitest run tests/ai-services.test.ts` — 3929469

#### Manual

- [x] 2.5 With `SPIKE_ENABLED=false` in `.dev.vars`, `POST /api/spike/generate` returns 404 — 3929469
- [x] 2.6 With the flag on and no session, it returns 401; with a session and a 6 MB file, it returns 400 — 3929469
- [x] 2.7 With the flag on, a session and a real reference doodle, the Gemini default returns 200 with an image that visibly depicts the character, a verdict with 7 checks, and a non-zero `cost.totalUsd` — 3929469
- [x] 2.8 It is noted whether the images endpoint returned `usage.cost` directly or needed the generation lookup — 3929469

### Phase 3: Production proof

#### Automated

- [x] 3.1 Lint passes: `npm run lint` — 1a9d650
- [x] 3.2 Script runs against local dev end-to-end: `BASE_URL=http://localhost:4321 npm run spike` exits 0 — 1a9d650

#### Manual

- [x] 3.3 `BASE_URL=<production worker url> npm run spike` exits 0 and saves an image that depicts the character — 1a9d650
- [x] 3.4 `npx wrangler tail` shows no memory, CPU or limit errors for that request — 1a9d650
- [x] 3.5 Wall time, `cost.totalUsd`, `sizes.*` and the models are copied into a draft of `spike-results.md` — 1a9d650
- [x] 3.6 After `SPIKE_ENABLED=false`, the production endpoint returns 404 — 1a9d650

### Phase 4: Bake-off and results

#### Automated

- [x] 4.1 Lint passes: `npm run lint` — 57e2fb5
- [x] 4.2 `node scripts/bakeoff.mjs score` runs on the labelled CSV and prints per-model metrics — 57e2fb5

#### Manual

- [x] 4.3 Bake-off completed with 20 rows (or stopped at the budget, with that noted), total spend ≤ $5 — 57e2fb5
- [x] 4.4 Every row is hand-labelled `match` or `mismatch` — 57e2fb5
- [x] 4.5 `spike-results.md` names one generator with its rationale, gives the measured cost per attempt, and states judge false-accept and false-reject counts — 57e2fb5
