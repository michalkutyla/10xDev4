// Runs between `npm run build` and `npm run preview` in the E2E webServer command (playwright.config.ts).
// The Cloudflare preview runs in workerd and reads `dist/server/.dev.vars` (a copy of `.dev.vars` made at build
// time), not the process env. Appending here points only this E2E build at the OpenRouter mock; dev and deploys
// keep the real API. Later duplicates win in that file, so the dummy key also keeps the real one from being sent.
import { appendFileSync, existsSync } from "node:fs";
import process from "node:process";

const DEV_VARS = "dist/server/.dev.vars";
const mockUrl = process.env.OPENROUTER_MOCK_URL;
if (!mockUrl) throw new Error("OPENROUTER_MOCK_URL is not set");
if (!existsSync(DEV_VARS)) throw new Error(`${DEV_VARS} is missing - did the build run?`);

appendFileSync(DEV_VARS, `\nOPENROUTER_BASE_URL=${mockUrl}\nOPENROUTER_API_KEY=e2e-mock-key\n`);
