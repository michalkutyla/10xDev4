# Drawing Look (S-09) Implementation Plan

## Overview

Replace the dark "cosmic" starter theme with one bright, cheerful, drawing-like look across every page (FR-005): a light "sketchbook paper" style built on theme tokens, a handwritten heading font, a few sketch utilities and a small set of shared UI primitives. Behaviour, copy used by tests, roles and routes stay unchanged.

## Current State Analysis

- The whole UI is the 10x Astro Starter dark theme, hardcoded per file: `bg-cosmic`, `bg-white/10`, `border-white/10`, `text-purple-300`, `text-blue-100/xx`, `from-blue-200 to-purple-200` gradient headings, `red-900/30` error boxes. ~20 distinct hardcoded color classes across 18 files (heaviest: `src/pages/characters/[id].astro`, `src/components/scenes/SceneGenerator.tsx`, `src/pages/gallery.astro`, `src/components/Welcome.astro`).
- `src/styles/global.css` holds the default shadcn grayscale tokens (`:root` + unused `.dark`) and the `bg-cosmic` utility; pages largely ignore the tokens.
- Only one shared component exists (`src/components/ui/button.tsx`); cards, text links, error boxes and inputs are repeated by hand (e.g. `src/components/auth/FormField.tsx:6` `inputBase`, `src/components/Topbar.astro` link classes repeated 6×).
- `src/layouts/Layout.astro:9` default title is "10x Astro Starter"; `src/components/Welcome.astro` is starter marketing copy with cosmic orbs/star field.
- `src/components/ui/LibBadge.astro` is not referenced anywhere.

## Desired End State

Every page (landing, auth, dashboard, characters, character detail, scenes, gallery) renders on a warm paper background with ink-dark text, crayon accent colors, sketchy hand-drawn card borders with offset marker shadows, and handwritten headings. All color/border/shadow decisions come from tokens in `global.css` and the shared primitives in `src/components/ui/`; no legacy cosmic classes remain in `src/`. All existing automated checks (lint, astro check, build, vitest, E2E) stay green.

### Key Discoveries:

- E2E specs rely on role/text locators (`tests/e2e/seed.spec.ts:12` heading "New scene", `tests/e2e/character-edit-delete.spec.ts:59` delete confirmation text) and have no screenshot assertions — restyle is safe as long as copy, heading levels and roles are kept.
- Astro pages can render React components statically (no `client:*` directive), so primitives written once as React components in `src/components/ui/` serve both Astro pages and hydrated React forms.
- Tailwind v4 with `@theme inline` in `global.css` — new tokens (paper, ink, crayon colors, font families) and `@utility` blocks go there; Tailwind classes merged with `cn()` per CLAUDE.md.
- S-06/S-07 will later edit `scenes.astro`, `gallery.astro`, `SceneGenerator.tsx`; moving styling into primitives keeps those future diffs small.

## What We're NOT Doing

- No dark mode (the `.dark` token block is removed).
- No Playwright `toHaveScreenshot` baselines (would churn with S-06/S-07).
- No full shadcn component migration (Card/Input/Alert from the registry) and no refactor of form logic.
- No mobile-specific work (FR-006 is parked); only a non-regression glance at ~400 px.
- No change to copy that tests rely on, routes, data, API or auth behaviour.
- No multi-character UI (S-06).

## Implementation Approach

Build the design contract first (tokens → utilities → primitives), then migrate files in two passes (shell/auth, then domain pages), then delete the leftovers and gate on a grep that no legacy classes remain. Each page migration is mostly replacing hand-written card/link/alert/input markup with the primitives and swapping hardcoded colors for token classes.

Design direction ("sketchbook paper"):
- **Palette (light only):** paper background (warm off-white), card surface (lighter paper), ink foreground (near-black blue-gray), primary = crayon coral, secondary/accent = sunny yellow and sky blue, destructive = crayon red, muted ink for secondary text, borders in ink.
- **Type:** handwritten display font for h1–h3, logo and nav (self-hosted via an `@fontsource/*` package with latin-ext so Polish characters render, e.g. Patrick Hand); system sans for body, inputs, errors.
- **Motifs:** `sketch-border` (2px ink border with an irregular `border-radius` to look hand-drawn), `marker-shadow` (hard offset shadow, no blur), `bg-paper` (subtle dotted/grid paper pattern via CSS gradients). No images.

## Critical Implementation Details

- **Contrast:** crayon accent colors must not be used as text on paper unless they meet WCAG AA (4.5:1); use them for fills/borders and keep text ink. Check primary-button text contrast.

## Phase 1: Design foundation

### Overview

Establish tokens, the heading font, sketch utilities and the shared primitives, without migrating pages yet.

### Changes Required:

#### 1. Theme tokens and utilities

**File**: `src/styles/global.css`

**Intent**: Replace grayscale shadcn tokens with the sketchbook palette, add font-family tokens and the sketch utilities; keep `bg-cosmic` for now so unmigrated pages still render until Phase 4.

**Contract**: `:root` defines the shadcn token names (`--background`, `--foreground`, `--card`, `--primary`, `--secondary`, `--accent`, `--muted(-foreground)`, `--destructive`, `--border`, `--input`, `--ring`) with the new values; `@theme inline` adds `--font-hand` / `--font-sans` and exposes them as `font-hand` / `font-sans`; new `@utility` blocks `bg-paper`, `sketch-border`, `marker-shadow`; base layer sets `body` to `bg-paper` + ink text and `h1,h2,h3` to `font-hand`.

#### 2. Heading font

**File**: `package.json`, `src/styles/global.css` (or `src/layouts/Layout.astro`)

**Intent**: Self-host one handwritten font (latin + latin-ext) so headings look hand-drawn without an external font CDN.

**Contract**: one `@fontsource/<font>` dependency, imported once globally.

#### 3. Button restyle

**File**: `src/components/ui/button.tsx`

**Intent**: Make variants look like crayon/marker buttons (sketch border, marker shadow, press-down on active) using tokens only.

**Contract**: existing `buttonVariants` variant/size names unchanged (`default`, `destructive`, `outline`, `secondary`, `ghost`, `link`); remove `dark:` variants.

#### 4. Shared primitives

**Files** (new): `src/components/ui/card.tsx`, `src/components/ui/text-link.tsx`, `src/components/ui/alert.tsx`, `src/components/ui/input.ts` (class helper), `src/components/PageShell.astro`

**Intent**: Single source for the repeated markup so every page and React form shares the look.

**Contract**:
- `Card` — `className` passthrough via `cn()`, sketch border + marker shadow + card surface; renders a `div` (or `section` via `as`).
- `TextLink` — `href`, children, `className`; ink/coral underline-on-hover style.
- `Alert` — `variant: "error" | "info"`, children; keeps text content as-is (tests match on text).
- `inputClass(error?: boolean)` — returns the input class string (paper input, ink border, ring color, error state) for `FormField`, `CharacterForm`, `SceneGenerator`.
- `PageShell.astro` — props `title`, optional `width` (`"sm" | "md" | "lg"`); wraps `Layout` + `Topbar` + centered container, replacing the per-page `bg-cosmic min-h-screen p-4 sm:p-8` wrapper.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Types pass: `npx astro sync && npx astro check`
- Build passes: `npm run build`

#### Manual Verification:

- Primitives render correctly on a temporary check (e.g. dashboard viewed in `npm run dev`) with the font loading and Polish characters (ąęłóśż) rendering in headings

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Shell, landing & auth

### Overview

Migrate the app frame and all unauthenticated/auth pages to the new look.

### Changes Required:

#### 1. Layout and frame

**Files**: `src/layouts/Layout.astro`, `src/components/Topbar.astro`, `src/components/Banner.astro`

**Intent**: Default title becomes "DoodleFam"; Topbar becomes a paper nav strip with a handwritten "DoodleFam" wordmark and `TextLink`s (same link texts and targets, sign-out stays a form POST); Banner uses `Alert`-style tokens.

**Contract**: link texts/hrefs and the sign-out form unchanged.

#### 2. Landing and dashboard

**Files**: `src/components/Welcome.astro`, `src/pages/index.astro`, `src/pages/dashboard.astro`

**Intent**: Replace starter hero (cosmic orbs, star field, "10x Astro Starter" copy) with a DoodleFam hero (short cheerful tagline, Sign in / Sign up buttons); dashboard uses `PageShell` + `Card` + `Button`.

**Contract**: landing keeps links to `/auth/signin` and `/auth/signup`; dashboard keeps its heading, "Your characters" link and sign-out form.

#### 3. Auth pages and components

**Files**: `src/pages/auth/signin.astro`, `src/pages/auth/signup.astro`, `src/pages/auth/confirm-email.astro`, `src/components/auth/FormField.tsx`, `PasswordToggle.tsx`, `ServerError.tsx`, `SubmitButton.tsx`, `SignUpForm.tsx`

**Intent**: Auth cards via `Card`, inputs via `inputClass`, errors via `Alert`/token colors, submit via `Button`.

**Contract**: labels, headings ("Sign in", level 1), field ids/names and error texts unchanged.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Types pass: `npx astro sync && npx astro check`
- Build passes: `npm run build`
- No legacy classes in migrated files: `grep -nE 'bg-cosmic|white/|purple-|blue-[0-9]|red-[0-9]' src/layouts src/components/Topbar.astro src/components/Banner.astro src/components/Welcome.astro src/pages/index.astro src/pages/dashboard.astro src/pages/auth src/components/auth` returns nothing

#### Manual Verification:

- Landing, sign in, sign up, confirm-email and dashboard look consistent and cheerful; sign-in and sign-up still work end to end; validation errors are readable

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Characters, scenes & gallery

### Overview

Migrate the domain pages and their React components.

### Changes Required:

#### 1. Characters

**Files**: `src/pages/characters.astro`, `src/pages/characters/[id].astro`, `src/components/characters/CharacterForm.tsx`

**Intent**: Use `PageShell`, `Card`, `TextLink`, `Alert`, `Button`, `inputClass`; character thumbnails framed like sketchbook polaroids (sketch border on image tiles).

**Contract**: headings (character name as level 1), delete-confirmation and blocked-delete texts, form fields and actions unchanged.

#### 2. Scenes and gallery

**Files**: `src/pages/scenes.astro`, `src/pages/gallery.astro`, `src/components/scenes/SceneGenerator.tsx`

**Intent**: Same primitives; progress/elapsed indicator and attempt status use token colors; generated images framed as sketchbook pages; exhaustion message rendered via `Alert`.

**Contract**: "New scene" heading (level 1), gallery card structure used by `tests/e2e/scene-appears-in-gallery.spec.ts` (card contains character name text), exhaustion message text, scene delete confirmation text unchanged.

### Success Criteria:

#### Automated Verification:

- Lint passes: `npm run lint`
- Types pass: `npx astro sync && npx astro check`
- Build passes: `npm run build`
- Unit tests pass: `npm test`
- E2E specs pass: `npx playwright test`

#### Manual Verification:

- Create/rename/replace reference/delete character, generate a scene, view and delete in gallery — all work and look consistent with Phase 2 pages

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Cleanup & verification

### Overview

Remove starter leftovers and prove no legacy styling remains.

### Changes Required:

#### 1. Remove leftovers

**Files**: `src/styles/global.css`, `src/components/ui/LibBadge.astro`

**Intent**: Delete `bg-cosmic` utility, the `.dark` token block, the `@custom-variant dark` line, unused sidebar/chart tokens, and the unused `LibBadge` component.

**Contract**: no references to removed items remain.

### Success Criteria:

#### Automated Verification:

- No legacy cosmic classes anywhere: `grep -rnE 'bg-cosmic|white/[0-9]|purple-[0-9]|blue-[0-9]|indigo-|red-[0-9]|slate-|dark:' src` returns nothing
- Lint passes: `npm run lint`
- Types pass: `npx astro sync && npx astro check`
- Build passes: `npm run build`
- Unit tests pass: `npm test`
- E2E specs pass: `npx playwright test`

#### Manual Verification:

- Screenshot review of every page (landing, sign in, sign up, confirm-email, dashboard, characters, character detail, scenes, gallery) confirms one consistent bright drawing look
- At ~400 px width no page scrolls horizontally (non-regression only)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- None new — no logic changes; existing vitest suite must stay green.

### Integration Tests:

- Existing E2E specs (`tests/e2e/*.spec.ts`) act as the regression net for copy, roles and flows.

### Manual Testing Steps:

1. `npm run dev`, sign in, visit each page from the Topbar.
2. Trigger a validation error on sign-in and on character create.
3. Generate a scene (or use the E2E mock) and check progress + gallery framing.
4. Resize to ~400 px and check no horizontal scroll.

## Performance Considerations

One self-hosted font subset (~30–60 KB). Paper pattern is pure CSS gradients; no images.

## Migration Notes

None — no data changes. Parallel S-06/S-07 work may need to swap hardcoded classes for the new primitives when rebasing.

## References

- PRD: `context/foundation/prd-v2.md` (FR-005)
- Roadmap: `context/foundation/roadmap.md` (S-09)
- Current tokens: `src/styles/global.css`
- Repeated markup examples: `src/components/Topbar.astro`, `src/components/auth/FormField.tsx:6`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Design foundation

#### Automated

- [x] 1.1 Lint passes: `npm run lint` — 94096ae
- [x] 1.2 Types pass: `npx astro sync && npx astro check` — 94096ae
- [x] 1.3 Build passes: `npm run build` — 94096ae

#### Manual

- [x] 1.4 Primitives render correctly with the font loading and Polish characters rendering in headings — 94096ae

### Phase 2: Shell, landing & auth

#### Automated

- [x] 2.1 Lint passes: `npm run lint` — bd59aff
- [x] 2.2 Types pass: `npx astro sync && npx astro check` — bd59aff
- [x] 2.3 Build passes: `npm run build` — bd59aff
- [x] 2.4 No legacy classes in migrated files — bd59aff

#### Manual

- [x] 2.5 Landing, auth and dashboard look consistent; sign-in/sign-up work; errors readable — bd59aff

### Phase 3: Characters, scenes & gallery

#### Automated

- [x] 3.1 Lint passes: `npm run lint` — 856e9a4
- [x] 3.2 Types pass: `npx astro sync && npx astro check` — 856e9a4
- [x] 3.3 Build passes: `npm run build` — 856e9a4
- [x] 3.4 Unit tests pass: `npm test` — 856e9a4
- [x] 3.5 E2E specs pass: `npx playwright test` — 856e9a4

#### Manual

- [x] 3.6 Character and scene flows work and look consistent with Phase 2 pages — 856e9a4

### Phase 4: Cleanup & verification

#### Automated

- [x] 4.1 No legacy cosmic classes anywhere in `src` — adbb71e
- [x] 4.2 Lint passes: `npm run lint` — adbb71e
- [x] 4.3 Types pass: `npx astro sync && npx astro check` — adbb71e
- [x] 4.4 Build passes: `npm run build` — adbb71e
- [x] 4.5 Unit tests pass: `npm test` — adbb71e
- [x] 4.6 E2E specs pass: `npx playwright test` — adbb71e

#### Manual

- [ ] 4.7 Screenshot review of every page confirms one consistent bright drawing look
- [ ] 4.8 At ~400 px width no page scrolls horizontally
