---
change_id: prod-deploy
title: Automatic Cloudflare Workers production deploy after merge to main
status: implementing
created: 2026-12-29
updated: 2026-12-30
archived_at: null
---

## Notes

automatic Cloudflare Workers production deploy after merge to main

- 2026-12-30, first real Deploy run (52816595469) failed at migrations twice: first a wrong `SUPABASE_ACCESS_TOKEN` format, then "IPv6 is not supported" (the direct DB host is IPv6-only; GitHub runners are IPv4). Owner decision: switch to `supabase db push --db-url "$SUPABASE_DB_URL"` (session pooler, IPv4). This drops `supabase link`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF` and `SUPABASE_DB_PASSWORD`, and narrows the accepted risk in plan.md: the pipeline no longer holds an account-wide token, only this project's DB URL.
