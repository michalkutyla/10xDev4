---
change_id: judge-verified-scene
title: Judge verified scene
status: archived
created: 2026-10-10
updated: 2026-10-11
archived_at: 2026-10-11T19:24:48Z
---

## Notes

- 2026-10-11 (Phase 2 manual check): user decided to change the judge's `accessories` rule after a real run took 3 attempts, with 2 false rejects caused by a held duck toy. `accessories` now means worn identity items only, and held or interacted-with objects are explicitly ignored (`src/lib/services/ai/judge.ts`). This is a deliberate, narrow exception to the plan's "no judge checklist changes". The other spike suggestions (eyes, proportions, colour, Sonnet comparison) remain out of scope.
