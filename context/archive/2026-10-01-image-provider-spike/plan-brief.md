# Image Provider Spike (F-02) — Plan Brief

> Full plan: `context/changes/image-provider-spike/plan.md`
> Research: `context/changes/image-provider-spike/research.md`

## What & Why

DoodleFam's core loop is to generate a scene from a character's single reference image and then let a separate judge model verify the character's appearance. The loop depends on AI providers that nobody has tested yet. This spike picks the generator and the judge, proves that both can be called from the production Cloudflare Worker, and measures the real cost and time of one attempt. S-02 and S-03 are then planned on facts, not guesses.

## Starting Point

There is no AI code, no AI keys and no validation library, and characters (S-01) don't exist yet. The app has Supabase auth, middleware that sets `locals.user`, env config through `astro:env`, and a zero-dependency smoke script pattern.

## Desired End State

- Two reusable functions, `generateScene()` and `judgeScene()`, call OpenRouter with plain `fetch`. A pure `computeVerdict()` decides accept or reject from the judge's checklist.
- A protected spike endpoint, switched off by default, has run once successfully on production.
- A 10-scene × 2-generator bake-off has picked the generator. `spike-results.md` records the measured cost, latency and judge agreement.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| Generator candidates | `gemini-3.1-flash-image` (default) vs `gpt-image-2.5-flare` | Synchronous, base64 in and out, and both accept a reference; 2.5 Flash Image is being retired | Research |
| Judge | `anthropic/claude-haiku-4.5`, strict JSON checklist | A different vendor from the generator avoids self-preference bias; ~$0.004 per call | Research |
| Provider access | OpenRouter behind our own `generate`/`judge` functions | One key and one bill, and models swap by changing a string; the functions keep a direct adapter possible | Plan |
| Reference source | Uploaded in the request (multipart), nothing stored | S-01 doesn't exist yet; it matches the real payload shape | Plan |
| Code lifecycle | Keep the services; the endpoint stays behind `SPIKE_ENABLED` (default off) | S-02 builds on the services, and logged-in users can't burn credits | Plan |
| Bake-off size | 1 reference × 10 scenes × 2 generators, budget $5 | Enough signal to choose and to spot gross judge errors in about half a day | Plan |
| Verdict rule | Server-side: reject on any critical mismatch (hair, face, outfit, accessories), on ≥2 minor mismatches, or when the character is not visible | A model's free-form score is poorly calibrated; S-03 tunes the rule | Research + Plan |
| Production changes | Human runs `wrangler secret put` / `deploy` | Production-access boundary in `CLAUDE.md` | Plan |

## Scope

**In scope:** env schema and `.env.example`; zod; `src/lib/services/ai/*` with unit tests; `POST /api/spike/generate`; the spike and bake-off scripts; a production proof call; `spike-results.md`.

**Out of scope:** characters, storage, the retry loop and attempt counter (S-03), DB cost logging, a direct Gemini or Anthropic adapter, UI, AI Gateway, back-filling `prerender` on the auth routes.

## Architecture / Approach

```
script (Node) --multipart--> POST /api/spike/generate  [flag → auth → zod]
                                   │
                    generateScene ─┤─ OpenRouter /images (ref as data URL)
                    judgeScene   ──┤─ OpenRouter /chat/completions (json_schema)
                    computeVerdict ┘  (pure)
                                   └─> JSON: image, verdict, checks, timings, cost, sizes
```

The services take the API key as a parameter (no `astro:env` import), so they run in vitest, in Workers and in Node.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. AI services and config | `generateScene` / `judgeScene` / `computeVerdict` with mocked-fetch tests; env and `.env.example`; zod | OpenRouter response shapes differ from the docs |
| 2. Spike endpoint | Flag-gated, protected route verified locally with a real call | The images endpoint may not return `usage.cost` (fallback: generation lookup) |
| 3. Production proof | One successful call from the deployed Worker, numbers recorded, flag off again | Hosted-auth or Worker runtime differences |
| 4. Bake-off and results | 20 labelled results, scored; `spike-results.md` with the decision | Gemini consistency drops without its character slot via OpenRouter |

**Prerequisites:**
- An OpenRouter account with ~$10 prepaid (this caps worst-case spend).
- An existing production account (email and password) for the scripts.
- One reference doodle.

**Estimated effort:** ~2–3 sessions; Phase 4 labelling takes ~1 hour.

## Open Risks & Assumptions

- **Unverified quality on cartoon / line-art from a single reference.** The bake-off is the evidence, and one reference may not generalise.
- **Gemini's character slot is not available through OpenRouter.** If Gemini underperforms, the results may recommend a direct adapter for S-02.
- **The judge is calibrated on only 20 labelled pairs.** The false-accept and false-reject counts are indicative, not statistically solid.
- **The closed-tab problem is out of scope.** If the client disconnects, the Worker stops while OpenRouter still bills; S-02 and S-03 own this.

## Success Criteria (Summary)

- One generate and one judge call succeed from production, with a measured cost and wall time for each attempt.
- The generator is chosen on bake-off evidence, and the judge's agreement with human labels is known.
- S-02/S-03 can reuse `generateScene` / `judgeScene` without rewriting them.
