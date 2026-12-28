// Local stand-in for OpenRouter during E2E runs. The app calls OpenRouter server-side, so page.route() can't
// intercept it; the E2E build points OPENROUTER_BASE_URL here instead (see playwright.config.ts).
//
// - POST /images: returns ACCEPT_PNG, or REJECT_PNG when the scene prompt contains REJECT_MARKER. A prompt with
//   `[e2e:judge-rejects:<Name>]` gets REJECT_PNG with a tEXt chunk naming that one character.
// - POST /chat/completions (judge): every feature "match" for ACCEPT_PNG; "mismatch" on hair (a critical
//   feature) for REJECT_PNG, so the app's verdict rule rejects it. A REJECT_PNG that names a character is
//   rejected only by the judge call for that character (the name in the multi-character instruction); every
//   other character's judge call accepts it. A rejecting judge answer is held back for REJECT_DELAY_MS, so
//   the generator's live round status stays on screen long enough for a browser test to see it.
// - GET /__e2e/calls: how many generate and judge calls this mock has answered, so a spec can prove its scene
//   went through the mock and not the real provider (a reused server can skip the prep step).
// - GET (any other path): 200, so Playwright's webServer url check knows the mock is up.
// - Anything else: 503.
import { Buffer } from "node:buffer";
import console from "node:console";
import { createServer } from "node:http";
import process from "node:process";
import { setTimeout } from "node:timers";
import { crc32 } from "node:zlib";

const PORT = Number(process.env.OPENROUTER_MOCK_PORT ?? 3199);
const REJECT_MARKER = "[e2e:judge-rejects]";
const REJECT_ONE_MARKER = /\[e2e:judge-rejects:([^\]]+)\]/;
// tEXt keyword carrying the one character the judge must reject.
const REJECTED_KEYWORD = "e2e-rejected-character";
// Matches `multiCharacterInstruction` in src/lib/services/ai/judge.ts (same pattern as tests/support/route-harness.ts).
const JUDGED_CHARACTER = /Image 1 \(REFERENCE\) shows one character, (.+?)\. Image 2 \(CANDIDATE\)/;
// 8x8 solid-colour PNGs: green (accepted) and red (rejected).
const ACCEPT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQWxCFFTEMLQkAS11GAWPVZ1cAAAAASUVORK5CYII=";
const REJECT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGM4oaGBFTEMLQkAgl1GAWqNFmsAAAAASUVORK5CYII=";
const REJECT_DELAY_MS = 500;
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
 * REJECT_PNG with a tEXt chunk naming the rejected character, inserted before IEND (the last 12 bytes).
 * @param {string} name
 */
function rejectPngFor(name) {
  const png = Buffer.from(REJECT_PNG, "base64");
  const type = Buffer.from("tEXt", "latin1");
  const data = Buffer.from(`${REJECTED_KEYWORD}\0${name}`, "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  const iendAt = png.length - 12;
  return Buffer.concat([png.subarray(0, iendAt), length, type, data, crc, png.subarray(iendAt)]).toString("base64");
}

/**
 * The character named in the candidate's REJECTED_KEYWORD tEXt chunk, or `null`.
 * @param {Buffer} png
 */
function rejectedCharacterIn(png) {
  let offset = 8; // PNG signature
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("latin1", offset + 4, offset + 8);
    if (type === "tEXt") {
      const [keyword, text] = png.toString("latin1", offset + 8, offset + 8 + length).split("\0");
      if (keyword === REJECTED_KEYWORD) return text;
    }
    offset += 12 + length;
  }
  return null;
}

/**
 * The character the multi-character judge instruction names; `null` for the single-character instruction.
 * @param {{ messages?: { content?: { type?: string, text?: string }[] }[] }} body
 */
function judgedCharacter(body) {
  const text = body.messages?.[0]?.content?.find((part) => part.type === "text")?.text ?? "";
  return JUDGED_CHARACTER.exec(text)?.[1] ?? null;
}

/**
 * The judge's candidate image: the second image_url of the first message.
 * @param {{ messages?: { content?: { image_url?: { url?: string } }[] }[] }} body
 */
function judgeCandidate(body) {
  return body.messages?.[0]?.content?.[1]?.image_url?.url ?? "";
}

/** Calls answered so far, by kind; read through GET /__e2e/calls. */
const calls = { generate: 0, judge: 0 };

/**
 * @param {string} method
 * @param {string} path
 * @param {string} rawBody
 * @returns {[number, unknown, number?]} status, body and an optional delay in ms
 */
function respond(method, path, rawBody) {
  if (method === "GET" && path === "/__e2e/calls") return [200, { ...calls }];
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
    const prompt = typeof body.prompt === "string" ? body.prompt : "";
    const rejectOne = REJECT_ONE_MARKER.exec(prompt)?.[1];
    const image = rejectOne ? rejectPngFor(rejectOne) : prompt.includes(REJECT_MARKER) ? REJECT_PNG : ACCEPT_PNG;
    calls.generate += 1;
    return [
      200,
      {
        id: `e2e-gen-${Date.now()}`,
        data: [{ b64_json: image, media_type: "image/png" }],
        usage: { cost: 0 },
      },
    ];
  }

  if (path.endsWith("/chat/completions")) {
    const candidate = Buffer.from(judgeCandidate(body).replace(/^data:[^,]*,/, ""), "base64");
    const rejectedCharacter = rejectedCharacterIn(candidate);
    const rejected = rejectedCharacter
      ? rejectedCharacter === judgedCharacter(body)
      : candidate.equals(Buffer.from(REJECT_PNG, "base64"));
    calls.judge += 1;
    return [
      200,
      {
        id: `e2e-judge-${Date.now()}`,
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: judgeContent(rejected) } }],
        usage: { cost: 0 },
      },
      rejected ? REJECT_DELAY_MS : 0,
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
    const [status, body, delayMs = 0] = respond(method, path, Buffer.concat(chunks).toString("utf8"));
    console.log(`[openrouter-mock] ${method} ${path} -> ${String(status)}`);
    setTimeout(() => {
      send(res, status, body);
    }, delayMs);
  });
});

server.listen(PORT, () => {
  console.log(`[openrouter-mock] listening on ${String(PORT)}`);
});
