# Test Plan

> Phased test rollout for this project. Strategy is frozen at the top
> (§1–§5); cookbook patterns at the bottom (§6) fill in as phases ship.
> Read before writing any new test.
>
> Refresh: re-run `/10x-test-plan --refresh` when stale (see §8).
>
> Last updated: 2026-10-12

## 1. Strategy

Tests follow three non-negotiable principles for this project:

1. **Cost × signal.** The cheapest test that gives a real signal for the
   risk wins. Do not promote to e2e because e2e "feels safer." Do not put a
   vision model on top of a deterministic check that already catches
   the regression.
2. **User concerns are first-class evidence.** Risks anchored in "the
   team is worried about X, and the failure would surface somewhere in
   <area>" carry the same weight as PRD lines or hot-spot data.
3. **Risks are scenarios, not code locations.** This plan documents *what
   could fail* and *why we believe it's likely* — drawn from documents,
   interview, and codebase *signal* (churn, structure, test base). It does
   NOT claim to know which line owns the failure. That knowledge is
   produced by `/10x-research` during each rollout phase. If the plan and
   research disagree about where the failure lives, research is the
   ground truth.

Project-specific rule: no test on any CI path calls a live AI provider.
OpenRouter is stubbed at the network edge; live-model evaluation runs only
on demand, with a capped budget (see Risk #3).

Hot-spot scope used for likelihood weighting: `src/`, `supabase/`,
`scripts/`, `tests/` (excluding `dist/`, `node_modules/`, `context/`,
`docs/`). 52 commits in the 30 days before 2026-10-12.

## 2. Risk Map

The top failure scenarios this project must protect against, ordered by
risk = impact × likelihood. Risks are failure scenarios in user / business
terms, not test names. The Source column cites the *evidence that surfaced
this risk* — never a specific file as "where the failure lives" (that is
research's job, see §1 principle #3).

| # | Risk (failure scenario) | Impact | Likelihood | Source (evidence — not anchor) |
|---|-------------------------|--------|------------|--------------------------------|
| 1 | A scene request through the real API route exceeds the per-request attempt budget (3) or the per-user daily budget (60 / rolling 24 h) and keeps calling OpenRouter — uncapped spend. | High | High | interview Q1, Q4; PRD §Guardrails (cost); archive judge-verified-scene/plan.md §Desired End State; hot-spot dir `src/pages/api` (8 file-changes/30d) |
| 2 | Every attempt is rejected by the judge, yet the user still receives an image (or a `scenes` record is saved) instead of the "no matching result" message. | High | High | interview Q2 (already happened); PRD US-01 Acceptance Criteria #3; PRD §Business Logic |
| 3 | A change to the judge prompt, checklist, or accept/reject rules makes the judge reject correct matches for the wrong reason (burning every attempt) or accept a wrong-looking character. | High | High | interview Q1, Q2, Q3, Q4; PRD FR-007 (Socrates note on judge reliability); archive judge-verified-scene/plan.md §What We're NOT Doing (judge tuning = accepted risk); hot-spot dir `src/lib/services` (14 file-changes/30d, mostly `ai/`) |
| 4 | Abuse: a user bypasses the attempt budget by firing concurrent requests (beyond the accepted overshoot of ≤ N−1 attempts for N in-flight requests) or by deleting / backdating their own attempt records, getting unlimited generations. | High | Medium | interview Q1 ("unlimited number of scene generations"); roadmap S-03 Risk note (server-side enforcement); infrastructure.md pre-mortem (client-only retry cap) |
| 5 | A scene is generated with the wrong reference image — the wrong character resolved by name (case, whitespace, wildcard characters) or a character belonging to another account. | High | Medium | PRD FR-006 + Open Question 1 (name resolution); interview Q1 ("incorrectly generated scene") |
| 6 | Abuse (IDOR): a new or existing route — upcoming gallery (S-04), edit/delete (S-05), image URLs — reads or modifies another account's characters, scenes, or files. | High | Medium | PRD §Guardrails + NFR (isolation), §Access Control; roadmap S-04, S-05 (next slices) |
| 7 | The critical flow (sign in → create character → generate scene → see image) breaks in the built app although every unit test passes. | High | Medium | interview Q4; archive generate-scene-by-name/plan.md (end-to-end verified manually only); infrastructure.md pre-mortem ("locally everything worked") |

Observability, not tests: closed-tab generations that keep incurring cost
(roadmap Open Question 2, accepted risk in S-02/S-03) and Worker memory
limits with several image buffers (infrastructure.md risk register) are
High-impact environment failures — watch them with platform logs and
post-deploy manual smoke, not with tests.

### Risk Response Guidance

| Risk | What would prove protection | Must challenge | Context `/10x-research` must ground | Likely cheapest layer | Anti-pattern to avoid |
|------|-----------------------------|----------------|--------------------------------------|-----------------------|-----------------------|
| #1 | A user at the daily limit gets a 429 with `kind: daily_limit` (a provider rate limit is also 429) through the route with **zero** provider calls; one request never makes more than 3 generate calls, whatever the provider returns; other accounts' attempts and attempts older than 24 h do not count. | "The attempt-loop service test proves the route enforces the budget." | Route → service wiring; where and when attempts are counted; how to stub OpenRouter at the fetch edge in a route-level test | integration (route + local Supabase + stubbed provider) | Mocking the service inside a route test (tests the mock, not the wiring) |
| #2 | After all rejects: 422 `no_matching_result`, no `scenes` row, no stored scene file, and the page shows the failure message — not an image, including a previous scene's image left on screen. | "The service returns `no_matching_result`, so nothing leaks to the user." | Where the interview-Q2 regression lived; how route, upload, and UI handle the exhaustion outcome | integration (+ one UI assertion inside the Phase 4 e2e) | Asserting only the status code while a row/file is still written |
| #3 | Each verdict rule (critical vs. minor mismatch, not-visible features) has an expected verdict derived from the written rule spec; a labelled set of good/bad image pairs yields a match rate that is compared before and after any judge change. | "A strict JSON schema response means the verdict is right." | Rule spec and its source (S-03 plan, spike results); checklist content; cost per judge call; where labelled pairs can come from (spike bake-off) | unit (rules) + on-demand AI-native eval, budget-capped, never on CI per-PR | Expected values lifted from the verdict code (oracle problem); live model calls in CI |
| #4 | N concurrent requests at limit − 1 overshoot by at most N − 1 attempts (≤ 1 generate call per request, never 3N) — the accepted S-03 design; the user's own session cannot delete or backdate attempt records (already covered by the RLS isolation test). | "A sequential test proves the limit holds under concurrency." | Count-then-insert ordering (possible race window); RLS on the attempts table; what "attempt" means when a request aborts | integration against local Supabase | Only sequential requests; asserting the policy text instead of attempting the write; asserting "≤ limit" against a race the design accepts (fails or flakes) |
| #5 | The generator receives exactly the reference image of the character the user named — never a near-match, a wildcard match, or another account's character. | "Case-insensitive lookup is enough to identify the character." | How name resolution works end to end; what reaches the generator payload | integration (stub records the outgoing payload) | Asserting "an image was sent" without checking which one |
| #6 | Every owned table, file kind, and route has cross-account cases (other account and anonymous), including route-level access by id. | "Table RLS automatically protects every route and file URL." | Image URL issuance; delete cascade for S-05; route inputs that carry ids | extend `tests/isolation.test.ts` + route-level integration | Positive-control-only tests (owner can read) |
| #7 | One run in the built app: sign in → create character → generate scene (provider stubbed) → image visible; the exhaustion message also renders. | "Smoke checks on auth pages mean the product flow works." | How to stub OpenRouter server-side in `preview`; test-account setup against local Supabase | e2e (one Playwright spec in CI) | Live provider in e2e; growing beyond 1–2 critical-flow specs |

## 3. Phased Rollout

Each row is a discrete rollout phase that will open its own change folder
via `/10x-new`. Status moves left-to-right through the values below; the
orchestrator updates Status as artifacts appear on disk.

| # | Phase name | Goal (one line) | Risks covered | Test types | Status | Change folder |
|---|------------|-----------------|---------------|------------|--------|---------------|
| 1 | Route cost and outcome guards | Prove through the real route that the attempt budgets cannot be exceeded (also concurrently) and that exhaustion never returns or saves an image | #1, #2, #4 | integration (route + local Supabase + stubbed provider) | planned | context/changes/testing-route-cost-guards/ |
| 2 | Judge regression harness | Prove verdict rules match their spec and give judge prompt/checklist changes a measurable before/after match rate on labelled pairs | #3 | unit + on-demand AI-native eval | not started | — |
| 3 | Character resolution and route isolation | Prove the generator gets the named character's own reference, and no route exposes another account's data | #5, #6 | integration + isolation extension | not started | — |
| 4 | Critical-flow e2e and gates wiring | Prove the built app delivers sign-in → character → scene, and lock Phases 1–3 into CI and agent hooks | #7, cross-cutting | e2e + gates (CI, agent hooks) | not started | — |

## 4. Stack

The classic test base for this project. AI-native tools (if any) carry a
`checked:` date so future readers can see which lines need re-verification.
Recommendations in this section are grounded in local manifests/configs
plus the MCP/tools actually exposed in the current session.

Test-base profile: **sparse** — vitest configured, 4 test files all in
`tests/` (RLS isolation, AI services with mocked fetch, attempt loop,
helpers); no route, middleware, UI, or e2e tests.

| Layer | Tool | Version | Notes |
|-------|------|---------|-------|
| unit + integration | Vitest | ^5.0.2 | `tests/**/*.test.ts`, node env; isolation test needs local Supabase |
| DB / RLS integration | local Supabase (`supabase` CLI) | ^2.119.0 | started in the CI smoke job; tests refuse non-local URLs |
| API mocking | stubbed `fetch` at the OpenRouter edge | n/a | existing pattern in AI service tests; route-level stub — see Phase 1 |
| smoke | `scripts/smoke.mjs` | n/a | auth flow against a running server |
| e2e | none yet — see Phase 4 | — | Playwright candidate, not installed |
| (optional) AI-native | judge eval on labelled image pairs — checked: 2026-10-12 | n/a | on demand before merging judge changes; never on per-PR CI (cost, non-determinism) |

**Stack grounding tools (current session):**
- Docs: none (no Context7 / docs MCP exposed) — Phase 2/4 research should verify Vitest/Playwright APIs from official docs via web fetch; checked: 2026-10-12
- Search: WebSearch / WebFetch (no Exa.ai) — not used during plan writing; available for Phase 4 Playwright + Astro preview setup; checked: 2026-10-12
- Runtime/browser: Claude in Chrome — manual verification aid only, not a test layer; checked: 2026-10-12
- Provider/platform: `gh` CLI (no GitHub, Supabase, or Cloudflare MCP) — CI status reading for Phase 4 gates; checked: 2026-10-12

## 5. Quality Gates

The full set of gates that must pass before a change reaches production.
"Required after §3 Phase <N>" means the gate is enforced once that rollout
phase lands; before that, the gate is `planned`.

| Gate | Where | Required? | Catches |
|------|-------|-----------|---------|
| lint + `astro check` + build | local + CI | required (wired) | syntactic / type drift |
| unit + RLS isolation (`npm test`) | CI smoke job | required (wired) | verdict/loop logic, cross-account leaks at table level |
| route-level integration | CI smoke job | required after §3 Phase 1 | budget bypass, exhaustion leaks |
| judge eval on labelled pairs | local, on demand | required before merging judge prompt/checklist/rule changes, after §3 Phase 2 | judge quality regressions |
| e2e on critical flow | CI on PR | required after §3 Phase 4 | broken sign-in → character → scene path |
| agent hooks (per-edit lint, end-of-turn typecheck + tests) | local (agent loop) | recommended after §3 Phase 4 | regressions at edit time |
| post-deploy manual smoke | after `wrangler deploy` | optional | environment-only failures (memory, subrequest limits) |

## 6. Cookbook Patterns

How to add new tests in this project. Each sub-section is filled in once
the relevant rollout phase ships; before that, the sub-section reads
"TBD — see §3 Phase <N>."

### 6.1 Adding a unit test

- TBD — see §3 Phase 2 (verdict rules with spec-derived expected values).
- Existing reference until then: `tests/ai-services.test.ts`.

### 6.2 Adding a route-level integration test

- Reference: `tests/scenes-route.test.ts`, harness in `tests/support/route-harness.ts` (shipped in §3 Phase 1).
- Import the route's real exported handler (e.g. `POST` from `src/pages/api/scenes/index.ts`) and call it through `callScenesRoute`. `vitest.config.ts` resolves `@/` and aliases `astro:env/server` to `tests/support/astro-env-server.ts`. The middleware does not run, so the harness sets `locals.user`.
- Sessions are real: `createAccount` signs up through an `@supabase/ssr` client with an in-memory cookie jar and sends it as the `Cookie` header, so `src/lib/supabase.ts` runs unmodified and RLS applies. Never mock `@/lib/services/*`; mocking `@/lib/supabase` is a last resort.
- Use fresh accounts per test: attempt rows cannot be deleted, so shared accounts leak state into the daily count. Seed fixtures through the user's own session (`createCharacter`, `seedAttempts(account, n, createdAt?)`); no service role.
- Stub only the provider: `stubOpenRouter({ generate, judge, generateDelayMs })` answers `https://openrouter.ai/` URLs, forwards everything else to the real `fetch`, and fails the test on any other OpenRouter URL. Call it inside the test, not in `beforeAll`. Count generate calls by endpoint (`generateCalls`), not total fetches.
- Before any "nothing was written" assertion, keep a positive control in the same file that proves the read-backs (`countScenes`, `listSceneFiles`, `listAttempts`) do see a saved row and file.
- Assert `error.kind`, not the status alone. A 429 can be `daily_limit` or the provider's `rate_limit`.
- For concurrency, fire real parallel requests (`Promise.all`) and assert a bound that holds in every interleaving. Never assert a strict limit that the design accepts can be exceeded.
- Prove each new test with a deliberate break in production code; it must go red, then restore it.

### 6.3 Adding cross-account isolation cases

- Existing rule (AGENTS.md): every new owned table or file kind gets cases in `tests/isolation.test.ts`.
- Route-level pattern: TBD — see §3 Phase 3 (access by id from another account).

### 6.4 Evaluating a judge change

- TBD — see §3 Phase 2 (labelled pair set, match-rate comparison, budget cap).

### 6.5 Adding an e2e test

- TBD — see §3 Phase 4 (critical flow with server-side provider stub).

### 6.6 Per-rollout-phase notes

(Appended after each phase lands.)

- **Phase 1 — Route cost and outcome guards** (2026-10-14, change `testing-route-cost-guards`): route-level integration tests for `POST /api/scenes` cover the daily limit (at limit, limit − 2, other account, outside the 24 h window), the per-request cap (all rejects, upstream 500, provider 429), exhaustion (no `scene` key, no row, no file) and concurrency. The concurrency test asserts the **accepted** overshoot bound (limit ≤ rows ≤ limit − 1 + N), not "≤ limit"; an atomic cap would be a separate product change. Deliberate-break checks went red for the `>=`→`>` cap mutation, saving the last rejected candidate, and a round-1-only cap check. In every concurrency run, all N requests overshot (64 rows), so the lower part of the bound is derived, not observed. `SceneGenerator` now clears the previous scene on submit; its automated assertion is owed by §3 Phase 4 (e2e). Delete/backdate tampering stays covered by the RLS isolation test.

## 7. What We Deliberately Don't Test

Exclusions agreed during the rollout (Phase 2 interview, Q5). Future
contributors should respect these unless the underlying assumption changes.

- **Spike route `/api/spike/generate`** — disabled in production by flag; throwaway surface. Re-evaluate if it is ever enabled in production or reused by a product route. (Source: Phase 2 interview Q5.)
- **Live generation quality** — image output is non-deterministic; tests target the reference sent and the judge, not the generator's pixels. Re-evaluate if a deterministic provider mode appears. (Source: challenger pass.)

## 8. Freshness Ledger

- Strategy (§1–§5) last reviewed: 2026-10-12
- Stack versions last verified: 2026-10-12
- AI-native tool references last verified: 2026-10-12

Refresh (`/10x-test-plan --refresh`) when:

- a new top-3 risk surfaces from the roadmap or archive,
- a recommended tool's `checked:` date is older than three months,
- the project's tech stack changes (new framework, new test runner),
- §7 negative-space no longer matches what the team believes.
