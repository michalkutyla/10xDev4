---
project: doodle-fam
researched_at: 2026-09-20
recommended_platform: Cloudflare Workers (with static assets)
runner_up: Railway
context_type: mvp
tech_stack:
  language: JavaScript / TypeScript (Node 22)
  framework: Astro 7.3 (output: server) + React islands, Supabase (external)
  runtime: Cloudflare Workers via @astrojs/cloudflare 14.3, wrangler 4.x
---

## Recommendation

**Deploy on Cloudflare Workers (with static assets), using the Workers Paid plan ($5/month).**

The repo already ships `@astrojs/cloudflare` and `wrangler.jsonc`, so this is the only candidate needing zero re-platforming. Wall-clock time for an HTTP request is not capped while the client stays connected and time spent awaiting `fetch` does not count as CPU, so the 30-120 s generate+judge loop is viable. Interview answers (persistent connections = yes, cost/DX neutral, no familiarity, single region, co-location preferred) did not overturn this: Cloudflare offers bindings and Hyperdrive for co-location, and single-region preference removed the only argument for a region-pinned host.

Note: `@astrojs/cloudflare` v13+ is Workers-only. The deploy command is `wrangler deploy`, **not** `wrangler pages deploy`. `tech-stack.md` still says `deployment_target: cloudflare-pages` and should be corrected.

## Platform Comparison

Hard filters (interview Q1 = persistent connections required): Netlify dropped (60 s function limit, background functions return 202 immediately). Vercel dropped as serverless-only (WebSockets are only in public beta since 2026-06-22; Pro would fit the loop technically at 800 s but needs an adapter swap and $20/seat).

| Platform | CLI-first | Managed/Serverless | Agent-readable docs | Stable deploy API | MCP / Integration |
|---|---|---|---|---|---|
| Cloudflare Workers | Pass | Pass | Pass | Pass (rollback command unconfirmed) | Pass (beta status unchecked) |
| Railway | Pass | Pass | Pass | Partial (no CLI rollback found) | Partial (MCP beta) |
| Fly.io | Pass | Partial (Docker/VMs) | Pass | Pass | Partial (experimental) |
| Render | Partial (no CLI rollback found) | Pass | Pass | Partial | Partial (MCP beta) |
| Vercel | dropped by filter | | | | (MCP beta) |
| Netlify | dropped by filter | | | | |

All statuses checked 2026-09-20 from vendor docs; several agent reports flagged unverified points (listed in the risk register).

### Shortlisted Platforms

#### 1. Cloudflare Workers (Recommended)

No migration; `astro dev`/`astro preview` run in real `workerd` (GA), so local behavior matches production. Paid plan at $5/month covers 10k-100k requests. Paid CPU defaults to 30 s (configurable to 5 min), 10,000 subrequests. `llms.txt` and official MCP servers (Docs, Bindings, Builds, Observability) exist. Hyperdrive (GA) is available for external Postgres, though supabase-js over HTTP does not need it.

#### 2. Railway

Persistent Node process, HTTP requests up to 15 min (5 min idle), Railpack builds without a Dockerfile, `llms.txt`, ~$5-10/month (agent estimate, unsourced). Gap: requires swapping to `@astrojs/node`, no dedicated CLI rollback, MCP is beta, co-location only partial since Supabase stays external.

#### 3. Fly.io

Full Node process, `fly launch` generates a Dockerfile, ~$3-8/month. Gap: fly-proxy closes connections after 60 s of silence (handler must stream bytes at least every ~30 s; evidence is 2022-2023 forum posts), Docker/VM operational surface, no free tier, MCP experimental.

## Anti-Bias Cross-Check: Cloudflare Workers

### Devil's Advocate — Weaknesses

1. The Free plan cannot run the retry loop: 50 subrequests and 10 ms CPU per request. Workers Paid is mandatory from day one.
2. The loop lives only as long as the client connection. `waitUntil` grants just 30 s after the response, so a closed tab cancels the request while the image API keeps billing.
3. Reference image plus several generated images buffered in one isolate may hit the Worker memory limit (believed ~128 MB, not confirmed in research; verify).
4. `wrangler rollback` was not confirmed in the docs fetched, and Supabase migrations do not roll back with code.
5. Worker runs at the edge while Supabase sits in one region; every DB/auth call pays cross-region latency unless Smart Placement or a nearby Supabase region is used.

### Pre-Mortem — How This Could Fail

The team shipped the generate+judge loop as one synchronous request. Locally everything worked, and on the Free plan retries hit the subrequest cap, so they upgraded to Paid. Users on phones closed the tab mid-generation; the Worker was cancelled but the image API kept charging, and no job state lived in the database. The retry limit was enforced only in the client, so refreshing the page reset the budget. Larger reference images triggered memory errors that never appeared in dev. A bad deploy needed a rollback, but the schema change had already run, so old code met the new schema. Within weeks API spend and complaints about dropped generations forced a rewrite onto Queues/Workflows, which meant rebuilding the core feature during the three-week window.

### Unknown Unknowns

- `@astrojs/cloudflare` v13+ dropped Pages: `wrangler deploy` only, and `tech-stack.md` still names Pages.
- `Astro.locals.runtime` was removed; use `Astro.locals.cfContext` and `cloudflare:workers`/`astro:env/server` for env.
- `astro:env` secrets are validated at build time, so CI needs values (already provided via GitHub secrets in `ci.yml`).
- `wrangler.jsonc` still has the starter name `10x-astro-starter`; rename before the first deploy.
- Interview answered "persistent connections = yes", but `tech-stack.md` has `has_realtime: false`. The design needs long HTTP requests, not WebSockets; keep it that way to avoid Durable Objects.

## Operational Story

- **Preview deploys**: not configured. `wrangler versions upload` creates non-production versions with preview URLs; add branch/PR previews later. Preview URLs are public unless protected with Cloudflare Access.
- **Secrets**: `wrangler secret put SUPABASE_URL` / `SUPABASE_KEY` (Workers Secrets) for production; `.dev.vars` locally (gitignored); GitHub Secrets for the CI build. Rotate by re-running `wrangler secret put`.
- **Rollback**: confirmed with wrangler 4.131 (2026-12-29): `npx wrangler deployments status --json` gives the live version (`versions[].version_id`), and `npx wrangler rollback <version-id> --message "<reason>" --yes` rolls back non-interactively. The Deploy workflow (`.github/workflows/deploy.yml`) records the live version before `wrangler deploy` and rolls back to it when `npm run health-check` fails. Time-to-revert is seconds; database migrations are not reverted, so they must be backward-compatible with the previous release.
- **Approval**: production deploy, secret rotation, and project deletion are human-approved. The agent may run local build, `astro check`, and `wrangler versions upload` unattended. Use an API token scoped to this one Worker (no DNS, no billing).
- **Logs**: `wrangler tail --format json` for live logs; `observability.enabled` is already true in `wrangler.jsonc`. Cloudflare Observability MCP is an option later.

## Risk Register

| Risk | Source | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| Free plan breaks the retry loop (50 subrequests, 10 ms CPU) | Devil's advocate | H | H | Subscribe to Workers Paid before first production test |
| Closed tab cancels generation but API cost continues | Pre-mortem | H | M | Enforce retry cap server-side, persist job state in Supabase, stream progress bytes |
| Memory limit hit with multiple image buffers | Devil's advocate | M | M | Verify limit; stream/resize images, keep at most one generated image in memory |
| Retry budget bypass via refresh | Pre-mortem | M | H | Store attempt counter in DB per scene |
| DB migrations not reverted by a code rollback | Devil's advocate | M | M | `wrangler rollback <version-id> --yes` confirmed and automated in the Deploy workflow; write backward-compatible migrations |
| Edge-to-Supabase latency | Devil's advocate | M | L | Choose Supabase region near users; consider Smart Placement |
| Pages vs Workers mismatch in docs/tech-stack | Unknown unknowns | H | L | Update `tech-stack.md`; use `wrangler deploy` only |
| Starter Worker name and `Astro.locals.runtime` leftovers | Unknown unknowns | M | L | Rename in `wrangler.jsonc`; grep for `locals.runtime` |
| Cloudflare MCP and Workflows GA status unchecked | Research finding | M | L | Check status before depending on either |
| Supabase SSR cookie behavior on Workers not researched | Research finding | M | M | Covered by `npm run smoke`; run against a deployed preview |
| Fallback requires adapter swap (Railway/Fly) | Research finding | L | M | Keep long-running logic in `src/lib/services/` free of Workers-specific APIs |

## Getting Started

1. Rename the Worker in `wrangler.jsonc` (`name`) from `10x-astro-starter` to `doodle-fam`.
2. Develop with `npm run dev` (Astro 7 + Cloudflare adapter runs in workerd; no separate `wrangler dev` needed).
3. Authenticate scoped: `npx wrangler login`, or a `CLOUDFLARE_API_TOKEN` limited to this Worker.
4. Set production secrets: `npx wrangler secret put SUPABASE_URL` and `npx wrangler secret put SUPABASE_KEY`.
5. Build and deploy: `npm run build && npx wrangler deploy` (not `wrangler pages deploy`). Verify with `BASE_URL=<worker-url> npm run smoke` and `npx wrangler tail`.

## Out of Scope

The following were not evaluated in this research:
- Docker image configuration
- CI/CD pipeline setup (since done: `.github/workflows/deploy.yml`, see the "Deploy" section of `CLAUDE.md`)
- Production-scale architecture (multi-region, HA, DR)
