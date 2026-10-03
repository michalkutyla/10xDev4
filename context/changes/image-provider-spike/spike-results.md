# Spike results: image provider and judge (F-02)

> Status: **final**. Production proof on 2026-10-03 (Phase 3), plus a bake-off of 10 scenes × 2 generators with hand labels (Phase 4).

## Chosen generator and judge

- **Generator: `openai/gpt-image-2.5-flare`** (via OpenRouter `POST /api/v1/images`, `quality: "medium"`, 1:1).
  - Character consistency was as good as Gemini's or better: human match rate 6/10 vs 5/10. With n = 10 that gap is noise, so call it a tie.
  - It is **~3× cheaper per attempt**: $0.0230 vs $0.0725, generate plus judge. That difference is decisive.
  - Latency is about the same: p50 11.6 s vs 10.8 s; max 13.9 s vs 12.0 s.
  - Code still defaults to `google/gemini-3.1-flash-image` (`DEFAULT_GENERATOR_MODEL`). S-02 should switch the default.
- **Judge: `anthropic/claude-haiku-4.5`** (via OpenRouter `POST /api/v1/chat/completions`, strict `json_schema`) — **kept for now, but not good enough as is** (see "Judge agreement"). S-03 must change the checklist before relying on it, and should compare a stronger judge.
- Access: both models go through OpenRouter, behind `generateScene()` / `judgeScene()` / `computeVerdict()` in `src/lib/services/ai/`.

## Production proof (Phase 3)

One generate + one judge call from the deployed Worker (`https://doodle-fam.michalkutyla.workers.dev`), 2026-10-03, via `npm run spike`. Generator was Gemini, the default at the time.

| Metric                | Value                                                                         |
| --------------------- | ----------------------------------------------------------------------------- |
| Models                | generator `google/gemini-3.1-flash-image`, judge `anthropic/claude-haiku-4.5` |
| HTTP status / verdict | 200 / accepted                                                                |
| Client wall time      | 18.6 s (`wallMs=18642`)                                                       |
| Server total          | 18.2 s (generate 10.6 s, judge 7.6 s)                                         |
| Cost per attempt      | **$0.0725** (generate $0.067798 + judge $0.004672)                            |
| Reference size        | 43,517 B (JPEG)                                                               |
| Generated image size  | 1,355,857 B (PNG, 1K, 1:1)                                                    |
| Response base64       | 1,807,812 chars                                                               |
| `wrangler tail`       | no memory, CPU or limit errors                                                |
| Flag off afterwards   | `SPIKE_ENABLED=false` → endpoint returns 404                                  |

Memory headroom: the largest single request holds a 43 KB reference and a ~1.4 MB image (≈1.8 MB as base64), each in a couple of copies. That is well under the Workers 128 MB limit. Only Gemini ran in production; gpt-image images are expected to be of similar size (not measured in production).

### Local dev runs (same code path)

| Run                      | Wall / total    | Cost      | Image bytes | Note          |
| ------------------------ | --------------- | --------- | ----------- | ------------- |
| curl, Phase 2            | – / 26.4 s      | $0.072441 | 1,440,438   | colour prompt |
| `npm run spike`, Phase 3 | 20.5 s / 19.4 s | $0.072506 | 1,473,139   | colour prompt |

**Cost source:** `usage.cost` from the OpenRouter response. OpenRouter documents `usage.cost` on the images endpoint, and the values match list prices (Gemini ≈ $0.0678/image). Not proven by a log, but no call returned a null cost, so the generation-lookup fallback in `openrouter.ts` was either never used or always succeeded.

## Bake-off (Phase 4)

Setup: one reference (`leon.jpeg`, a black-and-white doodle of a character holding a duck toy) and 10 scene prompts (`scripts/bakeoff-prompts.json`). Both generators ran against local dev with the black-and-white line-art prompt, and the results were hand-labelled `match`/`mismatch`. Run: 20/20 rows, 0 errors, total spend ≈ $0.96 (budget $5).

Output of `node scripts/bakeoff.mjs score`:

| Model                           | Labelled | Human match rate | Judge false accepts | Judge false rejects | Mean cost / attempt | p50 generate | Max generate |
| ------------------------------- | -------- | ---------------- | ------------------- | ------------------- | ------------------- | ------------ | ------------ |
| `google/gemini-3.1-flash-image` | 10       | 50% (5/10)       | 3                   | 2                   | $0.0725             | 10.8 s       | 12.0 s       |
| `openai/gpt-image-2.5-flare`    | 10       | 60% (6/10)       | 2                   | 1                   | $0.0230             | 11.6 s       | 13.9 s       |

Per-scene labels (human / judge; ✗ = judge disagrees with the human):

| Prompt                   | Gemini (human / judge) | gpt-image (human / judge) |
| ------------------------ | ---------------------- | ------------------------- |
| 01 full body, locker     | match / accept         | mismatch / accept ✗       |
| 02 diary on floor        | match / accept         | match / accept            |
| 03 running for bus       | mismatch / accept ✗    | match / accept            |
| 04 walking dog           | match / reject ✗       | match / accept            |
| 05 cookie jar, from back | mismatch / reject      | match / accept            |
| 06 close-up, F grade     | mismatch / reject      | mismatch / reject         |
| 07 full body, library    | mismatch / accept ✗    | mismatch / reject         |
| 08 cafeteria             | mismatch / accept ✗    | match / reject ✗          |
| 09 couch, video game     | match / reject ✗       | mismatch / accept ✗       |
| 10 snowman               | match / accept         | match / accept            |

## Cost per attempt and worst case

Input to roadmap Open Question 3:

| Generator     | 1 attempt | Worst case, 3 attempts (S-03 retry budget) |
| ------------- | --------- | ------------------------------------------ |
| gpt-image (✓) | ≈ $0.023  | **≈ $0.069**                               |
| Gemini        | ≈ $0.0725 | ≈ $0.22                                    |

The judge costs ≈ $0.0047 per attempt with either generator. With gpt-image that is ~20% of an attempt, so a stronger (pricier) judge changes the total noticeably more than it would with Gemini.

## Judge agreement

Overall the judge agrees with the human in **12/20 (60%)**: 5 false accepts and 3 false rejects. Of the 13 images the judge accepted, **5 were human mismatches (38%)**. Those are exactly the images a user would be shown in S-03, so the judge **cannot be trusted as is**.

Error patterns visible in the CSV:

1. **Held props treated as "accessories" (the main cause of false rejects).** All 3 false rejects (Gemini 04, 09; gpt 08) cite `accessories`: the reference character holds a duck toy, and the candidate holds a scene prop (dog leash, game controller, tray) or nothing. The two correct Gemini rejects (05, 06) were also rejected only for this reason, so they were right by accident. The judge equates "what the character holds" with a signature accessory.
2. **False accepts with no stated reason.** Gemini 03, 07 and 08 and gpt 09 were accepted with every feature `match`/`not_visible`, while the human saw a different character. Gemini 07 is a full-body scene, consistent with the proportions drift seen in Phases 2–3, where the judge said `proportions: match` even when its evidence described an elongated body. The human labels carry no reasons, so the cause of each false accept is not recorded.
3. **Expression read as an eyes mismatch.** gpt 01 lists `eyes: … angry/furrowed eyes with a different expression`, although the instruction says to ignore expression. A single minor mismatch does not reject, so the judge accepted it; the human labelled it a mismatch.
4. **Colour blindness (Phase 2–3).** With the old "flat colours" prompt, coloured outputs of a black-and-white reference passed `outfit`/`skin` as `match`.

### Verdict-rule and judge changes suggested for S-03

- **Redefine `accessories`** as items _worn_ as part of the character's identity (glasses, hat, jewellery, scarf, badge). Explicitly ignore any objects the character holds or interacts with because of the scene.
- **Use prop-free references.** S-01 should ask for (or at least recommend) a reference showing the character alone, with no held objects. This removes the main source of false rejects.
- **`eyes`:** compare shape, size and colour only; tell the judge that expression (furrowed, wide, closed) is not a mismatch.
- **`proportions`:** describe it as the head-to-body ratio and limb length relative to the head, compared against the reference, and consider making it **critical** for doodle characters.
- **Colour/rendering:** add a check (or make it part of `outfit`/`skin`) for whether the candidate keeps the reference's colouring (black-and-white vs coloured).
- **Compare a stronger judge** (e.g. `anthropic/claude-sonnet-5.5`, which also supports structured outputs on OpenRouter) on these same 20 labelled images before S-03 ships. The labelled CSV is now a small regression set for the judge.
- Re-score after the changes. Target: no false accepts on this set, with false rejects acceptable up to the retry budget.

## Prompt changes during the spike

- `input_references` items must be `{ type: "image_url", image_url: { url } }` objects; bare data-URL strings are rejected with 400.
- Default style changed from "flat colours" to black-and-white diary-comic line art ("black ink lines on white paper, no colour fills and no shading"). The production proof and the bake-off used the new prompt.

## Direct Gemini adapter (character slot)

**Not worth a follow-up now.** Through OpenRouter's generic `input_references`, Gemini was no more consistent than gpt-image and costs ~3× more. A direct Gemini adapter with its character slot could improve Gemini's consistency, but it would add a second provider integration for a model we are not choosing. Revisit only if gpt-image consistency proves insufficient in S-02/S-03.

## Rate limits observed

None. 24 calls in total (4 spike calls plus 20 sequential bake-off calls) returned 0 `rate_limit` errors and 0 errors of any kind.

## Gotchas for S-02

- Astro's `security.checkOrigin` rejects multipart POSTs without a matching `Origin` header with 403. Browser forms send it; scripts and curl must set it.
- An empty `OPENROUTER_API_KEY=` in env counts as missing (the route returns 503).
- Switch `DEFAULT_GENERATOR_MODEL` to `openai/gpt-image-2.5-flare`. `scripts/bakeoff.mjs` keeps its own copy of `GENERATOR_MODELS` and must be kept in sync.

## Risks carried into S-02

- **Judge reliability is the biggest risk.** 38% of the judge's accepts were human mismatches. Without the changes above, S-03's "only judge-accepted images" promise does not hold.
- **Consistency ceiling.** Even the chosen generator matched the character in only 6/10 scenes. With a perfect judge and 3 attempts, P(at least one match) ≈ 1 − 0.4³ ≈ 94%; with the current judge, it is lower in practice.
- **Small sample.** One reference and 10 scenes per model. The generator choice rests mostly on cost, not on a significant quality gap.
- **gpt-image not proven in production.** Only Gemini ran on the Worker. gpt-image goes through the same code path, but its sizes and latency on Workers should be checked on S-02's first deploy.
- **Single-vendor routing.** Both models depend on OpenRouter availability and pricing (no markup today; a 5.5% card top-up fee).
