<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Image Provider Spike (F-02)

- **Plan**: context/changes/image-provider-spike/plan.md
- **Scope**: Full plan
- **Reviewed phases**: 1, 2, 3, 4
- **Date**: 2026-10-03
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 4 warnings, 6 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | WARNING |

Notes:
- Nothing from the plan is missing, and every "What We're NOT Doing" boundary was respected.
- The diff touches only the planned files, plus `eslint.config.js` (Node globals for the scripts, documented).
- The deviations decided during implementation all match their descriptions:
  - `input_references` items sent as objects;
  - black-and-white style prompt;
  - judge schema keyed by feature;
  - `signIn` returns `{ baseUrl, jar }`;
  - the scripts send an `Origin` header;
  - extra HTTP status mappings;
  - `costUsd` can be `null`.
- Automated criteria re-run on 2026-10-03:
  - `npx vitest run tests/ai-services.test.ts`: 24/24;
  - `npm run lint`: clean;
  - `npx astro sync && npx astro check`: 0 errors;
  - `npm run build`: passes;
  - `node scripts/bakeoff.mjs score`: exit 0;
  - `npm test`: 38/38.
  - `npm run spike` was not re-run because it spends money; it passed in Phase 3.
- All 22 manual items have evidence from this session.

## Findings

### F1 — Any signed-up user can spend OpenRouter credit while the flag is on

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/pages/api/spike/generate.ts:55-63
- **Detail**:
  - The gates run flag → auth → key, and there is no per-user quota or rate limit.
  - Signup is public (`supabase/config.toml` sets `enable_signup = true`), so while `SPIKE_ENABLED=true` anyone who registers can loop the endpoint at about $0.07 per call.
  - What limits it today: the flag defaults to false, it was switched off in production (3.6), and the account is prepaid with about $10.
- **Fix**: Accept as a spike risk and record a project rule that every money-spending route needs a per-user cap before S-02 ships.
  - Strength: matches the spike's scope (no attempt counter until S-03). The prepaid balance and the default-off flag are real backstops today.
  - Tradeoff: no code protection if someone turns the flag on again carelessly.
  - Confidence: HIGH — flag default and production state were verified in this session.
  - Blind spot: whether a spend limit is set on the OpenRouter key itself has not been checked.
- **Decision**: PENDING

### F2 — Upstream error text is returned to the client

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/pages/api/spike/generate.ts:132 (sources: openrouter.ts:69-74, 98; judge.ts:113-116)
- **Detail**:
  - `AiProviderError.message` goes to the caller unchanged. It can carry OpenRouter or provider messages (up to 500 chars), billing state (a 402 "insufficient credits" is reported as `auth`), raw fetch errors or zod issue dumps.
  - The 503 body also names `OPENROUTER_API_KEY`.
  - The API key itself never leaks.
- **Fix**: Return a generic message per `kind` to the client, and keep the full message only in `console.error`.
- **Decision**: PENDING

### F3 — The whole request body is read before the 4 MB check

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/pages/api/spike/generate.ts:67 (size check at :24)
- **Detail**: `request.formData()` reads the entire body into memory before zod checks the size. A logged-in caller can POST a body far larger than 4 MB, which risks the Workers 128 MB memory limit.
- **Fix**: Before `formData()`, reject with 400 or 413 when `Content-Length` is missing or larger than about 4.5 MB.
- **Decision**: PENDING

### F4 — The bake-off budget counts failed calls as $0

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: scripts/bakeoff.mjs:113, 121 (route side: generate.ts:132)
- **Detail**:
  - Every error row adds `costUsd: 0`.
  - A judge failure or timeout after a paid generate (502/504), or a client timeout while the server keeps running, still spends about $0.07, but the budget never sees it. Unknown-cost successes also count as $0 (with a warning).
  - The plan says the run must stop on accumulated cost, so real spend can exceed the budget. It had no effect on the real run (0 errors, ~$0.96).
- **Fix**: Count a conservative per-call estimate (the last known cost, or $0.10) for error and unknown-cost rows.
- **Decision**: PENDING

### F5 — Check 2.8 (where the cost comes from) was ticked without proof

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: src/lib/services/ai/openrouter.ts:161-164; spike-results.md "Cost source"
- **Detail**:
  - The plan asked Phase 2 to verify whether the images endpoint returns `usage.cost` directly or needs the generation lookup.
  - The fallback runs silently, so nothing records which path ran. 2.8 was accepted on the docs plus the matching price, which was a conscious decision in this session and is written down in spike-results.md.
  - Related: the lookup runs immediately after the call, when OpenRouter's stats are often not ready yet. It can add up to 10 s and still return null.
- **Fix**: Add `cost.source: "usage" | "lookup" | null` to the response in S-02, so the evidence comes for free.
- **Decision**: PENDING

### F6 — `runOne` can throw although its comment says it never does

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: scripts/bakeoff.mjs:154-155
- **Detail**: `timings.generateMs` and `timings.judgeMs` are read outside the guarded block. A 200 response with no `timings` throws a TypeError and aborts the whole run, and the paid call's CSV row is never written.
- **Fix**: Use `timings?.generateMs ?? ""` and `timings?.judgeMs ?? ""`, or move the check into the try block at :136.
- **Decision**: PENDING

### F7 — The default generator is still Gemini, and the model list is duplicated

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/services/ai/imageGenerator.ts:6-8; scripts/bakeoff.mjs:17-18
- **Detail**:
  - The spike chose `openai/gpt-image-2.5-flare`, but `DEFAULT_GENERATOR_MODEL` is still Gemini. The plan didn't require switching it, and spike-results.md marks it for S-02.
  - `GENERATOR_MODELS` is copied in the `.mjs` script, with a comment pointing at the source.
- **Fix**: Leave it for S-02, which already lists it under "Gotchas for S-02".
- **Decision**: PENDING

### F8 — The endpoint's gates have no automated test

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: src/pages/api/spike/generate.ts
- **Detail**: Flag-off → 404, no session → 401, missing key → 503 and validation → 400 were checked only by hand (2.5, 2.6, 3.6). The plan didn't ask for route tests; the testing strategy arrives in Module 3.
- **Fix**: Add no-network route tests when the route is promoted for S-02.
- **Decision**: PENDING

### F9 — Hardening notes for S-02 (file type, base64 copies, judge steering)

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: generate.ts:20; imageGenerator.ts:44; judge.ts:132-133
- **Detail**:
  - (a) The file type is checked only against the MIME type the client declares; there is no check of the file's actual bytes.
  - (b) The reference is turned into a data URL twice, and the generated image is re-encoded for the judge even though `image.base64` already exists. That's about 30-40 MB at peak for a 4 MB reference, which fits.
  - (c) Text drawn inside a user image could try to steer the judge's per-feature answers. Having the server compute the verdict limits the damage.
- **Fix**: Note these in S-02/S-03 planning; nothing to do for the spike.
- **Decision**: PENDING

### F10 — Some measurements fall short of the plan's observability note

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: generate.ts:109-113; scripts/bakeoff.mjs:250-252
- **Detail**:
  - The plan asked for byte sizes of the "reference, base64 payloads, generated image". The outgoing base64 payloads (the reference sent twice, the candidate sent to the judge) are not measured; memory headroom is estimated from the measured sizes instead.
  - `score` reports p50 as the lower of the two middle values (5th of 10), so the p50 figures are slightly low.
  - Neither changes the conclusions.
- **Fix**: Accept as is; the conclusions in spike-results.md hold.
- **Decision**: PENDING
