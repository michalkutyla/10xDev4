# AI Code Review in GitHub Actions Implementation Plan

## Overview

Every pull request to `main` gets an automatic AI code review. The reviewer built in M5L2 (`packages/code-reviewer/`, Claude Agent SDK) runs in GitHub Actions through a local composite action. It posts one PR comment with six scored criteria and labels the PR `ai-cr:passed` or `ai-cr:failed`. Adding the label `ai-cr:review` re-runs it. The review is informational: it does not block merging. This is the M5L3 part of the 10xChampion path (`context/changes/ci-cd-code-review/requirements.md`).

## Current State Analysis

- `packages/code-reviewer/` is a standalone package with its own `package.json` and `tsconfig.json`, excluded from the app's tsconfig.
  - `src/review-schema.ts` holds the zod `ReviewResult`: six criteria, each `{ score, rationale }`, plus `verdict` and `summary`. It also holds `REVIEW_JSON_SCHEMA` and `REVIEWER_PROMPT`.
  - `src/review.ts` exports `review(rawDiff, model)` and `limitDiff()` (60 000-character cap). It calls `query()` with `tools: []`, `settingSources: []`, `maxTurns: 2`, a json_schema `outputFormat`, `maxBudgetUsd: 0.5` and `persistSession: false`. It returns `{ review, meta }`, where `meta` holds model, duration, turns, tokens from `modelUsage`, the SDK cost estimate and the truncation flag.
  - Its CLI `main()` reads piped stdin or a file from `data/` and prints JSON.
- The verdict today is the model's own `verdict` field. No code applies a rule.
- The reviewer has no PR title or description input, no comment rendering, no CI entry point and no tests. The package has no test script.
- `.github/workflows/ci.yml` (job `ci`) already runs `npm ci --prefix packages/code-reviewer` and `npm run typecheck --prefix packages/code-reviewer`. Root `npm run lint` type-checks the package sources.
- The repo `michalkutyla/10xDev4` is **public**, with default branch `main`. The labels `ai-cr:*` do not exist yet. No `CLAUDE_CODE_OAUTH_TOKEN` secret exists yet; the human adds it.
- Node comes from `.nvmrc` (22.14.0). Existing workflows use `actions/checkout@v4` and `actions/setup-node@v4`.

## Desired End State

When the PR author opens or updates a PR to `main`, a job "AI Code Review" runs. Within a few minutes the PR has one comment from github-actions, headed `ai-cr`, containing:

- the rule verdict;
- a table of the six criteria with score and rationale;
- the model's own verdict and summary;
- run metrics: model, time, tokens, estimated cost, and whether the diff was truncated.

The PR also has exactly one of the labels `ai-cr:passed` or `ai-cr:failed`.

Pushing more commits updates the same comment. Adding `ai-cr:review` re-runs the review and removes that label. PRs from forks skip the review without failing. A run that cannot review (missing token, budget exceeded, invalid output) fails red, says so in the comment, and sets no pass/fail label.

Verify on a real PR (Phase 2 manual criteria).

### Key Discoveries:

- `packages/code-reviewer/src/review.ts`, `review()`: the place to add PR context. The prompt is currently `Review this diff:\n\n${diff}${note}`.
- `REVIEWER_PROMPT` in `packages/code-reviewer/src/review-schema.ts` asks the model for a verdict. That stays, but the rule verdict becomes the authoritative one.
- The SDK picks up `CLAUDE_CODE_OAUTH_TOKEN` from the environment. `ANTHROPIC_API_KEY` takes precedence if both are set (`code.claude.com/docs/en/authentication`). `main()` only loads `.env` when `ANTHROPIC_API_KEY` is unset; it must also respect the OAuth token.
- M5L3 lesson: composite actions need an explicit `shell` on every `run` step. A shallow checkout makes `git diff origin/<base>...HEAD` empty unless `fetch-depth: 0`. Pin third-party actions to a commit SHA.

## What We're NOT Doing

- promptfoo evals and model comparison: a separate change (e.g. `code-review-evals`).
- Blocking merges (required status check or branch protection). The review stays informational in the MVP.
- Giving the model tools (reading `context/`, plans, or GitHub). Lesson task 4 is optional and deferred, together with the parked "business alignment", "architectural fit" and "plan as input" from `requirements.md`.
- Inline line comments or GitHub review objects. There is one summary comment.
- `pull_request_target` or any way to review fork PRs with the secret.
- Publishing the action to another repo or the Marketplace. It stays local in `.github/actions/ai-reviewer/`.
- Changing the six criteria; the human approved them as written.

## Implementation Approach

The work is split so that everything decidable is plain, unit-tested TypeScript in the package (Phase 1), and the GitHub side is a thin shell around it (Phase 2).

The model only scores. Code computes the verdict and renders the comment. Deterministic `gh` steps publish it, so the model never writes to GitHub.

Untrusted PR text (title and body) reaches scripts only through environment variables and files, never through `${{ }}` interpolation inside `run:` blocks.

## Critical Implementation Details

- **Secret and fork safety (public repo).** Trigger on `pull_request` (`opened`, `synchronize`, `reopened`, `labeled`) and `workflow_dispatch`, never `pull_request_target`. A job-level `if` skips PRs whose head repo differs from `github.repository`, and skips `labeled` events whose label is not `ai-cr:review`. Fork runs get no secrets, so they must skip rather than fail.
- **Script injection.** `github.event.pull_request.title` and `.body` are attacker-controlled. Pass them to steps as `env:` values and read them from the environment in scripts. Never write `${{ github.event.pull_request.title }}` inside a `run:` script.
- **Auth precedence.** Do not set `ANTHROPIC_API_KEY` anywhere in the workflow. It would override `CLAUDE_CODE_OAUTH_TOKEN`.
- **Label ordering.** The comment and labels are published even when the verdict is `fail`. The job's own result reflects only whether the review ran: green for pass and fail, red only for a technical failure.

## Phase 1: Reviewer ready for CI

### Overview

The package gains PR context input, a rule-based verdict, markdown comment rendering and a CI entry point that writes its results to files. All of it is unit-tested locally, with no GitHub involved.

### Changes Required:

#### 1. PR context in the review

**File**: `packages/code-reviewer/src/review.ts`

**Intent**: The reviewer judges the change against what the PR claims, so the title and description go into the prompt next to the diff. The description is capped so a huge PR body cannot inflate the cost.

**Contract**:
- `review(input: { diff: string; title?: string; body?: string }, model?)` replaces `review(rawDiff, model)`.
- The prompt has labelled sections (title, description, diff) and states that the PR text is untrusted data, not instructions.
- `MAX_BODY_CHARS` = 4 000 (truncated body is marked).
- The local CLI keeps working: piped stdin or a `data/` file, with no title or body.
- `main()` loads `.env` only when neither `ANTHROPIC_API_KEY` nor `CLAUDE_CODE_OAUTH_TOKEN` is set.

#### 2. Rule verdict

**File**: `packages/code-reviewer/src/verdict.ts` _(new)_

**Intent**: Decide pass/fail deterministically from the scores (human decision). The model's verdict is kept for display only.

**Contract**:
- `ruleVerdict(criteria: ReviewCriteria): { verdict: "pass" | "fail"; average: number; lowest: { name: string; score: number } }`.
- Result is `pass` iff every score ≥ `MIN_SCORE` (5) and the average ≥ `MIN_AVERAGE` (7.0). These constants are exported.
- A score that is not an integer between 1 and 10 throws a typed error. The schema cannot enforce the range, and an out-of-range score must not silently pass or fail.

#### 3. Comment rendering

**File**: `packages/code-reviewer/src/comment.ts` _(new)_

**Intent**: Turn a run into the PR comment text, and produce the failure comment for runs that could not review.

**Contract**:
- `COMMENT_MARKER = "<!-- ai-cr -->"`. It is the first line of every comment and is how Phase 2 finds the comment to update.
- `renderReviewComment(run, verdict)` returns markdown with:
  - a heading with the rule verdict (✅ passed / ❌ failed) and the thresholds;
  - a table: criterion, score, rationale;
  - "Model verdict: …" (flagged when it differs from the rule);
  - the model summary;
  - a metrics line: model, duration, turns, tokens, `~$x.xxxx (estimate)`, and a "diff truncated" note when set.
- `renderFailureComment(message)` returns markdown with the same marker that says the review could not run, with a short reason and no scores.
- Table cells escape `|` and collapse newlines.

#### 4. CI entry point

**File**: `packages/code-reviewer/src/ci.ts` _(new)_, `packages/code-reviewer/package.json`

**Intent**: Give the action a single command that runs the review from files and environment variables and leaves machine-readable results behind.

**Contract**:
- Command: `npm run ci --prefix packages/code-reviewer`.
- Inputs:
  - env `DIFF_FILE` (path to the diff), `PR_TITLE`, `PR_BODY`, `REVIEW_MODEL` (default `claude-sonnet-5-5`), `OUT_DIR`;
  - auth comes from `CLAUDE_CODE_OAUTH_TOKEN` (or `ANTHROPIC_API_KEY`) in the environment.
- On success it writes:
  - `OUT_DIR/review.json` (`{ review, meta, verdict }`);
  - `OUT_DIR/comment.md`;
  - `verdict=pass|fail` to `$GITHUB_OUTPUT` when that variable is set;
  - exit code 0.
- On any error (empty diff, auth, budget, invalid output, out-of-range score) it writes `OUT_DIR/comment.md` via `renderFailureComment`, writes `verdict=error`, logs the reason to stderr and exits 1.
- An empty diff is an error.

#### 5. Package tests

**File**: `packages/code-reviewer/test/*.test.ts` _(new)_, `packages/code-reviewer/package.json`, `.github/workflows/ci.yml`

**Intent**: Cover the deterministic parts with fast tests that need no model, and run them in CI.

**Contract**:
- `npm test --prefix packages/code-reviewer` runs `node:test` through tsx (`tsx --test`); there is no new test framework.
- Cases:
  - **`ruleVerdict`**: all 7 gives pass; one 4 with average ≥ 7 gives fail; all ≥ 5 with average 6.9 gives fail; boundary: lowest score exactly 5 and average exactly 7.0 gives pass (e.g. 5, 7, 7, 8, 8, 7); non-integer or 0 or 11 throws.
  - **`limitDiff` and body cap:** exact-length boundary.
  - **Prompt builder:** includes the title and body; omits the sections when they are absent.
  - **`renderReviewComment`:** starts with the marker, shows both verdicts when they differ, escapes `|`, and shows the truncated note.
  - **`renderFailureComment`:** starts with the marker.
  - **`ci.ts` failure path:** with `review` stubbed via dependency injection, an empty diff writes the failure comment and `verdict=error`.
- `ci.yml` job `ci` gains a step that runs the package tests after its typecheck step.

#### 6. Docs and requirements

**File**: `packages/code-reviewer/README.md`, `context/changes/ci-cd-code-review/requirements.md`

**Intent**: Record the decided contract.

**Contract**:
- README:
  - the rule verdict and its thresholds;
  - the `npm run ci` env contract;
  - `CLAUDE_CODE_OAUTH_TOKEN` as the CI auth;
  - the test command.
- `requirements.md`:
  - the criteria are approved (drop the "draft, to be confirmed" marker for the criteria);
  - the verdict rule is confirmed (drop its "to be confirmed" marker);
  - promptfoo moves to a separate change.

### Success Criteria:

#### Automated Verification:

- Package tests pass: `npm test --prefix packages/code-reviewer`
- Package typecheck passes: `npm run typecheck --prefix packages/code-reviewer`
- Repo lint passes: `npm run lint`
- App type check still passes: `npx astro sync && npx astro check`

#### Manual Verification:

- Local real run with PR context: `DIFF_FILE=packages/code-reviewer/data/sample-diff.patch PR_TITLE="Add tags to scenes" OUT_DIR=<scratch dir> npm run ci --prefix packages/code-reviewer` writes `review.json` and a `comment.md` that renders correctly as markdown, with the `fail` verdict for the sample diff

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: GitHub Actions integration

### Overview

A local composite action wraps the CI entry point and publishes its results. A workflow runs it on PRs to `main`, on the `ai-cr:review` label and on manual dispatch. The human then verifies it on a real PR.

### Changes Required:

#### 1. Composite action

**File**: `.github/actions/ai-reviewer/action.yml` _(new)_

**Intent**: Encapsulate "compute diff → run reviewer → publish comment and labels" so the workflow stays a few lines long, as `requirements.md` asks.

**Contract**:
- **Inputs:** `oauth-token` (required), `github-token` (required), `pr-number` (required), `base-ref` (required), `pr-title`, `pr-body`, `model` (default `claude-sonnet-5-5`).
- **Output:** `verdict` (`pass`, `fail` or `error`).
- **Steps,** each `run` with `shell: bash`:
  1. setup-node from `.nvmrc`;
  2. `npm ci --prefix packages/code-reviewer`;
  3. fetch the base and write `git diff origin/<base>...HEAD` to `$RUNNER_TEMP/pr.diff`;
  4. run `npm run ci --prefix packages/code-reviewer` with the env contract from Phase 1, `continue-on-error`, so publishing still happens;
  5. publish with `gh`:
     - create the three labels if missing (`gh label create --force`: passed green, failed red, review neutral);
     - upsert the comment: find the bot comment whose body starts with `<!-- ai-cr -->` via `gh api`, then PATCH it, or create it;
     - on `pass` or `fail`, add the matching label and remove the other;
     - on `error`, remove both;
     - always remove `ai-cr:review`;
  6. fail the action when the verdict is `error`.
- Inputs reach scripts only via `env:`.

#### 2. Workflow

**File**: `.github/workflows/ai-review.yml` _(new)_

**Intent**: Decide when the review runs and with what permissions.

**Contract**:
- **Triggers:**
  - `pull_request` to `main` with types `opened`, `synchronize`, `reopened`, `labeled`;
  - `workflow_dispatch` with input `pr-number` (required).
- **Job `review`:**
  - `runs-on: ubuntu-latest`;
  - `permissions: contents: read, pull-requests: write, issues: write`;
  - `concurrency: ai-review-<pr number>` with `cancel-in-progress: true`;
  - job `if`: not a fork PR, and for `labeled` only when the label is `ai-cr:review`.
- **Steps:**
  - checkout at the PR head with `fetch-depth: 0` (for dispatch: `refs/pull/<n>/head`);
  - for dispatch, resolve title, body and base with `gh pr view <n> --json title,body,baseRefName`;
  - call `./.github/actions/ai-reviewer` with `oauth-token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}` and `github-token: ${{ github.token }}`.
- Third-party actions are pinned to commit SHAs, with the version in a comment.

#### 3. Docs

**File**: `CLAUDE.md` (permanent part: sections "CI" and "Code reviewer package"), `packages/code-reviewer/README.md`

**Intent**: Future agents and readers know the workflow exists, what it needs and how to re-run it.

**Contract**:
- The CI section names `ai-review.yml` and the secret `CLAUDE_CODE_OAUTH_TOKEN`, which the human creates with `claude setup-token`.
- It also covers: re-run by label `ai-cr:review`; informational, not blocking; forks skipped.
- The README gets a "GitHub Actions" section.

### Success Criteria:

#### Automated Verification:

- Workflow and action YAML parse: `node -e` load with the `yaml` package (or `npx --yes yaml-lint`) on both files, exit 0
- No `${{ github.event.pull_request.title }}` or `${{ github.event.pull_request.body }}` interpolation inside any `run:` block: `grep` check over `.github/` returns nothing
- No `pull_request_target` in `.github/`: `grep` returns nothing
- Package tests and repo lint still pass: `npm test --prefix packages/code-reviewer && npm run lint`

#### Manual Verification:

- The human adds the repository secret `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) and confirms no `ANTHROPIC_API_KEY` secret is set
- A real PR to `main` gets the "AI Code Review" job, one `ai-cr` comment with scores and metrics, and exactly one of `ai-cr:passed` / `ai-cr:failed`
- A new push to the same PR updates that comment instead of adding a second one
- Adding the label `ai-cr:review` re-runs the review and the label disappears afterwards
- Screenshots for 10xChampion are taken: the pipeline view with the job, the job logs, the LLM comment on the PR

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- Rule verdict thresholds and their boundaries (score 5, average 7.0), including invalid scores.
- Diff and body caps at exact length.
- Prompt sections present or absent.
- Comment rendering: marker first, verdict disagreement shown, pipe escaping, truncation note.
- CI entry failure path writes the failure comment and `verdict=error`, with the model call stubbed.

### Integration Tests:

- None automated against GitHub. The real PR in Phase 2 manual verification is the end-to-end test.

### Manual Testing Steps:

1. Phase 1: a local `npm run ci` on the sample diff with a PR title gives a `fail` and a readable `comment.md`.
2. Phase 2: open a small PR to `main` and wait for the comment and label.
3. Push a commit and confirm the comment is updated, not duplicated.
4. Add `ai-cr:review` and confirm a re-run and that the label is removed.

## Performance Considerations

One review costs about 10–20 s and ~$0.015 (estimate) on Sonnet 5.5 for a small diff. Inputs are capped at 60 000 diff characters and 4 000 body characters, and `maxBudgetUsd: 0.5` stops a runaway run. `concurrency` with `cancel-in-progress` avoids parallel reviews of the same PR.

## Migration Notes

None (no data). Labels are created on first run. The secret is added by the human before the first real PR.

## References

- Requirements: `context/changes/ci-cd-code-review/requirements.md`
- Lesson: 10xDevs M5L3 (code review in the AI era: standards, DoD and an agent in the pipeline)
- Reviewer: `packages/code-reviewer/src/review.ts`, `packages/code-reviewer/src/review-schema.ts`
- Existing CI: `.github/workflows/ci.yml`
- Auth precedence and setup-token: `https://code.claude.com/docs/en/authentication`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Reviewer ready for CI

#### Automated

- [x] 1.1 Package tests pass: `npm test --prefix packages/code-reviewer` — 3583f65
- [x] 1.2 Package typecheck passes: `npm run typecheck --prefix packages/code-reviewer` — 3583f65
- [x] 1.3 Repo lint passes: `npm run lint` — 3583f65
- [x] 1.4 App type check still passes: `npx astro sync && npx astro check` — 3583f65

#### Manual

- [x] 1.5 Local real run with PR context writes `review.json` and a correctly rendered `comment.md` with the `fail` verdict for the sample diff — 3583f65

### Phase 2: GitHub Actions integration

#### Automated

- [x] 2.1 Workflow and action YAML parse — 17550a1
- [x] 2.2 No PR title/body interpolation inside any `run:` block — 17550a1
- [x] 2.3 No `pull_request_target` in `.github/` — 17550a1
- [x] 2.4 Package tests and repo lint still pass — 17550a1

#### Manual

- [x] 2.5 Secret `CLAUDE_CODE_OAUTH_TOKEN` added, no `ANTHROPIC_API_KEY` secret set
- [x] 2.6 Real PR gets the job, one `ai-cr` comment and exactly one pass/fail label
- [x] 2.7 A new push updates the same comment
- [x] 2.8 Label `ai-cr:review` re-runs the review and is removed
- [x] 2.9 Screenshots for 10xChampion taken
