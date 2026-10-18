import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

// Local secrets (E2E_USERNAME, E2E_PASSWORD, E2E_PORT) come from the gitignored .env.
// The Cloudflare preview itself reads SUPABASE_URL / SUPABASE_KEY from .dev.vars.
// In CI the files are absent and the variables come from the job.
if (existsSync(".env")) process.loadEnvFile(".env");

// 4321 is the Astro default for `astro preview` (no server.port in astro.config.mjs).
// E2E_PORT overrides it when that port is taken on this machine.
const PORT = Number(process.env.E2E_PORT ?? 4321);
const baseURL = `http://localhost:${PORT}`;
// The app calls OpenRouter server-side, so page.route() can't catch it: E2E builds talk to this local mock.
const MOCK_PORT = Number(process.env.E2E_OPENROUTER_MOCK_PORT ?? 3199);
const MOCK_URL = `http://localhost:${MOCK_PORT}`;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: "html",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /.*\.setup\.ts/ },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], storageState: "playwright/.auth/user.json" },
      dependencies: ["setup"],
    },
  ],
  webServer: [
    {
      // OpenRouter mock (tests/e2e/mocks/openrouter-mock.mjs); must start before the app entry.
      command: "node tests/e2e/mocks/openrouter-mock.mjs",
      env: { OPENROUTER_MOCK_PORT: String(MOCK_PORT) },
      url: MOCK_URL,
      reuseExistingServer: !process.env.CI,
    },
    {
      // Production-like build + preview, on the port above. The step in between points this build at the mock.
      command: `npm run build && node tests/e2e/mocks/point-build-at-mock.mjs && npm run preview -- --port ${PORT}`,
      url: baseURL,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      // Astro 7 moves `astro preview` into a background daemon when it detects an agent; keep it in the foreground.
      env: { ASTRO_PREVIEW_BACKGROUND: "1", OPENROUTER_MOCK_URL: MOCK_URL },
    },
  ],
});
