# code-reviewer

AI code reviewer for DoodleFam pull requests, assembled with the Vercel AI SDK 7 (`ToolLoopAgent`) and OpenRouter. It reads a git diff and returns a structured review: six criteria scored 1–10 with a rationale each, a `pass`/`fail` verdict and a markdown summary. The criteria come from `context/changes/ci-cd-code-review/requirements.md`.

This is an independent package with its own `package.json`, so it does not share dependencies with the app. The CI/CD wiring (GitHub Actions, PR comment, labels) comes in the next step.

## Setup

```bash
cd packages/code-reviewer
npm install
cp .env.example .env   # then set OPENROUTER_API_KEY
```

`OPENROUTER_API_KEY` can also come from the environment (CI secret); the `.env` file is only read when the variable is not set. `REVIEW_MODEL` picks another OpenRouter model (default `z-ai/glm-5.3`).

## Usage

```bash
npm run review                       # reviews the simulated diff in data/sample-diff.patch
git diff main...HEAD | npm run review  # reviews your branch
npm run review -- other.patch        # reviews data/other.patch
```

The review JSON goes to stdout. One summary line with the verdict, model, duration, tokens and the billed cost (OpenRouter usage accounting) goes to stderr.

Diffs longer than 60 000 characters are truncated before they are sent, and the model is told so. This caps the cost of one review.

## Data

The diff is sent to OpenRouter and the selected model's provider. Do not use `:free` model variants: their providers may train on the input.
