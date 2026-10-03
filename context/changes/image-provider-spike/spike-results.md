# Spike results: image provider and judge (F-02)

> Status: **draft** — production proof recorded (Phase 3). Bake-off, generator choice and judge agreement are filled in by Phase 4.

## Chosen generator and judge

- Generator: _pending Phase 4 bake-off_ — candidates `google/gemini-3.1-flash-image` (current default) and `openai/gpt-image-2.5-flare`.
- Judge: `anthropic/claude-haiku-4.5`.
- Access: both through OpenRouter (`POST /api/v1/images`, `POST /api/v1/chat/completions`), behind `generateScene()` / `judgeScene()` in `src/lib/services/ai/`.

## Production proof (Phase 3)

One generate + one judge call from the deployed Worker (`https://doodle-fam.michalkutyla.workers.dev`), 2026-10-03, via `npm run spike`.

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

Memory headroom: the largest single request holds a 43 KB reference and a ~1.4 MB image (≈1.8 MB as base64), each in a couple of copies. That is well under the Workers 128 MB limit.

### Local dev runs (same code path)

| Run                      | Wall / total    | Cost      | Image bytes | Note          |
| ------------------------ | --------------- | --------- | ----------- | ------------- |
| curl, Phase 2            | – / 26.4 s      | $0.072441 | 1,440,438   | colour prompt |
| `npm run spike`, Phase 3 | 20.5 s / 19.4 s | $0.072506 | 1,473,139   | colour prompt |

Cost is stable across runs: ≈ $0.0678 to generate (matches Gemini's per-image price) + ≈ $0.0047 to judge.

**Cost source:** `usage.cost` from the OpenRouter response. OpenRouter documents `usage.cost` on the images endpoint, and the value matches the list price. Not proven by a log; the generation-lookup fallback in `openrouter.ts` was never needed as far as the outputs show.

## Cost per attempt and worst case

- One attempt (generate + judge): **≈ $0.0725**.
- Worst case, 3 attempts (S-03 retry budget): **≈ $0.22** per delivered scene. Input to roadmap Open Question 3.
- To be compared with `openai/gpt-image-2.5-flare` in the bake-off.

## Bake-off

_Pending Phase 4 (`node scripts/bakeoff.mjs score`)._

## Judge observations so far

- **Proportions false accept.** The generator lengthened the arms and legs relative to the head, and the judge answered `proportions: match` every time. Once its own evidence even said "elongated body structure", and once "proportional limbs".
- **Colour false accept.** With the old prompt ("flat colours") the output was coloured while the reference is black-and-white; the judge still said `outfit: match` and `skin: match`.
- **Verdict rule.** `proportions` is a _minor_ feature, so even a correct `mismatch` would not reject on its own. For doodle characters, proportions may deserve to be critical. Decide in S-03 after the bake-off.
- Candidate fixes to try in the bake-off: a more specific `proportions` description (head-to-body ratio, limb length relative to the head, compared against the reference) and a sharper generator prompt on proportions.

## Prompt changes during the spike

- `input_references` items must be `{ type: "image_url", image_url: { url } }` objects; bare data-URL strings are rejected with 400.
- Default style changed from "flat colours" to black-and-white diary-comic line art ("black ink lines on white paper, no colour fills and no shading"); the production proof above used the new prompt.

## Direct Gemini adapter (character slot)

_Pending Phase 4._

## Rate limits observed

None hit so far (4 calls).

## Gotchas for S-02

- Astro's `security.checkOrigin` rejects multipart POSTs without a matching `Origin` header with 403. Browser forms send it; scripts and curl must set it.
- An empty `OPENROUTER_API_KEY=` in env counts as missing (the route returns 503).

## Risks carried into S-02

_To be completed after Phase 4._
