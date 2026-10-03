// F-02 spike client: signs in with an existing account and calls POST /api/spike/generate.
// Zero dependencies on purpose; same form-POST + cookie-jar handling as scripts/smoke.mjs.
// Every request sends `Origin`, because Astro's checkOrigin rejects cross-origin form/multipart POSTs with 403.

import { readFile } from "node:fs/promises";
import path from "node:path";

const REFERENCE_MEDIA_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};
// Generate + judge takes 10-120 s; leave headroom so the client never gives up before the Worker does.
const SPIKE_TIMEOUT_MS = 180_000;

function storeCookies(jar, response) {
  for (const raw of response.headers.getSetCookie()) {
    const [pair, ...attrs] = raw.split(";");
    const [name, ...rest] = pair.split("=");
    const expired = attrs.some((a) => /max-age=0/i.test(a.trim()));
    if (expired) jar.delete(name.trim());
    else jar.set(name.trim(), rest.join("="));
  }
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

/**
 * Signs in with an existing account (hosted signup may require email confirmation).
 * Returns a session: the cookie jar plus the base URL it belongs to.
 */
export async function signIn(baseUrl, email, password) {
  const origin = new URL(baseUrl).origin;
  const jar = new Map();
  const response = await fetch(new URL("/api/auth/signin", origin), {
    method: "POST",
    redirect: "manual",
    headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email, password }).toString(),
  });
  storeCookies(jar, response);

  const location = response.headers.get("location") ?? "";
  if (response.status !== 302 || location.includes("/auth/signin")) {
    const error = new URL(location || "/", origin).searchParams.get("error");
    throw new Error(`Sign-in failed (${response.status} ${location})${error ? `: ${error}` : ""}`);
  }
  if (jar.size === 0) {
    throw new Error("Sign-in returned no session cookies");
  }
  return { baseUrl: origin, jar };
}

/**
 * Sends one reference image + scene prompt to the spike endpoint.
 * Returns `{ status, ok, body, wallMs }`; `body` is the parsed JSON (or `{ raw }` when it is not JSON).
 */
export async function callSpike(session, { referencePath, scenePrompt, generatorModel }) {
  const mediaType = REFERENCE_MEDIA_TYPES[path.extname(referencePath).toLowerCase()];
  if (!mediaType) {
    throw new Error(`Unsupported reference extension: ${referencePath} (use .png, .jpg, .jpeg or .webp)`);
  }
  const bytes = await readFile(referencePath);

  const form = new FormData();
  form.append("reference", new Blob([bytes], { type: mediaType }), path.basename(referencePath));
  form.append("scenePrompt", scenePrompt);
  if (generatorModel) form.append("generatorModel", generatorModel);

  const startedAt = Date.now();
  const response = await fetch(new URL("/api/spike/generate", session.baseUrl), {
    method: "POST",
    redirect: "manual",
    headers: { Cookie: cookieHeader(session.jar), Origin: session.baseUrl },
    body: form,
    signal: AbortSignal.timeout(SPIKE_TIMEOUT_MS),
  });
  storeCookies(session.jar, response);
  const text = await response.text();
  const wallMs = Date.now() - startedAt;

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 500) };
  }
  return { status: response.status, ok: response.status === 200, body, wallMs };
}
