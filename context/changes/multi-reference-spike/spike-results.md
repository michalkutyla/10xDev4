# Spike results: multi-reference generation (F-03)

> Status: **final**. Matrix done on 2026-12-24 (Phase 3). Production proof on 2026-12-25 (Phase 4). The human accepted the limit decision and the S-06 recommendation on 2026-12-25.

Setup: generator `openai/gpt-image-2.5-flare` (`quality: "medium"`, 1:1), judge `anthropic/claude-haiku-4.5`, one judge call per character, all in parallel. Code path: `POST /api/spike/generate` → `generateScene({ references })` + N × `judgeScene({ multiCharacter })`.

## Production proof

One call with 5 references from the deployed Worker (`https://doodle-fam.michalkutyla.workers.dev`), via `npm run spike`.

| Metric                | Value                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Date                  | 2026-12-25                                                                                                                    |
| Models                | generator `openai/gpt-image-2.5-flare`, judge `anthropic/claude-haiku-4.5`                                                    |
| Prompt                | "Max, Lena, Tim, Zoe and Grandpa pose together for a family photo in front of their house"                                    |
| HTTP status           | 200                                                                                                                           |
| Per-character verdict | Max, Lena, Tim, Zoe, Grandpa: all accepted (judge 6.5–10.5 s each, ≈ $0.0055–0.0058 each)                                     |
| Scene verdict         | accepted (5 characters)                                                                                                       |
| Client wall time      | 32.5 s (`wallMs=32549`)                                                                                                       |
| Server timings        | total 28.6 s = generate 18.1 s + judges wall 10.5 s                                                                           |
| Cost per attempt      | **$0.0833** (generate $0.05513 + judges $0.028175), the same as the local N = 5 mean                                          |
| Reference sizes       | 886,233 / 871,180 / 842,521 / 808,190 / 929,744 B (PNG, ≈ 4.3 MB total)                                                       |
| Generated image size  | 1,612,233 B (PNG, 1:1); response base64 2,149,644 chars                                                                       |
| `wrangler tail`       | `POST /api/spike/generate - Ok` (16:26:40). No memory, CPU or limit errors. See the note below about earlier sign-in warnings |
| Flag off afterwards   | `SPIKE_ENABLED=false` → production endpoint returns 404 (checked 2026-12-25)                                                  |

Human look at the image (`tmp/spike/spike-2026-12-25T15-27-09-178Z.png`): all 5 characters are present and recognisable, and Tim is child-sized this time. Tim's high-top sneakers were drawn as lace-up boots like Max's and Zoe's. The judge reported this as `accessories: match` ("laced boots/sneakers"), which is another small case of features copied from other characters being let through.

`wrangler tail` note: between 16:18 and 16:19, before the call, several sign-in attempts logged `AuthRetryableFetchError` with status 530. The Worker could not reach Supabase Auth, the sign-in page showed `error=<none>`, and an `Invalid login credentials` followed. From 16:26 sign-in worked. This has nothing to do with multi-reference generation, but it is a production reliability signal: sign-in errors are shown to the user as `<none>`. It belongs in the observability backlog, not in S-06.

Memory headroom: the largest request holds ≈ 4.3 MB of references plus a ≈ 1.6 MB image (≈ 2.1 MB as base64), each in a couple of copies. That is well under the Workers 128 MB limit, but about 3× the F-02 single-reference payload. S-06 should keep the 4 MB-per-reference cap or downscale references.

### Local dev runs (same code path)

| Run                                    | N   | Wall / total    | Cost      | Image bytes | Result                                                                                               |
| -------------------------------------- | --- | --------------- | --------- | ----------- | ---------------------------------------------------------------------------------------------------- |
| `npm run spike`, Phase 2 (Leon, Susan) | 2   | 25.9 s / 25.8 s | $0.031403 | 1,362,362   | 200, both accepted. Human: Susan's glasses copied under Leon's nose, and the judge still accepted it |

## Matrix

Run on 2026-12-24 against local dev: 5 generated, prop-free references (`scripts/multiref-characters.json`: Max, Lena, Tim, Zoe, Grandpa), 5 scene prompts (`scripts/multiref-prompts.json`), N ∈ {2, 3, 5} using the first N characters. 15/15 images, 0 errors. Total spend ≈ $0.97: $0.07 for the references and $0.90 for the matrix, against a $3 budget. Labels were set by hand, one per character per image (50 rows).

`node scripts/multiref-bakeoff.mjs score`:

| N   | images | human match rate | ≥ 60% | judge agreement | judge false accepts | judge false rejects | all-match scenes | mean cost / attempt | p50 / max wall  |
| --- | ------ | ---------------- | ----- | --------------- | ------------------- | ------------------- | ---------------- | ------------------- | --------------- |
| 2   | 5      | 100% (10/10)     | yes   | 100% (10/10)    | 0                   | 0                   | 100% (5/5)       | $0.0416             | 29.5 s / 32.8 s |
| 3   | 5      | 93% (14/15)      | yes   | 93% (14/15)     | 1                   | 0                   | 80% (4/5)        | $0.0555             | 32.0 s / 34.5 s |
| 5   | 5      | 92% (23/25)      | yes   | 92% (23/25)     | 2                   | 0                   | 60% (3/5)        | $0.0833             | 37.8 s / 40.5 s |

Wall time is generate plus the slowest judge.

Per-scene labels (✓/✗ = human match/mismatch, A/R = judge accept/reject):

| Scene           | N = 2           | N = 3                       | N = 5                                           |
| --------------- | --------------- | --------------------------- | ----------------------------------------------- |
| 01 family photo | Max ✓A, Lena ✓A | Max ✓A, Lena ✓A, Tim ✓A     | Max ✓A, Lena ✓A, **Tim ✗A**, Zoe ✓A, Grandpa ✓A |
| 02 picnic       | Max ✓A, Lena ✓A | Max ✓A, Lena ✓A, Tim ✓A     | Max ✓A, Lena ✓A, **Tim ✗A**, Zoe ✓A, Grandpa ✓A |
| 03 beach        | Max ✓A, Lena ✓A | Max ✓A, Lena ✓A, Tim ✓A     | all ✓A                                          |
| 04 couch        | Max ✓A, Lena ✓A | Max ✓A, Lena ✓A, **Tim ✗A** | all ✓A                                          |
| 05 breakfast    | Max ✓A, Lena ✓A | Max ✓A, Lena ✓A, Tim ✓A     | all ✓A                                          |

The generator scored far better than the F-02 single-character baseline (60%). One likely reason: these references were made by the same model, in a clean, very distinct style. The plan accepted this as an optimistic-result risk. User-drawn references in S-06 may score lower.

## Limit decision

**N = 5.** The largest N with a per-character human match rate ≥ 60% is 5 (92%). The FR-001 limit of 5 characters stays. Quality does drop as N grows: the share of scenes where every character matches falls from 100% at N = 2 to 80% at N = 3 and 60% at N = 5. The retry loop has to absorb that drop (see Cost).

## Open Roadmap Questions 1 and 2

1. **Does the 5-character limit hold?** Yes, on this evidence. Per-character match is 92% at N = 5. Scene-level all-match is 60% (3/5), so at N = 5 roughly 2 scenes in 5 need a retry. n = 5 scenes per N is small, so treat these as direction, not precise rates.
2. **Does the current provider accept up to 5 references in one attempt?** Yes. `openai/gpt-image-2.5-flare` through OpenRouter `POST /images` accepted 5 `input_references` with no errors in 5/5 N = 5 calls. It kept each character recognisable and in its own outfit. Confirmed in production too: one N = 5 call from the Worker returned 200 in 32.5 s for $0.0833.

## Cost per attempt and worst case

Attempt = 1 generate + N parallel judges. Limit: `MAX_ATTEMPTS_PER_SCENE = 3`.

| N   | 1 attempt (mean) | Worst case, 3 attempts | p50 wall / attempt | Worst-case wall, 3 attempts (max) |
| --- | ---------------- | ---------------------- | ------------------ | --------------------------------- |
| 1   | ≈ $0.023 (F-02)  | ≈ $0.069               | ≈ 12 s + judge     | –                                 |
| 2   | $0.0416          | **$0.125**             | 29.5 s             | ≈ 1.6 min                         |
| 3   | $0.0555          | **$0.167**             | 32.0 s             | ≈ 1.7 min                         |
| 5   | $0.0833          | **$0.250**             | 37.8 s             | ≈ 2.0 min                         |

Cost grows roughly linearly: about +$0.014 per added character, from a larger generate input plus one more judge call. Generate time rises from ≈ 18 s at N = 2 to ≈ 22 s at N = 5. Judges-wall rises from ≈ 11 s to ≈ 15 s.

## Judge observations and multi-character failure modes

- **The judge accepted all 50 character checks.** It never rejected anything. Its 92–100% "agreement" is therefore just the human match rate. On the 3 real mismatches it accepted 3/3, so **in this run the false-accept rate on bad characters was 100%** and the true-reject rate was 0%. The "only verified images reach the user" guarantee currently rests on the generator being good, not on the judge.
- **The judge's blind spot is scale and proportion.** All 3 mismatches were Tim, the smallest character, described as a small, chubby six-year-old. In 5/01 he is drawn as tall as the adults, and his high-top sneakers became lace-up boots like Max's. The judge's `proportions` check did not catch this.
- **Feature bleed between characters.** In the Phase 2 local run, Susan's glasses were copied onto Leon's face, and the judge accepted Leon (`accessories: not_visible`).
- No wrong-figure errors were observed: the judge never accepted one character by pointing at another.

## Recommendation for S-06

- **Limit:** keep 5 characters (FR-001).
- **Judge strategy:** keep one judge call per character, run in parallel. Do not rely on it as a strict gate yet. Before or alongside S-06:
  - strengthen the multi-character instruction around relative size and proportions, and around features copied from other characters;
  - test it on the 3 known false accepts (`tmp/multiref/5/01.png`, `5/02.png`, `3/04.png`, Tim);
  - consider a stronger judge model for N ≥ 3.

  This is a judge-quality follow-up, not a blocker for the data-model work.

- **Prompt notes:** name each reference in order ("Image k is <name>"). Consider stating relative heights or ages explicitly in the generate prompt, because the child was the character that drifted.
- **Time budget:** an attempt at N = 5 takes ≈ 38–40 s, so 3 attempts take ≈ 2 min. That makes Open Roadmap Question 5 (a closed tab during generation) more pressing for S-06, and the UI needs a progress state for ≈ 2 min.
- **Cost:** worst case $0.25 per scene at N = 5. It fits the existing daily attempt limit (60 attempts ≈ $5/day at N = 5).

## Note: parallel Phase 1 on another workstation

On 2026-11-13 another workstation pushed a separate Phase 1 of this change (`2eb7d60`). It followed a different plan: a capability check script, a combined judge alongside the per-character judge, and Sonnet 5.5 as a judge option. Only that Phase 1 was done. When the branches were merged (`269af71`), the local implementation was kept, because it is complete and is what runs in production. The remote Phase 1 code was dropped. Two ideas from it may still help the S-06 judge work: a combined judge, and a stronger judge model. The remote plan's capability check found these reference limits: gpt-image up to 16, Gemini up to 14.
