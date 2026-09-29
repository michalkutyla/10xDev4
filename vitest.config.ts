import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

// Standalone on purpose: tests talk to Supabase directly and do not use `astro:env`,
// so the Astro config is not loaded here.
export default defineConfig(({ mode }) => ({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Expose all `.env` vars (not only `VITE_`-prefixed ones) as `process.env` in tests.
    env: loadEnv(mode, process.cwd(), ""),
  },
}));
