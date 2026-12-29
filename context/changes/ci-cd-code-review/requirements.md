# Requirements: AI code review in CI/CD

> M5L3 task #1. The agent derived the criteria from the rules in `CLAUDE.md`, and the project owner approved them as written.

## Overall concept

- A GitHub Actions workflow runs for every pull request to `main`, plus `workflow_dispatch` for manual tests.
- The review itself lives in a composite action in `.github/actions/ai-reviewer/`, so the main workflow stays readable.
- The agent is a standalone package in the repo (`packages/code-reviewer/`) with its own `package.json`, independent of the app code.
- SDK: Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`), a ready-made agent in narrow mode: no tools, no `CLAUDE.md` (`settingSources: []`), structured output. Owner's decision on 2026-12-28 (previously: Vercel AI SDK + OpenRouter).
- CI auth uses the repository secret `CLAUDE_CODE_OAUTH_TOKEN`, which the owner sets by hand and which never goes into a file.
  - `ANTHROPIC_API_KEY` is not set in the workflow, because the SDK prefers it over the token.
  - Locally, without a key, the SDK uses the Claude Code login (consumer terms).

## Input parameters

- PR title
- PR description: a deliberate cost trade-off; descriptions are short, so we include them
- `git diff origin/main...HEAD`:
  - checkout with `fetch-depth: 0`;
  - size-capped: an oversized diff is truncated, and the comment says so;
  - tooling and generated paths are excluded: `.claude/`, `.agents/`, `context/` and lockfiles.

## Code Review Criteria

Each criterion is scored 1–10 (1 = worst, 10 = best). The description anchors both ends of the scale.

1. **Correctness**: the change does what the title and description claim, without obvious logic errors, unhandled errors or missed edge cases (null, empty list, retry limit).
   - 1: a visible bug on the main path.
   - 10: no concerns.
2. **Security & data isolation**:
   - new tables have RLS with per-operation policies keyed on `owner_id`;
   - files go to the private bucket `images/<user_id>/…`;
   - there is no `service_role` in app code and no secrets in code;
   - API input is validated.

   Scale:
   - 1: data leaks across accounts, or a secret in the diff.
   - 10: every isolation rule holds.
3. **Tests & risk coverage**:
   - a behaviour change has a test;
   - a new resource or file kind has cross-account cases in `tests/isolation.test.ts`;
   - E2E tests use no `waitForTimeout` and no CSS selectors.

   Scale:
   - 1: a significant logic change without a test.
   - 10: the risk is covered by a test at the right level.
4. **Project conventions**:
   - Astro for static content, React only for interactivity;
   - `cn()` for class names;
   - zod and `export const prerender = false` in API routes;
   - services in `src/lib/services/`, types in `src/types.ts`;
   - migration file names follow the convention.

   Scale:
   - 1: breaks several conventions.
   - 10: looks like the rest of the repo.
5. **Simplicity & readability**: no needless complexity, duplication or dead code; names say what things do; the change has one purpose, with no unrelated edits.
   - 1: hard to tell what the change does and why.
   - 10: reads effortlessly.
6. **Documentation & decision trail**: a behaviour or contract change is reflected in `context/` (plan, roadmap), the `README` or `docs/reference/contract-surfaces.md`, and the PR description explains "why".
   - 1: a contract change with no trail.
   - 10: the reviewer doesn't have to guess the intent.

Verdict: `passed` when no criterion is below 5 and the average is at least 7. Code computes it from the scores (`ruleVerdict`); the model's verdict is only shown in the comment.

## Parked for later

- Business alignment (needs the PRD and roadmap as context).
- Architectural fit (needs wider context than the diff).
- The change plan (`context/changes/<id>/plan.md`) as review input.

## Expected side-effects

- A PR comment with a score and rationale per criterion and the verdict. It is updated, not duplicated, on later runs.
- Exactly one of the labels `ai-cr:passed` (green) or `ai-cr:failed` (red).
- An action output `verdict`.

## Expected behavior

- An on-demand re-review when the label `ai-cr:review` is added.
- Structured output (zod schema): a score and rationale per criterion, plus an overall verdict.
- The review does not block merging in the MVP (informational status); a gate can be enabled later.
- promptfoo has moved to a separate change (e.g. `code-review-evals`). Its job: compare 2–3 models on the same diffs for pass/fail, cost and time, and act as a prompt-regression gate.
