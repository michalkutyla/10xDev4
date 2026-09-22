# First deployment: doodle-fam on Cloudflare Workers

## Context
`infrastructure.md` recommends Cloudflare Workers (static assets) with Supabase external. The stack (Astro 7 + `@astrojs/cloudflare` 14) is Workers-only, so the command is `wrangler deploy`, never `wrangler pages deploy`. `tech-stack.md` wrongly says `cloudflare-pages`. Current state: wrangler 4.131.1 installed, **not authenticated**, Worker still named `10x-astro-starter`, no `context/deployment/`, no `locals.runtime` leftovers, `wrangler rollback` confirmed to exist. No migrations needed (Supabase Auth only).

## Steps

### A. Manual gates (human)
1. Cloudflare account; subscribe to **Workers Paid ($5/mo)** (Free plan breaks the retry loop: 50 subrequests, 10 ms CPU).
2. Hosted Supabase project (or existing one): note Project URL and anon key. Disable email confirmation or configure SMTP so smoke/sign-up works. Set Auth → URL Configuration Site URL to the Worker URL once known.
3. Auth: `! npx wrangler login` (OAuth). Later, optionally a token scoped to this Worker only.

### B. Automated (agent, after approval)
1. Edit `wrangler.jsonc`: `name` → `doodle-fam`.
2. Fix `context/foundation/tech-stack.md`: `deployment_target: cloudflare-workers`, fix the prose mentioning Pages.
3. `npm ci && npx astro sync && npx astro check && npm run lint`.
4. Build with real values: `SUPABASE_URL`/`SUPABASE_KEY` exported in the shell (build-time validation of `astro:env`; keys are optional in schema, but set them anyway). `npm run build`.
5. First deploy creates the Worker: `npx wrangler deploy`.
6. Secrets (human pastes values; never in chat/repo): `npx wrangler secret put SUPABASE_URL`, `npx wrangler secret put SUPABASE_KEY`. Re-run `wrangler deploy` if the secrets were set after the first deploy so it is picked up (or use `wrangler versions secret put`).
7. Verify: `BASE_URL=https://doodle-fam.<subdomain>.workers.dev npm run smoke`, plus curl `/` and a protected route redirect; `npx wrangler tail --format json` during the run. Confirm `npx wrangler versions list` shows a version for rollback.
8. Write approved plan/results to `context/deployment/deploy-plan.md` (create dir).

### C. Human-only
Production deploy approval, secret rotation, deleting the Worker. No destructive actions by the agent.

## Risks to watch
- Smoke test needs email confirmation off on the hosted Supabase.
- Supabase Site URL/redirects must include the workers.dev URL.
- Edge to Supabase region latency (pick nearby region).
- CI auto-deploy is out of scope for this first deploy.

## Verification
Smoke test passes against the deployed URL; `wrangler tail` shows requests with no errors; sign-up/login works in the browser; `deploy-plan.md` exists.
