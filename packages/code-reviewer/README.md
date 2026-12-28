# code-reviewer

AI code reviewer for DoodleFam pull requests, built on the Claude Agent SDK (`query()`). It reads a git diff and returns a structured review: six criteria scored 1–10 with a rationale each, a `pass`/`fail` verdict and a markdown summary. The criteria come from `context/changes/ci-cd-code-review/requirements.md`.

This is an independent package with its own `package.json`, so it does not share dependencies with the app. The CI/CD wiring (GitHub Actions, PR comment, labels) comes in the next step.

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

## Authentication and data

- **`ANTHROPIC_API_KEY`** (Anthropic Console key): commercial terms, no training on your code, 30-day retention. Required in CI, where it comes from the repository secret. Locally it can sit in `.env`, which is read only when the variable is not already set.
- **No key**: the SDK uses your local Claude Code login. On a Pro/Max subscription that falls under consumer terms (training is on by default unless you turned it off, longer retention). Fine for the simulated diff; use a Console key for real company code.
