---
change_id: ci-cd-code-review
title: AI code review in GitHub Actions for every PR to main
status: archived
created: 2026-12-26
updated: 2026-12-29
archived_at: 2026-12-29T21:02:12Z
---

## Notes

AI code review in GitHub Actions for every PR to main (10xChampion path, M5L2 + M5L3).

- 2026-12-28, M5L2 done: Vercel AI SDK 7 (`ToolLoopAgent`) with OpenRouter, as a standalone package `packages/code-reviewer/`. The default model is `z-ai/glm-5.3`. A smoke test on the simulated diff `data/sample-diff.patch` returned `fail` in about 54 s, with 1199 input / 7521 output tokens and a billed cost of $0.012. The review caught the missing RLS, the service_role key, IDOR and the missing tests. It missed that `get`/`post` are lowercase and that `prerender = false` is missing (topic for prompt tuning in M5L3). The `ai-sdk` skill was installed in `.claude/skills/`.
- 2026-12-28, change of SDK at the owner's request: the reviewer now uses the Claude Agent SDK (`query()`: `tools: []`, `settingSources: []`, `maxTurns: 2`, `outputFormat` json_schema, `maxBudgetUsd: 0.5`). The Vercel/OpenRouter version and the `ai-sdk` skill were removed. A smoke test on `data/sample-diff.patch` with `claude-sonnet-5-5`, run on the local Claude Code login (no `ANTHROPIC_API_KEY`), returned `fail` in about 11.6 s, with 4543 input / 1501 output tokens and an estimated cost of $0.015. The review also caught the lowercase `get`/`post` and the missing `prerender`, which GLM had missed. CI was first planned with an `ANTHROPIC_API_KEY` secret (Console key); superseded by `CLAUDE_CODE_OAUTH_TOKEN` (subscription, see plan.md).
