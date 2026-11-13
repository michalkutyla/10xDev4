---
change_id: drawing-look
title: Drawing look
status: archived
created: 2026-11-13
updated: 2026-11-13
archived_at: 2026-11-13T21:53:56Z
---

## Notes

- 2026-11-13 (Phase 1 review): palette changed from the plan's coral/yellow/sky to cool crayon accents — primary blue, secondary mint, accent lilac. Coral and yellow next to the red destructive color read as alarming; red is now reserved for destructive/error only.
- 2026-11-13 (Phase 1 review): Topbar restyle pulled forward from Phase 2 (its old white/blue text was unreadable on paper and it renders on every page via PageShell). Gotcha: `Button asChild` does not work in .astro files (Slot can't wrap Astro slot children) — style anchors with `buttonVariants()` instead.
- 2026-11-13: `.claude/settings.json` — dropped the blanket `ask: Bash(curl *)` and allowed curl to localhost/127.0.0.1 only (user request; ask rules override allow rules, so the blanket rule had to go).
- 2026-11-13 (Phase 4): the plan's legacy grep `slate-` also matches `translate-` (e.g. `-translate-y-1/2` in button.tsx), so it can never be empty as written. Verified with a word-bounded variant instead: `grep -rnE 'bg-cosmic|white/[0-9]|purple-[0-9]|blue-[0-9]|indigo-|red-[0-9]|(^|[^a-z])slate-|dark:' src` → no hits.
- 2026-11-13 (Phase 4): manual rows 4.7 (screenshot review of every page) and 4.8 (~400 px no horizontal scroll) skipped by the user — left unchecked in Progress.
