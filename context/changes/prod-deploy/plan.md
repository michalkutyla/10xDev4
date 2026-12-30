# Automatic Production Deploy Implementation Plan

## Overview

Every change merged to `main` that passes CI deploys itself to production.

1. Supabase migrations are applied with `supabase db push`.
2. The Cloudflare Worker `doodle-fam` is deployed with `wrangler deploy`.
3. A light health check probes the live site.
4. If the check fails, the Worker is rolled back to the version that was live before.

The merge itself is the human approval; there is no extra click.

## Current State Analysis

- `wrangler.jsonc` defines the Worker `doodle-fam` (Workers + static assets, not Pages).
  - Production runtime secrets (`SUPABASE_URL`, `SUPABASE_KEY`, OpenRouter) already live in Cloudflare (`wrangler secret put`). A deploy does not need them, apart from build-time validation (below).
  - Deploys happen by hand today (`npm run build && npx wrangler deploy`), per `context/foundation/infrastructure.md`.
- `.github/workflows/ci.yml` (workflow name `CI`) runs on push and PR to `main`:
  - job `ci`: lint, typecheck and build, with repo secrets `SUPABASE_URL`/`SUPABASE_KEY` for the `astro:env` build-time validation;
  - job `smoke`: isolation test and full smoke against a local Supabase.
- `scripts/smoke.mjs` signs up accounts, so it must not run against production.
- `supabase/migrations/` is applied to production by hand (`supabase db push`), and migrations do not roll back with code.
- PR #11 (S-08) adds two migrations not yet on production: `20261228130637_scene_character_verified` and `20261228141050_scene_attempt_images`.

## Desired End State

A push to `main` (a merge) runs CI. When CI is green, the workflow "Deploy" runs against the same commit in the GitHub Environment `production` and shows the live URL.

- Its log contains the migration dry-run, the applied migrations, the Cloudflare version ID and the health-check result.
- A failing health check rolls the Worker back to the previous version and turns the run red.
- A manual dispatch can redeploy `main` or run a rollback drill.

### Key Discoveries:

- `infrastructure.md`:
  - lines 75–77: the secrets layout and the scoped-token posture;
  - line 76: `wrangler rollback` must be confirmed with `--help` before relying on it.
- `CLAUDE.md` "Production-access boundary": tokens scoped, not master keys; destructive actions are human-only. See the accepted risk below.
- Builds need `SUPABASE_URL`/`SUPABASE_KEY` at build time (`infrastructure.md:68`). The repo secrets used by `ci.yml` cover this.

## What We're NOT Doing

- Preview or branch deploys (`wrangler versions upload`).
- A destructive-migration gate or a manual approval step; the owner chose "merge = approval" with no gate.
- Rolling back migrations. Only Worker code rolls back; migrations must stay backward-compatible.
- A full auth smoke on production.
- Changing `ci.yml` or the AI review workflow.
- Editing the "Production-access boundary" text in `CLAUDE.md`. The exception is documented, not the rule rewritten.

## Accepted risk (owner decision, 2026-12-29)

The deploy pipeline holds `SUPABASE_ACCESS_TOKEN`, a personal Supabase token with access to every project of the account, plus the production DB password. It also applies migrations, including destructive ones, without a human step.

This contradicts the `CLAUDE.md` rules "tokens are scoped, not master keys" and "destructive actions are human-only". The owner chose it after being shown that conflict.

Mitigations inside this plan:

- The secrets live in the `production` Environment, readable only by the deploy job on `main`, never on PR runs.
- `supabase db push --dry-run` is logged before the real push.
- The rule "migrations must be backward-compatible with the previous code" is documented, because a code rollback leaves the new schema in place.

## Implementation Approach

- **Trigger.** Use `workflow_run` on `CI` (`completed`, branch `main`), gated on `conclusion == 'success'` and `event == 'push'`. Deploying the exact commit CI verified avoids rebuilding a different SHA, and it avoids duplicating CI.
- **One job, sequential steps,** with a single `concurrency: production` group and `cancel-in-progress: false`, so deploys queue rather than interrupt each other mid-migration.
- **Order.** Migrations run before the deploy, so new code never meets an old schema.
- **Rollback.** Read the active deployment's version before `wrangler deploy`, and roll back to it if the health check fails.

## Critical Implementation Details

- **Checkout ref.** Under `workflow_run`, `github.sha` is the default branch head, not the CI commit. Check out `github.event.workflow_run.head_sha` explicitly.
- **Wrangler CLI shape.** Confirm the exact flags against the installed wrangler (`npx wrangler deployments list --help`, `npx wrangler rollback --help`) before writing the steps; do not rely on memory. The rollback must be non-interactive (`--yes` or equivalent) and target the recorded version ID.
- **Supabase link.** `supabase link --project-ref "$SUPABASE_PROJECT_REF"` needs `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD` in env. Pass every secret via `env:`, never inline in `run:`.

## Phase 1: Deploy pipeline

### Overview

A dependency-free health-check script and the Deploy workflow, plus documentation.

### Changes Required:

#### 1. Health check

**File**: `scripts/health-check.mjs` _(new)_, `package.json`

**Intent**: Probe the live site without creating data, so a broken build or config is caught right after a deploy.

**Contract**:
- `BASE_URL=<url> npm run health-check`. Checks, with `redirect: "manual"`:
  - `GET /` → 200;
  - `GET /auth/signin` → 200;
  - `GET /dashboard` → 3xx with a `location` containing `/auth/signin`.
- Retries the whole set up to `HEALTH_RETRIES` times (default 5, 5 s apart), to absorb edge propagation.
- Exits 0 when all checks pass, otherwise 1 with one line per failed check.
- Optional `HEALTH_EXTRA_PATH`: an extra path that must return 200. The rollback drill sets it to a missing path to force a failure.
- Same style as `scripts/smoke.mjs`: plain Node, no dependencies.

#### 2. Deploy workflow

**File**: `.github/workflows/deploy.yml` _(new)_

**Intent**: Run migrations, deploy, verify and roll back on failure, for every green CI run on `main`.

**Contract**:
- **Triggers:**
  - `workflow_run` of `CI`, types `completed`, branches `main`;
  - `workflow_dispatch` with a boolean input `rollback-drill` (default false).
- **Job `deploy`:**
  - `if`: dispatch, or the workflow_run conclusion is `success` and its event is `push`;
  - `environment: { name: production, url: ${{ vars.PRODUCTION_URL }} }`;
  - `permissions: contents: read`;
  - `concurrency: { group: production, cancel-in-progress: false }`.
- **Steps:**
  1. checkout `workflow_run.head_sha` (dispatch: `github.sha`), with `persist-credentials: false`;
  2. setup-node from `.nvmrc`, then `npm ci`;
  3. `npm run build`, with env `SUPABASE_URL`/`SUPABASE_KEY` from secrets;
  4. supabase/setup-cli;
  5. link the project, then `supabase db push --dry-run`, then `supabase db push`;
  6. record the active Worker version ID (step output);
  7. `npx wrangler deploy`;
  8. `npm run health-check` with `BASE_URL: ${{ vars.PRODUCTION_URL }}`; when `rollback-drill` is set, also with `HEALTH_EXTRA_PATH: /__rollback-drill`;
  9. `if: failure() && <health-check step failed>`: `wrangler rollback <recorded id>` with a message naming the run, then fail.
- **Secrets** (Environment `production`): `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_REF`, `SUPABASE_URL`, `SUPABASE_KEY`.
- **Variable:** `PRODUCTION_URL`.
- Third-party actions are pinned to commit SHAs, verified with `gh api`.

#### 3. Docs

**File**: `CLAUDE.md` (permanent part: the "CI" section and a new "Deploy" section), `context/foundation/infrastructure.md`, `README.md` ("Deployment")

**Intent**: Record how production is deployed now, what it needs and the accepted-risk exception.

**Contract**:
- The deploy flow and the secrets/variable list.
- "Migrations must be backward-compatible with the previous release, because rollback reverts only code."
- The rollback drill.
- The accepted-risk note pointing at this plan.
- `infrastructure.md`: update the "CI/CD pipeline setup" open item and the rollback lines (76, 88) with the confirmed `wrangler rollback` usage.

### Success Criteria:

#### Automated Verification:

- Workflow YAML parses: `npx --yes -p yaml node -e` load of `.github/workflows/deploy.yml`
- No `${{ secrets.* }}` inside any `run:` block in `deploy.yml`: grep check returns nothing
- Repo lint passes: `npm run lint`
- Health check passes against a local production preview: `npm run build && npm run preview` in the background, then `BASE_URL=http://localhost:4321 npm run health-check` exits 0
- Health check fails on a forced bad path: the same with `HEALTH_EXTRA_PATH=/__rollback-drill` exits 1

#### Manual Verification:

- Wrangler rollback and deployments flags used in the workflow match `npx wrangler rollback --help` / `npx wrangler deployments list --help` output

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Production go-live

### Overview

Human-only setup and the first real deploys. No code is expected; a fix discovered here gets its own commit.

### Changes Required:

#### 1. Credentials and environment

**File**: none (GitHub and Cloudflare settings)

**Intent**: Give the Deploy job what it needs, scoped as tightly as the owner's decision allows.

**Contract**:
- The human creates the GitHub Environment `production`, restricted to the `main` branch, and adds the secrets and the `PRODUCTION_URL` variable listed in Phase 1.
- The Cloudflare token comes from the "Edit Cloudflare Workers" template, limited to this account and Worker. The agent never sees token values.

### Success Criteria:

#### Automated Verification:

- None (no code)

#### Manual Verification:

- Environment `production` with all secrets and `PRODUCTION_URL` exists
- Merging the Phase 1 PR triggers Deploy after CI; the run is green and the health check passes on production
- Merging #11 runs the dry-run, applies both S-08 migrations, deploys and passes the health check; S-08 works on production
- Rollback drill (`workflow_dispatch` with `rollback-drill: true`) rolls back to the previous version and the run is red; production still serves the previous version

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- None. The health check is a thin script, verified by running it against a local preview (pass and forced fail).

### Integration Tests:

- Phase 2 real deploys are the end-to-end tests: first deploy, a deploy with migrations, and the rollback drill.

### Manual Testing Steps:

1. Local preview: the health check passes; with the drill path it fails.
2. First deploy after merge: green, with the URL shown on the Environment.
3. #11 merge: migrations in the log, S-08 works on production.
4. Rollback drill: red run, the previous version serves traffic.

## Performance Considerations

A deploy adds one build (~1–2 min), the Supabase CLI setup and a health check (≤ 30 s with retries). Deploys queue via `concurrency`.

## Migration Notes

Migrations now run automatically on merge, so the "backward-compatible migrations" rule becomes mandatory. #11 is the first change to exercise it.

## References

- `context/foundation/infrastructure.md` (deploy, secrets, rollback, approval)
- `.github/workflows/ci.yml`, `scripts/smoke.mjs`
- Archived `ci-cd-code-review` (pattern for SHA-pinned actions and env-only secrets)

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Deploy pipeline

#### Automated

- [x] 1.1 Workflow YAML parses — 1c13598
- [x] 1.2 No secrets interpolated inside `run:` blocks — 1c13598
- [x] 1.3 Repo lint passes — 1c13598
- [x] 1.4 Health check passes against a local production preview — 1c13598
- [x] 1.5 Health check fails on a forced bad path — 1c13598

#### Manual

- [x] 1.6 Wrangler rollback/deployments flags match the installed CLI help — 1c13598

### Phase 2: Production go-live

#### Manual

- [ ] 2.1 Environment `production` with all secrets and `PRODUCTION_URL` exists
- [ ] 2.2 First deploy after merging the Phase 1 PR is green
- [ ] 2.3 Merging #11 applies the S-08 migrations, deploys and passes the health check
- [ ] 2.4 Rollback drill rolls back and the previous version serves traffic
