# code-reviewer

AI code reviewer for DoodleFam pull requests, built on the Claude Agent SDK (`query()`). It reads a git diff (plus the PR title and description in CI) and returns a structured review: six criteria scored 1–10 with a rationale each, the model's own `pass`/`fail` verdict and a markdown summary. The authoritative verdict is computed by code from the scores (see [Verdict](#verdict)). The criteria come from `context/changes/ci-cd-code-review/requirements.md`.

This is an independent package with its own `package.json`, so it does not share dependencies with the app. `npm run ci` is the entry point for GitHub Actions: it writes its results to files and never talks to GitHub itself.

## How the agent is configured

- `systemPrompt`: the reviewer role and the criteria (`src/review-schema.ts`).
- `settingSources: []`: the reviewer does not load `CLAUDE.md` or `.claude/`. The project rules it checks are written into the schema descriptions instead, so the review stays narrow and predictable.
- `tools: []`: no file, shell or web tools. The diff is the whole input.
- `maxTurns: 2`: one turn to assess, one to return the structured output.
- `outputFormat`: JSON Schema derived from the zod `ReviewResult`; the result is parsed with zod again.
- `maxBudgetUsd: 0.5`: hard cost ceiling per review (`error_max_budget_usd` above it).
- `persistSession: false`: no session transcript under `~/.claude/projects/`.

## Setup

```bash
cd packages/code-reviewer
npm install
cp .env.example .env   # optional locally, see Authentication
```

## Usage

```bash
npm run review                         # reviews the simulated diff in data/sample-diff.patch
git diff main...HEAD | npm run review  # reviews your branch
npm run review -- other.patch          # reviews data/other.patch
```

The review JSON goes to stdout. One summary line goes to stderr: verdict, model, duration, turns, tokens (all model calls, cache included) and the SDK's cost estimate. `REVIEW_MODEL` picks another Claude model (default `claude-sonnet-5-5`).

Diffs longer than 60 000 characters are truncated before they are sent, and the model is told so.

The PR title and description go into the prompt in labelled sections, and the prompt tells the model that this text is untrusted data, not instructions. Descriptions longer than 4 000 characters are truncated and marked.

## Verdict

The model only scores; `ruleVerdict()` (`src/verdict.ts`) decides. The result is `pass` iff every score is ≥ 5 (`MIN_SCORE`) and the average is ≥ 7.0 (`MIN_AVERAGE`). A score that is not an integer from 1 to 10 is an error, not a verdict. The model's own verdict is shown in the comment and flagged when it differs.

## CI entry point

```bash
DIFF_FILE=diff.patch PR_TITLE="..." PR_BODY="..." OUT_DIR=out npm run ci --prefix packages/code-reviewer
```

| Variable        | Meaning                                                                        |
| --------------- | ------------------------------------------------------------------------------ |
| `DIFF_FILE`     | Path to the diff (required; relative paths resolve from where `npm` was run).  |
| `PR_TITLE`      | PR title (optional).                                                           |
| `PR_BODY`       | PR description (optional, capped at 4 000 characters).                         |
| `REVIEW_MODEL`  | Claude model id (default `claude-sonnet-5-5`).                                 |
| `OUT_DIR`       | Output directory, created if missing (default: `ai-cr` in the OS temp dir).    |
| `GITHUB_OUTPUT` | Set by GitHub Actions; `verdict=pass\|fail\|error` is appended when it is set. |

On success it writes `OUT_DIR/review.json` (`{ review, meta, verdict }`) and `OUT_DIR/comment.md` (the PR comment, first line `<!-- ai-cr -->`), and exits 0 for both `pass` and `fail`. When the review cannot run (empty diff, auth, budget, invalid output, out-of-range score) it writes a failure `comment.md`, sets `verdict=error`, logs the reason to stderr and exits 1.

## GitHub Actions

`.github/workflows/ai-review.yml` ("AI Code Review") calls the composite action `.github/actions/ai-reviewer/`, which:

1. installs this package (`npm ci`) with Node from `.nvmrc`;
2. writes `git diff origin/<base>...HEAD` to `$RUNNER_TEMP/pr.diff`, excluding `.claude/`, `.agents/`, `context/` and `package-lock.json`;
3. runs `npm run ci` (allowed to fail, so publishing still happens), unless that diff is empty: then the verdict is `skipped` and the comment says there is no code to review;
4. creates or updates one PR comment (found by the `<!-- ai-cr -->` marker) and sets `ai-cr:passed` or `ai-cr:failed`; on `error` or `skipped` it removes both and always removes `ai-cr:review`;
5. fails the job only when the verdict is `error`, so a `fail` verdict is informational, not blocking.

It runs on PRs to `main` (opened, synchronize, reopened), when the label `ai-cr:review` is added (re-run), and on manual dispatch with `pr-number`. Fork PRs are skipped: they get no secrets.

Setup: add the repository secret `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`). Do not add `ANTHROPIC_API_KEY`. The action's `model` input (default `claude-sonnet-5-5`) maps to `REVIEW_MODEL`.

## Tests

```bash
npm test   # node:test via tsx; no model calls
```

The tests cover the verdict rule, the diff and description caps, the prompt builder, comment rendering and the `npm run ci` failure path (with `review` injected).

## Authentication and data

- **`CLAUDE_CODE_OAUTH_TOKEN`** (from `claude setup-token`): the CI auth, stored as a repository secret. Do not also set `ANTHROPIC_API_KEY` in CI: the SDK prefers it.
- **`ANTHROPIC_API_KEY`** (Anthropic Console key): commercial terms, no training on your code, 30-day retention.
- Locally either can sit in `.env`, which is read only when neither variable is already set.
- **No key**: the SDK uses your local Claude Code login. On a Pro/Max subscription that falls under consumer terms (training is on by default unless you turned it off, longer retention). Fine for the simulated diff; use a Console key for real company code.
