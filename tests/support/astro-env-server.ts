// Stand-in for Astro's `astro:env/server` virtual module in Vitest (aliased in `vitest.config.ts`).
// Supabase settings come from `.env` (loaded into `process.env` by the Vitest config); the OpenRouter key is a
// dummy, so the route's "not configured" guard passes while every provider call is stubbed by the test.

export const SUPABASE_URL = process.env.SUPABASE_URL;
export const SUPABASE_KEY = process.env.SUPABASE_KEY;
export const OPENROUTER_API_KEY = "test-openrouter-key";
// Unset: route tests stub `fetch` at the real OpenRouter URL.
export const OPENROUTER_BASE_URL: string | undefined = undefined;
export const SPIKE_ENABLED = false;
