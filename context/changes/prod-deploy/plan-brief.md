# Automatic Production Deploy — Plan Brief

> Full plan: `context/changes/prod-deploy/plan.md`

## What & Why

Every merge to `main` that passes CI should reach production by itself, with no hand-run `wrangler deploy` and no forgotten migrations. The merge is the approval.

## Starting Point

The Worker `doodle-fam` is deployed by hand, and migrations are pushed by hand. CI (`ci.yml`) already verifies every commit on `main`.

## Desired End State

After a green CI run on `main`, the workflow "Deploy" does the following in the GitHub Environment `production`:

1. applies the Supabase migrations, with a logged dry-run first;
2. deploys the Worker;
3. health-checks the live site;
4. rolls the code back automatically if the check fails.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Migrations | Pipeline runs `supabase db push` (`SUPABASE_ACCESS_TOKEN` + project ref) | Owner wants fully automatic; accepted risk vs the CLAUDE.md token rules |
| Approval | Merge = approval, Environment `production` without reviewers | The owner is the only merger; real CD |
| Post-deploy check | Light health check (`/`, `/auth/signin`, `/dashboard` redirect) | Catches broken deploys without writing data |
| Failure handling | Automatic `wrangler rollback` to the recorded previous version | Production recovers in seconds; schema stays |
| Trigger | `workflow_run` after `CI` on `main` | Deploys exactly the commit CI verified |
| Rollout order | Workflow first, then #11 through it | #11 is the first real migration test |

## Scope

**In scope:**
- `scripts/health-check.mjs`;
- `.github/workflows/deploy.yml` (with a rollback drill);
- docs (`CLAUDE.md`, `infrastructure.md`, README);
- go-live by the human.

**Out of scope:**
- preview deploys;
- a migration gate;
- migration rollback;
- a full smoke on production;
- changes to `ci.yml`.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Deploy pipeline | Health check, Deploy workflow, docs | Wrangler rollback flags differ from the docs |
| 2. Production go-live | Secrets, first deploy, #11 migrations, rollback drill | A migration that is not backward-compatible meets rolled-back code |

**Prerequisites:** the human creates the `production` Environment with the Cloudflare and Supabase secrets and `PRODUCTION_URL` before Phase 2.
