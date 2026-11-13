# Drawing Look (S-09) — Plan Brief

> Full plan: `context/changes/drawing-look/plan.md`

## What & Why

FR-005 asks for every page to have one consistent look: brighter, more cheerful, and reminiscent of drawing. Today the app still wears the 10x Astro Starter's dark "cosmic" theme. This change replaces it with a light "sketchbook paper" look.

## Starting Point

The dark theme is hardcoded per file (`bg-cosmic`, `white/10`, `purple-300`, blue→purple gradient headings) across 18 files. The shadcn tokens in `global.css` are default grayscale and mostly unused. Only `Button` is shared; cards, links, alerts and inputs are copy-pasted.

## Desired End State

All pages sit on warm paper with ink text, crayon accents, sketchy hand-drawn card borders with marker shadows, and handwritten headings. Styling comes only from tokens plus a few shared primitives, no cosmic classes remain, and all existing checks and E2E specs stay green.

## Key Decisions Made

| Decision           | Choice                                       | Why (1 sentence)                                                              |
| ------------------ | -------------------------------------------- | ----------------------------------------------------------------------------- |
| Visual direction   | Sketchbook paper                             | Reads directly as "drawing" and frames generated doodles like sketchbook pages. |
| Fonts              | Self-hosted hand font for headings only      | Drawing vibe while forms, prompts and errors stay legible.                    |
| Component scope    | Tokens + few primitives (Card, TextLink, Alert, inputClass, PageShell) | One source of truth; keeps S-06/S-07 page diffs small.                |
| Dark mode          | Light only; drop `.dark` tokens              | FR-005 says "brighter"; halves token and QA work.                             |
| Verification       | Checks + grep gate + manual screenshot pass  | Cheap regression net; no flaky visual baselines while S-06/S-07 churn pages.  |
| Primitive form     | React components in `src/components/ui/`     | Astro renders them statically, so pages and hydrated forms share one implementation. |

## Scope

**In scope:** tokens, heading font, sketch utilities, Button restyle, shared primitives, migration of all pages and components, DoodleFam branding on the landing page and title, removal of cosmic leftovers.

**Out of scope:** dark mode, screenshot baselines, a full shadcn migration, mobile work (FR-006 parked), copy/route/data/API changes, multi-character UI (S-06).

## Architecture / Approach

Contract first, pixels second: `global.css` tokens + `@utility` (`bg-paper`, `sketch-border`, `marker-shadow`) → primitives in `src/components/ui/` + `PageShell.astro` → pages swap hand-written markup for primitives → delete leftovers and enforce with a grep gate.

## Phases at a Glance

| Phase                              | What it delivers                                       | Key risk                                            |
| ---------------------------------- | ------------------------------------------------------ | --------------------------------------------------- |
| 1. Design foundation               | Tokens, font, utilities, Button, primitives            | Crayon colors failing contrast as text              |
| 2. Shell, landing & auth           | Frame, DoodleFam landing, dashboard, auth pages/forms  | Accidentally changing labels/headings tests rely on |
| 3. Characters, scenes & gallery    | Domain pages + CharacterForm, SceneGenerator           | Merge friction with S-06/S-07 on the same files     |
| 4. Cleanup & verification          | No cosmic leftovers, all checks + screenshot review    | Stray hardcoded classes slipping through            |

**Prerequisites:** none (S-09 is independent of F-03); local Supabase + E2E env for Phases 3–4.
**Estimated effort:** ~1–2 sessions across 4 phases.

## Open Risks & Assumptions

- S-06/S-07 run in parallel and touch `scenes.astro`, `gallery.astro`, `SceneGenerator.tsx`; whichever lands second rebases (Open Roadmap Question 4).
- "Cheerful" is subjective; acceptance is the manual screenshot review.

## Success Criteria (Summary)

- Every page shows the same bright, drawing-like look; no dark starter styling is left.
- All existing flows (auth, characters, scenes, gallery) work unchanged, and lint, typecheck, build, vitest and E2E are green.
