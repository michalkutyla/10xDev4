# E2E test for risk #2 — judge exhaustion shows no image

> **Retroactive plan.** The work was done in a standalone `/10x-e2e #2` run on 2026-10-18, before this change
> folder existed. This plan records the contract agreed with the user during that run, so `/10x-impl-review`
> has a source of truth. Nothing here was planned in advance of the code.

## Overview

Add one browser-level test for the UI facet of `context/foundation/test-plan.md` risk #2: after every judge
attempt is rejected, the `/scenes` page shows the "no matching result" message and no image — including the
image of a previous scene that was on screen before the failed request (the `setScene(null)` fix whose
automated assertion test-plan §6.6 says is owed by an e2e).

## Current State

- Playwright E2E infrastructure from `/10x-e2e-setup` is committed (`31a1db5`): config with `webServer`,
  `setup` project + `storageState`, seed for risk #7 (sign-in leg).
- The route-level part of risk #2 (422 `no_matching_result`, no `scenes` row, no stored file) is covered by
  `tests/scenes-route.test.ts`.
- OpenRouter is called server-side (`src/lib/services/ai/openrouter.ts`), so `page.route()` cannot intercept it;
  the base URL is a hard-coded constant.
- `scene_attempts` rows cannot be deleted by their owner (no delete policy, by design) and count against a
  daily cap of 60 per rolling 24 h.

## Desired End State

- `tests/e2e/scene-exhaustion-shows-no-image.spec.ts` is green from a cold server, and goes red when
  `SceneGenerator` stops clearing the previous scene on submit.
- No live OpenRouter call happens during any E2E run.
- The test leaves no characters, scenes or files behind.

## What We're NOT Doing

- Re-testing the route-level guarantees of risk #2 (status, no row, no file) in the browser.
- The rest of risk #7 (create character → generate scene as one critical-flow spec).
- Wiring Playwright into CI (test-plan Phase 4).
- Deleting the throwaway auth user or its attempt rows (impossible without `service_role`; accepted residue).
- Any change to production behaviour when `OPENROUTER_BASE_URL` is unset.

## Phase 1: Exhaustion UI e2e with a server-side OpenRouter mock

### Changes Required

1. **Production change (approved by the user)** — optional `OPENROUTER_BASE_URL`:
   - `astro.config.mjs`: optional server secret `OPENROUTER_BASE_URL`.
   - `src/pages/api/scenes/index.ts`: read it from `astro:env/server` and pass it to `generateSceneForCharacter`.
   - `src/lib/services/scenes.ts` → `src/lib/services/ai/imageGenerator.ts` / `judge.ts` →
     `src/lib/services/ai/openrouter.ts`: thread an optional `baseUrl`, defaulting to
     `https://openrouter.ai/api/v1` (also for the cost lookup).
   - `tests/support/astro-env-server.ts`: export it as `undefined` so route tests keep stubbing the real URL.
2. **Local OpenRouter mock** — `tests/e2e/mocks/openrouter-mock.mjs` (`node:http`, no deps): `GET` → 200;
   `POST /images` → a schema-valid PNG (a distinct "reject" PNG when the prompt carries `[e2e:judge-rejects]`);
   `POST /chat/completions` → a strict-schema checklist (critical `hair` mismatch for the reject PNG); else 503.
3. **Point only the E2E build at the mock** — `tests/e2e/mocks/point-build-at-mock.mjs` appends
   `OPENROUTER_BASE_URL` and a dummy `OPENROUTER_API_KEY` to `dist/server/.dev.vars` between build and preview
   (Cloudflare preview reads that file, not the process env).
4. **Config** — `playwright.config.ts`: `webServer` becomes an array with the mock entry first; the app entry's
   command gains only the prep step. The app entry otherwise stays as `/10x-e2e-setup` wrote it.
5. **Fresh account per test (user's choice)** — `tests/e2e/support/fresh-account.ts`: sign up and create the
   character through the app's own routes (`page.request`, with an `Origin` header); cleanup deletes scenes,
   characters and their files through the user's own session (anon key + RLS), every call asserted, with a
   read-back that must find nothing left.
6. **Spec** — `tests/e2e/scene-exhaustion-shows-no-image.spec.ts`: opts out of the saved session; generates an
   accepted scene (image visible), then a rejected one; asserts the exhaustion message is visible, the previous
   image is hidden, and no image carrying the test's token exists.

### Success Criteria

#### Automated

- `npx playwright test tests/e2e/scene-exhaustion-shows-no-image.spec.ts` green from a cold server.
- Deliberate break (remove `setScene(null)` in `SceneGenerator` submit) turns the spec red on the
  previous-image assertion; break reverted.
- No residue: 0 characters, scenes and files for the test's accounts after a green and after a red run.
- `npm test`, `npm run lint`, `npx astro check` pass.

#### Manual

- User reviews the production diff (optional `OPENROUTER_BASE_URL`) and the config change.

## References

- `context/foundation/test-plan.md` — risk #2, §6.6 Phase 1 note (UI assertion owed by e2e)
- `context/foundation/test-stack.md` — `## E2E`
- `tests/e2e/seed.spec.ts`
- `.claude/skills/10x-e2e/references/mocking-external-apis.md`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Exhaustion UI e2e with a server-side OpenRouter mock

#### Automated

- [x] 1.1 Optional OPENROUTER_BASE_URL threaded to the OpenRouter client — 81bdf39
- [x] 1.2 Local OpenRouter mock and build prep step wired into playwright.config.ts — 81bdf39
- [x] 1.3 Fresh-account helper with asserted cleanup — 81bdf39
- [x] 1.4 Exhaustion spec green from a cold server — 81bdf39
- [x] 1.5 Deliberate break turns the spec red; no residue after green and red runs — 81bdf39

#### Manual

- [ ] 1.6 User reviews the production diff and the config change
