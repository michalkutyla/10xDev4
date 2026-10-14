---
change_id: testing-route-cost-guards
title: Test Phase 1 — route cost and outcome guards (integration)
status: archived
created: 2026-10-12
updated: 2026-10-14
archived_at: 2026-10-14T04:21:32Z
---

## Notes

Open a change folder for rollout Phase 1 of context/foundation/test-plan.md: "Route cost and outcome guards".
Risks covered: #1 (scene request through the real API route exceeds the 3-attempt or 60/day budget -> uncapped OpenRouter spend), #2 (all attempts rejected, yet an image is returned or a scenes record saved), #4 (abuse: concurrent requests or deleting/backdating own attempt records bypass the budget). Test types planned: integration (route + local Supabase + provider stubbed at the fetch edge).
Risk response intent:
- #1: a user at the daily limit gets 429 through the route with zero provider calls; one request never makes more than 3 generate calls.
- #2: after all rejects -> 422 no_matching_result, no scenes row, no stored scene file, failure message instead of an image.
- #4: N concurrent requests at limit-1 cannot collectively exceed the limit; the user's session cannot delete or backdate attempt records.
After creating the folder, follow the downstream continuation rule.
