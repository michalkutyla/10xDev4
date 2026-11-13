# Multi-reference Spike (F-03) — Plan Brief

> Full plan: `context/changes/multi-reference-spike/plan.md`

## What & Why

S-06, the main goal of M-2, promises a scene with 1–5 characters that is accepted only when every character passes the appearance judge. It rests on two external unknowns: whether the generator keeps 2–5 reference characters consistent in one attempt, and whether a judge can check each character separately in a crowded image. This spike measures both before S-06 changes the data model and the retry loop. It also sets the character limit, generator and judge from a rule agreed in advance (roadmap Open Questions 1–2).

## Starting Point

`generateScene` and `judgeScene` each take one reference (`imageGenerator.ts:47`, `judge.ts:139`), and the live S-03 loop calls them that way. The F-02 flag-gated spike endpoint, client and bake-off harness exist. F-02 measured gpt-image at ≈ $0.023 per attempt against Gemini at ≈ $0.07, and found the Haiku judge agreed with humans only 60% of the time (one character).

## Desired End State

The real services accept 1–5 named references, and single-character requests are byte-identical to today's. A combined judge and a verdict for the whole scene exist for S-06/S-08. One 5-character call has run on the production Worker. `spike-results.md` states, from bake-off evidence, the max characters, generator, judge design, judge model and cost per attempt at N characters.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Judge design | Compare one call per character (in parallel) with one combined call | Judge calls are cheap and labels are shared, so pick on evidence rather than guess |
| Judge model | Compare Haiku 4.5 with Sonnet 5.5 | F-02 showed Haiku is unreliable even with one character; a stronger judge may fix false accepts |
| Generators | gpt-image + Gemini | Gemini's strength at combining several images could flip F-02's cost-based choice |
| Bake-off size | N ∈ {2, 3, 5} × 5 scenes × 2 generators = 30 images, ~100 labels, cap $7 | Shows where consistency breaks down at about 1 h of labelling |
| Code fate | Generalize the real services, not spike copies | S-06 starts from proven code, as S-02 did from F-02 |
| Single-character safety | Byte-identical request bodies for one reference | Live flow, unit tests and the E2E mock stay unchanged |
| Decision rule | Max N = largest tested N with ≥ 2/5 all-match scenes **and** ≤ 1 judge false accept | ≈ 78% success within 3 attempts while keeping the "only accepted images" promise |
| Production changes | Human runs `wrangler secret put` / `deploy` | CLAUDE.md production-access boundary |

## Scope

**In scope:** capability check script; multi-reference `generateScene`/`judgeScene`; `judgeSceneCombined`, `judgeScenePerCharacter`, `computeSceneVerdict`; spike generate endpoint with 1–5 references + judge-only endpoint; client updates; production proof; multi-reference bake-off script; `spike-results.md`.

**Out of scope:** scene data model, `/api/scenes`, generator UI, gallery, the failed-characters message (S-06–S-08); switching the live judge; a 4-character test row; catalogue scan or a direct Gemini adapter; judge checklist tuning.

## Architecture / Approach

```
spike-models.mjs ──> OpenRouter /images/models   (free: reference limits, judge capabilities)

multiref-bakeoff generate ──> POST /api/spike/generate (1–5 refs, skipJudge) ──> tmp/multiref/*.png + CSV
multiref-bakeoff judge    ──> POST /api/spike/judge × {per_character, combined} × {Haiku, Sonnet}
human labels per character ──> multiref-bakeoff score ──> decision rule ──> spike-results.md
```

Generation and judging are separate, so the 4 judge configurations re-use the same 30 images and labels.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Capability check + services | Reference limits known; multi-reference services with tests; single-character flow unchanged | A provider caps references below 5 |
| 2. Spike endpoints (local) | Generate with 1–5 references + judge-only endpoint, verified at 2 characters | Multipart with repeated fields and name validation |
| 3. Production proof | One 5-character attempt from the Worker, numbers recorded, flag off | Worker runtime behaviour at the largest payload |
| 4. Bake-off + results | 30 images × 4 judge configs scored; S-06 decisions in `spike-results.md` | Small sample (5 scenes per N) |

**Prerequisites:** 5 reference doodles of distinct characters with no props, in `tmp/`; about $10 of OpenRouter credit; the existing production account; local Supabase for the tests.
**Estimated effort:** ~3 sessions; Phase 4 labelling takes ~1 h.

## Open Risks & Assumptions

- **Small sample:** 5 scenes per N means one image can flip the rule. The results flag borderline outcomes as S-06 risks.
- **No 4-character data:** if 5 fails and 3 passes, the limit becomes 3 even if 4 might work.
- **Judge figure confusion:** look-alike characters may be checked against the wrong figure. The comparison of judge designs targets this, but it may still dominate false accepts.
- **Cost growth:** per-character judging with Sonnet at 5 characters could cost as much as the generation itself; the cost table per N makes this visible to S-06.
- **If even 2 characters fail the rule,** the spike escalates to you: change provider or narrow M-2.

## Success Criteria (Summary)

- One 5-character generate + judge attempt succeeds from the production Worker with known time and cost.
- The S-06 character limit, generator and judge are chosen by the agreed rule on labelled evidence.
- S-06 can use the generalized services without rewriting them, and today's single-character flow is unchanged.
