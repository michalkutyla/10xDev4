---
date: 2026-10-01T08:02:39+02:00
researcher: Claude (Opus 5.5) for Michal Kutyla
git_commit: 5380eefc28bdd1cfbc2d06c600b9a7e209c8a078
branch: main
repository: michalkutyla/10xDev4
topic: "F-02 image-provider-spike: which image-generation provider and which judge model, and how to integrate them"
tags: [research, ai, image-generation, llm-judge, cloudflare-workers, supabase-storage]
status: complete
last_updated: 2026-10-01
last_updated_by: Claude (Opus 5.5)
last_updated_note: "Follow-up: direct vendor APIs vs a router (OpenRouter / Cloudflare AI Gateway)"
---

# Research: F-02 — image generation provider + judge model

**Date**: 2026-10-01T08:02:39+02:00
**Researcher**: Claude (Opus 5.5) for Michal Kutyla
**Git Commit**: 5380eef
**Branch**: main
**Repository**: michalkutyla/10xDev4

## Research Question

What approach should we take to implement F-02 from `context/foundation/roadmap.md`, and what should we use for image generation and for the judge?

The F-02 outcome (`context/foundation/roadmap.md:88-101`) is to pick a generation provider that accepts a reference image, plus a judge model. One call to each has to work from the production runtime (Cloudflare Workers) within its time and memory limits, and the cost of one attempt has to be known.

## Summary

**Recommendation (to be confirmed by the spike itself, not settled):**

| Role | Primary | Fallback / escalation |
|---|---|---|
| Generator | **Google `gemini-3.1-flash-image`** ("Nano Banana 2"): $0.067 per 1K image, synchronous `generateContent`, base64 in and out | **OpenAI `gpt-image-2.5-flare`** via `/v1/images/edits` (token-billed, ~$0.013 output at medium per secondary source; Tier-1 only 5 images/min) |
| Judge | **Anthropic Claude Haiku 4.5** (`claude-haiku-4-5-20251001`), structured JSON output, ~$0.004 per call | **Claude Sonnet 5.5** (`claude-sonnet-5-5`), ~$0.008 per call |

Why these:
1. **The generator and the judge come from different vendors.** LLM judges tend to favour outputs from their own model family, so a Gemini generator should not be paired with a Gemini judge. A Claude judge works with either generator candidate.
2. **Both calls are synchronous REST with base64 payloads.** Plain `fetch` from a Worker is enough, and there is no polling or expiring result URL. BFL FLUX and fal.ai were rejected as primary because they are async (submit then poll) and return result URLs that expire, e.g. BFL's expire after 10 min.
3. **The Gemini image API documents dedicated *character* reference slots** (up to 4 on 3.1 Flash Image, 5 on 3 Pro Image). That is the exact FR-006 use case.
4. **Estimated cost of one attempt is ~$0.07–0.075:** generate ($0.067 + reference input tokens) plus judge (~$0.004). With an illustrative cap of 3 attempts, the worst case is ~$0.22 per scene. The spike must replace this estimate with the `usage` values actually returned.

**Do not use `gemini-2.5-flash-image`.** The Gemini pricing page says it "will be shut down on October 2, 2026" (checked 2026-10-01). The founder's earlier drift observation may have come from an older consumer-app model, so it is weak evidence against the current Gemini models.

**Biggest open risk:** there is no independent benchmark of single-reference *cartoon / line-art* consistency for the current models. Only the spike's own bake-off can decide that (see Approach below).

## Proposed approach for the spike

1. **Secrets.** Add two optional server secrets to `astro.config.mjs` `env.schema`, following the existing pattern at `astro.config.mjs:19-20`: `GEMINI_API_KEY` and `ANTHROPIC_API_KEY`. Keep them `optional: true` so the CI build (`.github/workflows/ci.yml:23-25`) does not break without them. Locally they go in `.dev.vars`; in production use `npx wrangler secret put`.
2. **Thin provider modules** in `src/lib/services/` (to create). One is `imageGenerator.generate(refBytes, mime, prompt)` and the other is `judge.compare(refBytes, candidateBytes)`. Both use plain `fetch` with no SDK. `@anthropic-ai/sdk` officially supports Workers, but `@google/genai` support on Workers is unverified. Keeping these modules free of Workers-specific APIs preserves the Railway/Fly fallback named in `context/foundation/infrastructure.md` (risk register, last row).
3. **One protected spike endpoint** (e.g. `POST /api/spike/generate`):
   - `export const prerender = false`.
   - Rejects the request when `context.locals.user` is missing. `/api/*` is not covered by `PROTECTED_ROUTES` (`src/middleware.ts:4`).
   - Downloads the reference from `images/<uid>/references/...` with the user's cookie client.
   - Runs generate, then judge, once.
   - Returns the image, the verdict, the timings and the `usage`-based cost.
4. **Prove it from production.** Deploy, call the endpoint once against the deployed Worker, and record wall time, peak payload sizes and cost. A script in the style of `scripts/smoke.mjs` can drive this, with `BASE_URL` from env (`scripts/smoke.mjs:4`).
5. **Bake-off (half day, informs the final pick).** Use one reference doodle and ~10 scene prompts, run them through Gemini 3.1 Flash Image and gpt-image-2.5-flare, and hand-label each result as match or mismatch. This gives:
   - the generator choice;
   - a first calibration of judge false-accept and false-reject rates against the human labels.
6. **Record the outcome** (chosen models, measured cost per attempt, latency, memory headroom) as the spike's deliverable for S-02 and S-03. Resolve roadmap Open Question 3 (acceptable cost per scene) using that number.

### Judge design (input to S-03, decided here only as a starting point)

- Put the images first and label them in a fixed order: "Image 1 (REFERENCE)", then "Image 2 (CANDIDATE)".
- Use a **per-feature checklist** returned as strict JSON (`additionalProperties: false`). The features are hair, face shape, eyes, skin/fur, outfit and colours, signature accessories, and body proportions. Each one gets `match | mismatch | not_visible` plus a short evidence string.
- Tell the judge explicitly to ignore pose, expression, background and lighting.
- **The server computes accept or reject from the checklist**, e.g. reject on any critical mismatch or on 2 or more minor ones. Do not rely on a free-form 1–10 score.
- Use temperature 0. With reasoning models, keep thinking/effort minimal, because thinking tokens are billed as output.

## Detailed Findings

### Image generation providers (external, checked 2026-10-01)

| Option | Reference input | Price at ~1K | API style | Output | Notes |
|---|---|---|---|---|---|
| `gemini-3.1-flash-image` | base64 / Files API / URL; up to 4 *character* refs | $0.067 ($0.034 batch) | sync | base64 | Agent-friendly `llms.txt` docs; SynthID watermark |
| `gemini-3.1-flash-lite-image` | per worker report, "10" refs (character split unclear) | $0.0336 | sync | base64 | Cheaper, consistency unknown |
| `gemini-3-pro-image` | up to 5 character refs | $0.134 ($0.067 batch/flex) | sync, thinking | base64 | Candidate escalation on retry |
| `gpt-image-2.5-flare` | `/v1/images/edits`, multipart / base64 / file id | $8/M image input, $30/M output tokens; ≈$0.006 low / $0.013 medium / $0.053 high per 1024² (secondary source) | sync, "up to 2 min" | base64 | Tier 1: 5 images/min |
| BFL FLUX Kontext pro/max, FLUX.2 | base64 or URL | $0.04/$0.08; FLUX.2 from $0.014–$0.07 | async + poll | URL expiring after 10 min | Extra plumbing |
| Seedream 5.0 Pro Edit (fal) | up to 10 refs | $0.0675 (marked "tentative") | fal queue | URL | Extra plumbing |
| Workers AI FLUX.2 klein/dev | multipart, "multi-reference" | Neurons-based; exact per-model price **not verified** | `env.AI` binding | base64 | Possible cheap experiment later |

Sources:
- Gemini pricing (incl. 2.5 shutdown): https://ai.google.dev/gemini-api/docs/pricing (verified directly).
- Gemini references: https://ai.google.dev/gemini-api/docs/image-generation
- OpenAI model page: https://developers.openai.com/api/docs/models/gpt-image-2.5-flare (verified directly: prices, tier limits, `/v1/images/edits` supported).
- Per-image OpenAI estimates: https://www.atlascloud.ai/blog/tips/gpt-image-2.5-api-cost (secondary).
- BFL: https://docs.bfl.ai/quick_start/pricing and https://docs.bfl.ml/api_integration/integration_guidelines.md
- fal: https://fal.ai/models/bytedance/seedream/v5/pro/edit
- Workers AI: https://developers.cloudflare.com/workers-ai/platform/pricing/

What remains unverified:
- **Consistency on cartoon / line-art from a single reference.** The only benchmark found (toonystory, April 2026) tested older tools. Rankings that put Nano Banana 2 and GPT Image 2.5 on top come from non-independent secondary sources.
- **Latency.** No vendor figures were found except OpenAI's "up to 2 min". Expect 10–40 s for Gemini Flash; this is unverified.

### Judge models (external, checked 2026-10-01)

Assumed inputs: 2 × 1024² images, ~300 prompt tokens, ~150 output tokens. Token counts per image come from each vendor's formula as reported by the research worker and are approximate.

| Model | Price per MTok (in / out) | Est. cost per call | Notes |
|---|---|---|---|
| Claude Haiku 4.5 | $1 / $5 (verified on pricing page) | ≈$0.004 | Structured outputs GA; ~1.4k tokens per 1024² image |
| Claude Sonnet 5.5 | $2 / $10 (verified) | ≈$0.008 | Escalation for borderline cases |
| Gemini 3.5 Flash-Lite | $0.30 / $2.50 | ≈$0.001 | Only if the generator is *not* Gemini |
| OpenAI `gpt-5.4-mini` | $0.75 / $4.50 | ≈$0.003 | Only if the generator is *not* OpenAI |

Sources:
- https://platform.claude.com/docs/en/about-claude/pricing (verified directly)
- https://platform.claude.com/docs/en/build-with-claude/structured-outputs
- https://ai.google.dev/gemini-api/docs/pricing
- https://developers.openai.com/api/docs/pricing

Bias literature:
- Self-preference: https://arxiv.org/abs/2404.13076
- Position and verbosity bias: https://arxiv.org/abs/2306.05685

Unverified: judge latency (estimated 1.5–4 s); whether `gpt-5.6-luna` accepts images; the current name of Gemini's structured-output parameter.

### Cloudflare Workers constraints (verified at https://developers.cloudflare.com/workers/platform/limits/)

- **Memory:** "up to 128 MB" per isolate. A 2 MB image is about 2.7 MB as base64, so a few copies stay around 10 MB. That answers roadmap unknown F-02 #2 *on paper*, assuming one reference plus one candidate in memory at a time. The spike should still measure it.
  - Use `Buffer.from(buf).toString("base64")` under `nodejs_compat` (`wrangler.jsonc` compatibility_flags).
  - Avoid `String.fromCharCode(...bytes)` on large arrays, because it can overflow the stack.
- **CPU:** default 30 s on Paid, raisable to 5 min (`limits.cpu_ms`). Waiting on `fetch` does not count, so the generate+judge loop is I/O-bound.
- **Wall clock:** no hard limit "as long as the client remains connected". `waitUntil` adds at most 30 s. This confirms the closed-tab risk recorded in `context/foundation/infrastructure.md`.
- **Subrequests:** 10,000 per invocation on Paid, which is not a constraint here.
- **AI Gateway** (https://developers.cloudflare.com/ai-gateway/) is optional, free, and supports Anthropic, OpenAI and Google AI Studio.
  - Its cost figures are estimates. The authoritative cost per attempt should be computed from each response's `usage` and stored per attempt.
  - Caching is useless here, because every candidate image is unique.

### Internal integration points

- **Secrets:** declared in `astro.config.mjs:17-22` and read via `astro:env/server` in `src/lib/supabase.ts:3` and `src/lib/config-status.ts:1,11-21`. `config-status.ts` drives a missing-config banner, and a provider entry could be added there.
- **No `.env.example` on disk,** although `README.md:41` and `AGENTS.md:47` reference it. The spike should create it with the new keys, or fix the references.
- **`src/lib/`** contains only `supabase.ts`, `config-status.ts` and `utils.ts`. There is no `services/` directory yet.
- **Existing API routes** (`src/pages/api/auth/{signin,signout,signup}.ts`):
  - They do not export `prerender = false`, and none of `src/` matches `prerender` (grep, 2026-10-01). The `CLAUDE.md` convention requires it for new routes.
  - zod is not a direct dependency.
- **Middleware:** `PROTECTED_ROUTES = ["/dashboard"]` (`src/middleware.ts:4`). API routes must check `locals.user` themselves.
- **Storage:**
  - Private bucket `images`, MIME types png/jpeg/webp; path kinds are `references` and `scenes` (`docs/reference/contract-surfaces.md:5-14`).
  - There is no bucket `file_size_limit` (`supabase/migrations/20260929073753_per_user_isolation.sql:83-84`). The global limit is 50 MiB (`supabase/config.toml:112`). The size limit was deferred to S-01 (`context/archive/2026-09-27-per-user-data-isolation/plan-brief.md:27,42`).
  - Without a size limit, a large reference would inflate both the provider input cost and the Worker memory use. S-01 should cap it, e.g. ≤ 2–4 MB, or resize.
- **Fetching the reference:**
  - `.download(path)` with the user's cookie client returns a Blob. The only existing usage is in `tests/isolation.test.ts:73-77`.
  - `.createSignedUrl()` is an alternative that keeps bytes out of Worker memory.
  - Base64 is the safer default for the spike, because a provider-side URL fetch adds a dependency on the signed URL's TTL.
  - The service_role key is not allowed (`docs/reference/contract-surfaces.md:24`).

## Code References

- `context/foundation/roadmap.md:88-101` - F-02 definition and its unknowns
- `astro.config.mjs:17-22` - `env.schema`, where the new API keys go
- `src/lib/supabase.ts:3-8` - astro:env usage and the null-on-missing-config pattern
- `src/lib/config-status.ts:11-21` - missing-config banner entries
- `src/middleware.ts:4` - `PROTECTED_ROUTES` does not cover `/api/*`
- `src/pages/api/auth/signin.ts:5-17` - current route style (formData, redirect on error)
- `docs/reference/contract-surfaces.md:5-14` - `images` bucket contract and kinds
- `supabase/migrations/20260929073753_per_user_isolation.sql:83-84` - bucket definition with no size limit
- `tests/isolation.test.ts:73-77` - storage download pattern
- `scripts/smoke.mjs:4,38-75` - script shape to copy for a production spike check
- `.github/workflows/ci.yml:23-25` - build secrets (new keys must stay optional)
- `wrangler.jsonc` - `nodejs_compat`, observability on, no `limits` block yet

## Architecture Insights

- The infrastructure decision of a synchronous loop in a single request (`context/foundation/infrastructure.md`) favours **synchronous** image APIs. That is decisive against async FLUX and fal APIs for the MVP.
- Keeping provider calls behind two small interfaces (generate, judge) lets the bake-off swap vendors without touching the routes. It also keeps the code portable to a Node host.
- Per-attempt cost should come from response `usage` and be persisted per attempt, not taken from a gateway estimate. This is what S-03's server-side retry cap will build on.

## Historical Context (from prior changes)

- `context/archive/2026-09-27-per-user-data-isolation/plan-brief.md:27,42` deferred the reference-image size limit and signed-URL helper to S-01. Still accurate: no size limit exists.
- `context/changes/bootstrap-verification/verification.md:40,93` names the AI generate+judge loop and `has_ai: true`. No provider was chosen there.
- `context/foundation/prd.md:22`: a Gemini consumer-app test showed partial consistency and drift. This is still relevant as a caution, but the model version is unknown, and `gemini-2.5-flash-image` is being retired.

## Related Research

- `context/foundation/infrastructure.md` - platform choice and the risk register (closed tab, memory, retry budget)

## Open Questions

1. **Generator choice: Gemini 3.1 Flash Image vs gpt-image-2.5-flare.** This depends on the cartoon/line-art bake-off. Owner: user.
2. **Do the current SDKs run on Workers?** Is `@google/genai` usable on Workers, or is plain `fetch` the way? Plain `fetch` is recommended regardless.
3. **Rate limits.** Gemini publishes no fixed per-tier image limits (visible only in the AI Studio dashboard). OpenAI Tier 1 allows 5 images/min. Check both before S-02.
4. **Measured latency and actual `usage`-based cost per attempt.** This is the spike's deliverable and is currently estimated only.
5. **Reference-image size cap for S-01.** It affects provider input cost and Worker memory.
6. **Use Cloudflare AI Gateway or not?** It is optional observability; logging for accounts onboarded on or after 2026-09-24 follows Workers Logs pricing (worker report, not re-verified).

## Follow-up 2026-10-01: direct vendor APIs vs a router

**Question:** should Gemini and Anthropic be called separately, or through a router so the supplier is easy to swap?

**Findings (checked 2026-10-01):**
- **OpenRouter has every candidate behind one key.** `GET https://openrouter.ai/api/v1/models` lists:
  - `google/gemini-3.1-flash-image`, `google/gemini-3-pro-image`, `google/gemini-3.1-flash-lite-image`;
  - `openai/gpt-image-2.5-flare`;
  - `anthropic/claude-haiku-4.5` and `anthropic/claude-sonnet-5.5` (image input).
- **OpenRouter's image API** (https://openrouter.ai/docs/guides/overview/multimodal/image-generation):
  - `POST /api/v1/images`, synchronous by default;
  - reference images go in `input_references` (HTTP(S) or base64 data URL);
  - output is base64 (`b64_json`).
- **OpenRouter pricing** (https://openrouter.ai/docs/faq):
  - "no markup on inference pricing";
  - a 5.5% fee ($0.80 minimum) when buying credits by card;
  - BYOK carries a 5% fee only above the $25,000/month free allowance.
  - At the ~$0.22 worst case per scene estimated above, 5.5% is about $0.01.
  - OpenRouter lists image models with per-token prices, e.g. gemini-3.1-flash-image at $0.50 in / $3 out per MTok. That parity with Google's $0.067 per image is **not verified**; the spike should compare the `usage` it actually gets.
- **Cloudflare AI Gateway unified endpoint** (https://developers.cloudflare.com/ai-gateway/usage/chat-completion/):
  - `{provider}/{model}` naming over 13+ providers, chat completions;
  - its docs say nothing about image *generation*, so it is **not a fit as the router for the generator**.
  - It remains usable as a logging/rate-limit proxy in front of direct calls.

**Trade-offs:**

| | Direct (Gemini + Anthropic) | OpenRouter |
|---|---|---|
| Swapping the generator during the bake-off | New adapter per vendor | Change a model string |
| Keys / billing accounts | 2–3 | 1 |
| Vendor-specific features (e.g. Gemini's separate character-reference slots, Anthropic structured outputs) | Full access | Normalised API; parity per feature **unverified** |
| Extra fee | none | ~5.5% on credit top-ups |
| Extra dependency / data path | none | one more processor of users' private reference images |

**Recommendation:**
- Swappability should come from **our own two interfaces**, `generate()` and `judge()` (see "Proposed approach" step 2), not from the router alone.
- Behind those interfaces, **use OpenRouter for the spike and bake-off**: one key lets us test Gemini vs gpt-image-2.5 vs others quickly, at a ~1-cent overhead per scene.
- Add a direct-vendor adapter later only if one of these turns up:
  - a needed feature (character refs, strict JSON schema) does not pass through OpenRouter;
  - quality differs from the direct call;
  - data-processing concerns.
- **New open question:** does Gemini character consistency through OpenRouter's `input_references` match a direct Gemini call? Run 2–3 bake-off scenes both ways to check.
