# AI Code Review in GitHub Actions — Plan Brief

> Full plan: `context/changes/ci-cd-code-review/plan.md`
> Requirements: `context/changes/ci-cd-code-review/requirements.md`

## What & Why

Every PR to `main` gets an automatic AI code review in GitHub Actions. The review is one comment with six scored criteria and an `ai-cr:passed` or `ai-cr:failed` label. It helps the author spot problems before a human looks, and it completes the M5L3 part of the 10xChampion path.

## Starting Point

M5L2 left a working local reviewer in `packages/code-reviewer/`: Claude Agent SDK, a zod schema with the six approved criteria, a 60k-character diff cap and a $0.50 budget cap. It has no PR context, no rule verdict, no comment output, no tests and no GitHub wiring.

## Desired End State

Opening or updating a PR to `main` runs "AI Code Review". The PR gets one up-to-date comment with the verdict, a score and rationale table, the model's summary and run metrics, plus exactly one pass/fail label. `ai-cr:review` re-runs it, forks are skipped, and a technical failure shows red without a verdict label. Merging is never blocked.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| SDK | Claude Agent SDK, narrow mode (no tools, no CLAUDE.md) | Owner's choice after M5L2; predictable, scoped review | Requirements |
| CI auth | `CLAUDE_CODE_OAUTH_TOKEN` (subscription, `claude setup-token`) | Personal public repo; documented CI option; no API bill | Plan |
| Verdict | Rule in code: pass iff every score ≥ 5 and average ≥ 7.0 | Same scores always give the same label; model verdict shown alongside | Plan |
| Criteria | The six from `requirements.md`, approved as written | Already derived from CLAUDE.md rules and tested | Plan |
| Model in CI | `claude-sonnet-5-5` (overridable) | Caught every planted flaw in the M5L2 smoke test | Plan |
| promptfoo | Separate change | Smaller PR; screenshots sooner | Plan |
| Who writes to GitHub | Deterministic `gh` steps, not the model | Model only scores; no write tools for an LLM reading untrusted PR text | Plan |
| Diff transport | Action computes the diff into a file | Avoids input size limits and multi-line output tricks | Plan |
| Blocking | Informational only | MVP per requirements; gate can come later | Requirements |

## Scope

**In scope:**
- PR title and description as input (body capped at 4k chars).
- Rule verdict, comment rendering and the `npm run ci` entry point.
- Package unit tests (`tsx --test`), run in `ci.yml`.
- Composite action `.github/actions/ai-reviewer/` and workflow `ai-review.yml`.
- Triggers: PR to `main`, the `ai-cr:review` label, manual dispatch.
- Comment upsert, labels, fork skip, `concurrency`, docs.

**Out of scope:**
- promptfoo.
- Merge blocking.
- Model tools (plans, context, GitHub).
- Inline comments.
- `pull_request_target`.
- Publishing the action elsewhere.
- Changing the criteria.

## Architecture / Approach

1. The workflow (`ai-review.yml`) decides when the review runs and with which permissions.
2. The composite action computes `git diff origin/<base>...HEAD` into a file.
3. The action runs `npm run ci` in the package: `review()` scores, `ruleVerdict()` decides, and `renderReviewComment()` writes `comment.md`.
4. `gh` upserts the comment (found by `<!-- ai-cr -->`) and sets the labels.

PR text reaches scripts only through env vars. That is the script-injection guard on a public repo.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Reviewer ready for CI | PR context, rule verdict, comment, CI entry, unit tests | Comment format churn once seen on a real PR |
| 2. GitHub Actions integration | Action and workflow, labels, re-run, fork safety, docs; verified on a real PR | Subscription token behaviour in CI is inferred from docs, not yet run |

**Prerequisites:** the human adds the `CLAUDE_CODE_OAUTH_TOKEN` secret before Phase 2 manual checks.

**Estimated effort:** about half a day of agent work plus one real-PR check.
