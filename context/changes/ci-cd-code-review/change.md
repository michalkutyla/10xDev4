---
change_id: ci-cd-code-review
title: AI code review w GitHub Actions dla każdego PR do main
status: new
created: 2026-12-26
updated: 2026-12-26
archived_at: null
---

## Notes

AI code review w GitHub Actions dla każdego PR do main (ścieżka 10xChampion, M5L2+M5L3)

- 2026-12-28, M5L2 done: Vercel AI SDK 7 (`ToolLoopAgent`) with OpenRouter, as a standalone package `packages/code-reviewer/`. The default model is `z-ai/glm-5.3`. A smoke test on the simulated diff `data/sample-diff.patch` returned `fail` in about 54 s, with 1199 input / 7521 output tokens and a billed cost of $0.012. The review caught the missing RLS, the service_role key, IDOR and the missing tests. It missed that `get`/`post` are lowercase and that `prerender = false` is missing (topic for prompt tuning in M5L3). The `ai-sdk` skill was installed in `.claude/skills/`.
