// Local stand-in for OpenRouter during E2E runs. The app calls OpenRouter server-side, so page.route() can't
// intercept it; the E2E build points OPENROUTER_BASE_URL here instead (see playwright.config.ts).
//
// - POST /images: returns ACCEPT_PNG, or REJECT_PNG when the scene prompt contains REJECT_MARKER.
// - POST /chat/completions (judge): every feature "match" for ACCEPT_PNG; "mismatch" on hair (a critical
//   feature) for REJECT_PNG, so the app's verdict rule rejects it.
// - GET (any path): 200, so Playwright's webServer url check knows the mock is up.
// - Anything else: 503.
import { Buffer } from "node:buffer";
import console from "node:console";
import { createServer } from "node:http";
import process from "node:process";

const PORT = Number(process.env.OPENROUTER_MOCK_PORT ?? 3199);
const REJECT_MARKER = "[e2e:judge-rejects]";
// 8x8 solid-colour PNGs: green (accepted) and red (rejected).
const ACCEPT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQWxCFFTEMLQkAS11GAWPVZ1cAAAAASUVORK5CYII=";
const REJECT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4oaGBFTEMLQkAgl1GAWqNFmsAAAAASUVORK5CYII=";
const FEATURES = ["hair", "face", "eyes", "skin", "outfit", "accessories", "proportions"];

/**
 * @param {import("node:http").ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

/** @param {boolean} rejected */
function judgeContent(rejected) {
  const checks = Object.fromEntries(
    FEATURES.map((feature) => [
      feature,
      rejected && feature === "hair"
        ? { result: "mismatch", evidence: "E2E mock: hair differs" }
        : { result: "match", evidence: "E2E mock: same" },
    ]),
  );
  return JSON.stringify({ checks, summary: rejected ? "E2E mock: rejected" : "E2E mock: accepted" });
}

/**
 * The judge's candidate image: the second image_url of the first message.
 * @param {{ messages?: { content?: { image_url?: { url?: string } }[] }[] }} body
 */
function judgeCandidate(body) {
  return body.messages?.[0]?.content?.[1]?.image_url?.url ?? "";
}

/**
 * @param {string} method
 * @param {string} path
 * @param {string} rawBody
 * @returns {[number, unknown]}
 */
function respond(method, path, rawBody) {
  if (method === "GET") return [200, { ok: true }];
  if (method !== "POST") return [503, { error: { message: "E2E mock: unsupported method" } }];

  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return [400, { error: { message: "E2E mock: body is not JSON" } }];
  }
  if (typeof parsed !== "object" || parsed === null) {
    return [400, { error: { message: "E2E mock: body is not a JSON object" } }];
  }
  const body = /** @type {Record<string, unknown>} */ (parsed);

  if (path.endsWith("/images")) {
    const rejected = typeof body.prompt === "string" && body.prompt.includes(REJECT_MARKER);
    return [
      200,
      {
        id: `e2e-gen-${Date.now()}`,
        data: [{ b64_json: rejected ? REJECT_PNG : ACCEPT_PNG, media_type: "image/png" }],
        usage: { cost: 0 },
      },
    ];
  }

  if (path.endsWith("/chat/completions")) {
    const rejected = judgeCandidate(body).endsWith(REJECT_PNG);
    return [
      200,
      {
        id: `e2e-judge-${Date.now()}`,
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: judgeContent(rejected) } }],
        usage: { cost: 0 },
      },
    ];
  }

  return [503, { error: { message: `E2E mock: no route for ${path}` } }];
}

const server = createServer((req, res) => {
  /** @type {Buffer[]} */
  const chunks = [];
  req.on("data", (/** @type {Buffer} */ chunk) => {
    chunks.push(chunk);
  });
  req.on("end", () => {
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const [status, body] = respond(method, path, Buffer.concat(chunks).toString("utf8"));
    console.log(`[openrouter-mock] ${method} ${path} -> ${String(status)}`);
    send(res, status, body);
  });
});

server.listen(PORT, () => {
  console.log(`[openrouter-mock] listening on ${String(PORT)}`);
});
