# Multi-reference Spike (F-03) — Plan Brief

> Full plan: `context/changes/multi-reference-spike/plan.md`

## What & Why

This is roadmap foundation F-03, the first item of M-2 ("Sceny z wieloma postaciami"). S-06 will let a user pick 1–5 characters, and a scene is accepted only if each character passes the judge. Nobody knows yet whether the current generator keeps 2–5 characters' looks consistent in one attempt, or how the judge copes with several figures. This spike measures both and records a limit decision before S-06 changes the data model and the loop. It answers Open Roadmap Questions 1 and 2: whether the 5-character limit holds, and whether the provider handles several references.

## Starting Point

The generator already sends references as a list, but always with one entry, and its prompt is singular. The judge compares exactly one reference with one candidate. The production loop calls both with a single reference. F-02 left a flag-gated spike endpoint, scripts for a single call and a bake-off with human labels, and baselines:
- ≈ $0.028 per attempt;
- generation p50 11.6 s;
- 60% human match rate;
- 60% judge agreement.

## Desired End State

- The generator and judge handle 1–5 named characters, and single-character requests stay exactly as they are.
- The spike endpoint returns a verdict per character plus a scene verdict (all characters must pass).
- 15 matrix images (2/3/5 characters × 5 scenes) have been labelled per character and scored.
- One 5-character call has worked from production.
- `spike-results.md` states the largest N that holds a ≥ 60% per-character match rate, plus a recommendation for S-06.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Judge strategy | One judge call per character, in parallel | It is the PRD rule "each character must pass" directly, it keeps the proven checklist, and it gives the failed-character list FR-011 needs. |
| Experiment matrix | 2, 3 and 5 characters × 5 scenes (15 images, 50 per-character labels) | It shows where consistency breaks, for about $1. |
| Decision threshold | A given N "works" if the per-character human match rate is ≥ 60% (the F-02 single-character baseline); limit = largest such N | It compares against a documented baseline instead of an invented number. |
| References | 5 prop-free doodle characters generated from text by a local script | No preparation is needed; the risk of an optimistic result is accepted and recorded. |
| Execution | Flag-gated `POST /api/spike/generate` for 1–5 references, matrix run locally, then one 5-character production call (human deploys) | Same pattern as F-02; it checks Worker time and memory at N = 5 before S-06 builds the retry loop. |
| Code lifecycle | Generalise the real services; S-06 builds on them | Same pattern as F-02 → S-02, with the single-character requests pinned by the existing tests. |

## Scope

**In scope:**
- `generateScene` with 1–5 named references, and `judgeScene` with a multi-character variant, plus unit tests
- the production call sites adapted with no change in behaviour
- the spike endpoint and script client for several references
- reference-generation, matrix and scoring scripts with a budget cap (default $3)
- one production proof
- `spike-results.md`

**Out of scope:**
- the scene data model, generator UI, gallery and failure message (S-06 to S-08)
- a single judge call for all characters, or a second generator
- user or production references
- a retry loop in the spike
- judge checklist tuning
- agent-run production changes

## Architecture / Approach

```
scripts (Node) --multipart: reference×N + name×N--> POST /api/spike/generate  [flag → auth → key → zod]
                                   │
       generateScene(references[1..5]) ─ one image, prompt "Image k is <name>"
       judgeScene(ref_k, image, multiCharacter) × N ─ in parallel → computeVerdict per character
                                   └─> characters[], scene.accepted = all accepted, timings, cost
```

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Multi-reference services | Generator with 1–5 named references, judge multi-character variant, tests | Accidentally changing the single-character request (pinned by existing tests) |
| 2. Spike endpoint for 1–5 characters | Per-character and scene verdicts, timings and cost; one real local 2-character call | The provider may reject or ignore extra `input_references` |
| 3. References, matrix and scoring | 5 references, 15 images, 50 human labels, `score` with the limit decision | Generated references may make the result look better than real doodles would |
| 4. Production proof and results | One 5-character call from the Worker; `spike-results.md` | Wall time and memory at N = 5 on Workers |

**Prerequisites:**
- an OpenRouter key in `.env` with ~$5 of credit;
- production account credentials for the scripts;
- the human available to label 50 rows and to deploy with the flag on and then off.

**Estimated effort:** about 2–3 sessions across 4 phases. Labelling takes about 30–45 minutes.

## Open Risks & Assumptions

- **Optimistic references.** Characters the generator drew itself may be easier for it to reproduce than hand-drawn doodles. If the decision is borderline, retest with real doodles before trusting the limit.
- **Small samples.** 5 scenes per N give a signal, not statistics. The 60% threshold sits on F-02's n = 10 baseline.
- **Unknown provider behaviour.** The provider may cap, silently drop or merge extra references. Phase 2 surfaces this on the first real call.
- **Wrong-figure judging.** The judge can evaluate the wrong figure, and the per-character labels are what reveal it. Judge agreement at N > 1 may be below 60%.
- **Cost growth.** Cost grows roughly linearly with N on the judge side, and a 5-character worst case over 3 attempts is the number S-06 must accept.

## Success Criteria (Summary)

- The limit for S-06 is decided on labelled evidence (the largest N with ≥ 60% per-character match rate), and Open Roadmap Questions 1 and 2 have answers.
- A 5-character attempt is proven to run from the production Worker, with its cost and wall time known.
- S-06 can reuse the generalised `generateScene` / `judgeScene`, and today's single-character scenes behave exactly as before.
