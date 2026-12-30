// Health check: read-only probes of a live deployment, run right after `wrangler deploy`.
// Creates no data, so it is safe against production. Zero dependencies on purpose.
// Usage: BASE_URL=https://example.com node scripts/health-check.mjs
// Optional: HEALTH_RETRIES (default 5, 5 s apart) to absorb edge propagation;
// HEALTH_EXTRA_PATH, an extra path that must return 200 (the rollback drill points it at a missing page).

import { setTimeout as sleep } from "node:timers/promises";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:4321").replace(/\/+$/, "");
const RETRIES = Math.max(1, Number.parseInt(process.env.HEALTH_RETRIES ?? "5", 10) || 5);
const RETRY_DELAY_MS = 5000;
const EXTRA_PATH = process.env.HEALTH_EXTRA_PATH;

const checks = [
  ["home renders", "/", { status: 200 }],
  ["sign-in page renders", "/auth/signin", { status: 200 }],
  ["dashboard redirects anonymous user", "/dashboard", { redirect: true, location: "/auth/signin" }],
  ...(EXTRA_PATH ? [[`extra path ${EXTRA_PATH} renders`, EXTRA_PATH, { status: 200 }]] : []),
];

async function probe(path) {
  try {
    const response = await fetch(BASE_URL + path, { redirect: "manual" });
    await response.body?.cancel();
    return { status: response.status, location: response.headers.get("location") ?? "" };
  } catch (error) {
    return { status: 0, location: "", error: error.cause?.message ?? error.message };
  }
}

function passes(actual, expected) {
  if (expected.redirect) {
    return actual.status >= 300 && actual.status < 400 && actual.location.includes(expected.location);
  }
  return actual.status === expected.status;
}

async function runChecks() {
  const failures = [];
  for (const [name, path, expected] of checks) {
    const actual = await probe(path);
    if (!passes(actual, expected)) {
      const want = expected.redirect ? `3xx to ${expected.location}` : String(expected.status);
      const got = actual.error ? `error: ${actual.error}` : `${actual.status} ${actual.location}`.trim();
      failures.push(`FAIL  ${name}  (GET ${path}) -> ${got}; expected ${want}`);
    }
  }
  return failures;
}

let failures = [];
for (let attempt = 1; attempt <= RETRIES; attempt++) {
  failures = await runChecks();
  if (failures.length === 0) {
    console.log(`All ${checks.length} health checks passed against ${BASE_URL} (attempt ${attempt}/${RETRIES})`);
    process.exit(0);
  }
  console.log(`Attempt ${attempt}/${RETRIES}: ${failures.length} check(s) failed`);
  if (attempt < RETRIES) await sleep(RETRY_DELAY_MS);
}

for (const line of failures) console.log(line);
console.log(`\n${failures.length} health check(s) failed against ${BASE_URL}`);
process.exit(1);
