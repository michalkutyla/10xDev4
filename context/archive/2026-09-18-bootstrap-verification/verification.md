---
bootstrapped_at: 2026-09-18T19:14:21Z
starter_id: 10x-astro-starter
starter_name: "10x Astro Starter (Astro + Supabase + Cloudflare)"
project_name: doodle-fam
language_family: js
package_manager: npm
cwd_strategy: git-clone
bootstrapper_confidence: first-class
phase_3_status: ok
audit_command: "npm audit --json"
---

## Hand-off

```yaml
starter_id: 10x-astro-starter
package_manager: npm
project_name: doodle-fam
hints:
  language_family: js
  team_size: solo
  deployment_target: cloudflare-pages
  ci_provider: github-actions
  ci_default_flow: auto-deploy-on-merge
  bootstrapper_confidence: first-class
  path_taken: standard
  quality_override: false
  self_check_answers: null
  has_auth: true
  has_payments: false
  has_realtime: false
  has_ai: true
  has_background_jobs: false
```

### Why this stack

DoodleFam is a solo-creator web app with a 3-week after-hours timeline, must-have
auth, per-user data/image isolation, and an AI generate+judge verification loop
run synchronously in-request (no background job system needed for MVP). Astro +
Supabase + Cloudflare is the recommended default for `(web-app, js)`, clears all
four agent-friendly gates, and ships auth, Postgres, and image storage out of the
box — directly matching the PRD's guardrails around isolation and controlled
retry cost. Bootstrapper confidence is first-class. Deployment defaults to
Cloudflare Pages/Workers as the starter ships; the edge runtime's execution-time
limits are a known constraint to watch given the synchronous retry loop, with
Fly as a documented fallback if needed. CI runs on GitHub Actions with
auto-deploy-on-merge, the standard shape for a solo project.

## Pre-scaffold verification

| Signal      | Value    | Severity | Notes                                                             |
| ----------- | -------- | -------- | ------------------------------------------------------------------ |
| npm package | not run  | n/a      | `cmd_template` starts with `git clone`; no npm package to resolve  |
| GitHub repo | not run  | n/a      | network/`gh` unavailable in this environment — recency check could not complete |

## Scaffold log

**Resolved invocation**: `git clone https://github.com/przeprogramowani/10x-astro-starter .bootstrap-scaffold && cd .bootstrap-scaffold && npm install`
**Strategy**: git-clone
**Exit code**: 0
**Files moved**: 20 top-level entries (`.env.example`, `.github/`, `.husky/`, `.nvmrc`, `.prettierrc.json`, `.vscode/`, `AGENTS.md`, `astro.config.mjs`, `components.json`, `eslint.config.js`, `node_modules/`, `package-lock.json`, `package.json`, `public/`, `README.md`, `scripts/`, `src/`, `supabase/`, `tsconfig.json`, `wrangler.jsonc`)
**Conflicts (.scaffold siblings)**: `CLAUDE.md.scaffold` (cwd's existing `CLAUDE.md` — the 10xDevs skill-instructions file — was preserved as-is)
**.gitignore handling**: append-merged (existing OS-noise lines kept first, then starter's JS/Astro/Cloudflare lines de-duped and appended under a `# from 10x-astro-starter` separator)
**.bootstrap-scaffold cleanup**: deleted (cloned `.git/` removed before move-up, per the git-clone strategy)

Note: `AGENTS.md` is a symlink shipped by the starter, pointing at the relative path `CLAUDE.md`. Since it didn't conflict with anything already in cwd, it moved silently — but because cwd already had its own `CLAUDE.md` (which won the conflict), the symlink now resolves to that pre-existing `CLAUDE.md` rather than the starter's version (parked at `CLAUDE.md.scaffold`). Worth a manual look before relying on `AGENTS.md`.

## Post-scaffold audit

**Tool**: npm audit --json
**Summary**: 0 CRITICAL, 0 HIGH, 0 MODERATE, 0 LOW
**Direct vs transitive**: not applicable — clean tree (0 vulnerabilities across 804 total dependencies: 377 prod, 269 dev, 167 optional)

No findings in any severity tier.

## Hints recorded but not acted on

| Hint                     | Value              |
| ------------------------ | ------------------ |
| bootstrapper_confidence  | first-class         |
| quality_override         | false               |
| path_taken               | standard            |
| self_check_answers       | null                |
| team_size                | solo                |
| deployment_target        | cloudflare-pages    |
| ci_provider              | github-actions      |
| ci_default_flow          | auto-deploy-on-merge|
| has_auth                 | true                |
| has_payments             | false               |
| has_realtime             | false               |
| has_ai                   | true                |
| has_background_jobs      | false               |

## Next steps

Next: a future skill will set up agent context (CLAUDE.md, AGENTS.md). For now, your project is scaffolded and verified — happy hacking.

Useful manual steps in the meantime:
- `git init` (if you have not already) to start your own repo history.
- Review the `.scaffold` sibling (`CLAUDE.md.scaffold`) and decide which version of that file to keep — you may want to merge the starter's project-specific guidance into your existing `CLAUDE.md`.
- Fix the `AGENTS.md` symlink if you want it to point at the starter's own `CLAUDE.md` content instead of your existing one (see the note in the Scaffold log above).
- Address audit findings per your project's risk tolerance — none found this run, but re-run `npm audit` periodically as dependencies evolve.
- Copy `.env.example` to `.env` and fill in your Supabase/Cloudflare credentials before running the dev server.
