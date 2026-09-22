---
starter_id: 10x-astro-starter
package_manager: npm
project_name: doodle-fam
hints:
  language_family: js
  team_size: solo
  deployment_target: cloudflare-workers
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
---

## Why this stack

DoodleFam is a solo-creator web app with a 3-week after-hours timeline, must-have
auth, per-user data/image isolation, and an AI generate+judge verification loop
run synchronously in-request (no background job system needed for MVP). Astro +
Supabase + Cloudflare is the recommended default for `(web-app, js)`, clears all
four agent-friendly gates, and ships auth, Postgres, and image storage out of the
box — directly matching the PRD's guardrails around isolation and controlled
retry cost. Bootstrapper confidence is first-class. Deployment defaults to
Cloudflare Workers (static assets, `wrangler deploy`) as the starter ships; the edge runtime's execution-time
limits are a known constraint to watch given the synchronous retry loop, with
Fly as a documented fallback if needed. CI runs on GitHub Actions with
auto-deploy-on-merge, the standard shape for a solo project.
