import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

// Standalone on purpose: the Astro config is not loaded here. Route tests import `src/pages/api/**`, so the
// `@/` alias and the `astro:env/server` virtual module are resolved by hand (the latter to a test module).
export default defineConfig(({ mode }) => ({
  resolve: {
    alias: [
      {
        find: /^astro:env\/server$/,
        replacement: fileURLToPath(new URL("./tests/support/astro-env-server.ts", import.meta.url)),
      },
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
    ],
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Expose all `.env` vars (not only `VITE_`-prefixed ones) as `process.env` in tests.
    env: loadEnv(mode, process.cwd(), ""),
  },
}));
