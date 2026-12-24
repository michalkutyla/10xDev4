// F-03 spike: generates the 5 character references for the multi-reference matrix (text-to-image, no reference input).
// Calls OpenRouter directly from Node (spends real money, ~5 generate calls); local only, no app code involved.
//
// Run: node scripts/multiref-references.mjs
//   OPENROUTER_API_KEY comes from the environment, else from .env, else from .dev.vars.
//   MULTIREF_FORCE=1 overwrites existing references (otherwise the script refuses).
//   Input: scripts/multiref-characters.json ([{ name, description }], the order is the matrix order: N uses the first N).
//   Output: tmp/multiref/references/<name>.<ext> plus manifest.json (names, files, costs).

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

// Mirrors generateScene in src/lib/services/ai/imageGenerator.ts (source of truth; .mjs cannot import TS):
// same endpoint, default model and model options, minus `input_references`.
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const GENERATOR_MODEL = "openai/gpt-image-2.5-flare";
const GENERATE_TIMEOUT_MS = 120_000;
const COST_LOOKUP_TIMEOUT_MS = 10_000;

const CHARACTERS_PATH = new URL("./multiref-characters.json", import.meta.url);
const OUTPUT_DIR = "tmp/multiref/references";
const MANIFEST_PATH = path.join(OUTPUT_DIR, "manifest.json");
const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

// Same doodle style as the app's generator prompt; full body, empty hands, plain background, one figure.
const REFERENCE_PROMPT_PREFIX =
  "A character reference drawing of exactly one person, full body from the top of the head to the shoes, " +
  "standing upright facing the viewer, arms relaxed at the sides, both hands empty and fully visible, " +
  "holding nothing and carrying nothing. Plain white background with no scenery, no other people, no text. " +
  "Use a simple hand-drawn diary-comic doodle style: black ink lines on white paper, no colour fills and no shading. " +
  "The character: ";

function loadApiKey() {
  for (const file of [".env", ".dev.vars"]) {
    if (process.env.OPENROUTER_API_KEY) break;
    // loadEnvFile never overrides variables that are already set.
    if (existsSync(file)) process.loadEnvFile(file);
  }
  return process.env.OPENROUTER_API_KEY;
}

function fileStem(name) {
  return name.replace(/[^a-zA-Z0-9_-]+/g, "-");
}

function formatUsd(value) {
  return `$${value.toFixed(4)}`;
}

async function loadCharacters() {
  const characters = JSON.parse(await readFile(CHARACTERS_PATH, "utf8"));
  if (
    !Array.isArray(characters) ||
    characters.length !== 5 ||
    characters.some((c) => typeof c?.name !== "string" || typeof c?.description !== "string")
  ) {
    throw new Error("scripts/multiref-characters.json must be an array of 5 { name, description } strings");
  }
  const stems = new Set(characters.map((c) => fileStem(c.name)));
  if (stems.size !== characters.length) throw new Error("character names must be distinct");
  return characters;
}

async function openRouter(url, init, apiKey, timeoutMs) {
  const response = await fetch(url, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!response.ok || json?.error) {
    const message = json?.error?.message ?? text.slice(0, 500);
    throw new Error(`OpenRouter HTTP ${response.status}: ${message}`);
  }
  if (!json || typeof json !== "object") throw new Error("OpenRouter returned a non-JSON body");
  return json;
}

/** `usage.cost`, else the generation lookup's `total_cost` (best effort), else null. */
async function costOf(json, apiKey) {
  if (typeof json.usage?.cost === "number") return json.usage.cost;
  if (typeof json.id !== "string") return null;
  try {
    const lookup = await openRouter(
      `${OPENROUTER_BASE_URL}/generation?id=${encodeURIComponent(json.id)}`,
      { method: "GET" },
      apiKey,
      COST_LOOKUP_TIMEOUT_MS,
    );
    return typeof lookup.data?.total_cost === "number" ? lookup.data.total_cost : null;
  } catch {
    return null;
  }
}

async function generateReference(character, apiKey) {
  const startedAt = Date.now();
  const json = await openRouter(
    `${OPENROUTER_BASE_URL}/images`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: GENERATOR_MODEL,
        prompt: REFERENCE_PROMPT_PREFIX + character.description,
        aspect_ratio: "1:1",
        quality: "medium",
      }),
    },
    apiKey,
    GENERATE_TIMEOUT_MS,
  );
  const durationMs = Date.now() - startedAt;
  const first = Array.isArray(json.data) ? json.data[0] : undefined;
  if (typeof first?.b64_json !== "string" || first.b64_json.length === 0) {
    // The call was paid for even though the response is unusable.
    const error = new Error("Image response has no data[0].b64_json");
    error.costUsd = await costOf(json, apiKey);
    throw error;
  }
  const mediaType = typeof first.media_type === "string" ? first.media_type : "image/png";
  return { mediaType, base64: first.b64_json, costUsd: await costOf(json, apiKey), durationMs };
}

async function main() {
  const apiKey = loadApiKey();
  if (!apiKey) {
    console.error("Missing OPENROUTER_API_KEY (environment, .env or .dev.vars)");
    process.exit(1);
  }
  const characters = await loadCharacters();

  const existing = characters
    .flatMap((c) => Object.values(EXTENSIONS).map((ext) => path.join(OUTPUT_DIR, `${fileStem(c.name)}.${ext}`)))
    .filter((file) => existsSync(file));
  if (existsSync(MANIFEST_PATH)) existing.push(MANIFEST_PATH);
  if (existing.length && process.env.MULTIREF_FORCE !== "1") {
    console.error(`References already exist (${existing.join(", ")}); set MULTIREF_FORCE=1 to regenerate them.`);
    process.exit(1);
  }

  await mkdir(OUTPUT_DIR, { recursive: true });
  console.log(`Generating ${characters.length} references with ${GENERATOR_MODEL} into ${OUTPUT_DIR}`);

  const entries = [];
  let spentUsd = 0;
  let failures = 0;
  for (const [i, character] of characters.entries()) {
    const label = `[${i + 1}/${characters.length}] ${character.name}`;
    try {
      const image = await generateReference(character, apiKey);
      const file = path.join(OUTPUT_DIR, `${fileStem(character.name)}.${EXTENSIONS[image.mediaType] ?? "bin"}`);
      await writeFile(file, Buffer.from(image.base64, "base64"));
      spentUsd += image.costUsd ?? 0;
      entries.push({
        name: character.name,
        description: character.description,
        file,
        mediaType: image.mediaType,
        costUsd: image.costUsd,
        generateMs: image.durationMs,
      });
      const cost = image.costUsd === null ? "unknown" : formatUsd(image.costUsd);
      console.log(`${label}  OK  cost ${cost}  ${image.durationMs} ms  ${file}`);
    } catch (error) {
      failures++;
      const costUsd = typeof error?.costUsd === "number" ? error.costUsd : null;
      spentUsd += costUsd ?? 0;
      const message = error instanceof Error ? error.message : String(error);
      entries.push({ name: character.name, description: character.description, file: null, costUsd, error: message });
      console.log(`${label}  ERROR ${message}`);
    }
  }

  const manifest = {
    model: GENERATOR_MODEL,
    generatedAt: new Date().toISOString(),
    totalUsd: spentUsd,
    characters: entries,
  };
  await writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n");

  console.log("");
  console.log(`Done: ${characters.length - failures}/${characters.length} references, spent ${formatUsd(spentUsd)}`);
  console.log(`Manifest: ${MANIFEST_PATH}`);
  if (failures) {
    console.error(`${failures} reference(s) failed; rerun with MULTIREF_FORCE=1 to regenerate the set.`);
    process.exit(1);
  }
  console.log(
    "Check that the 5 characters are clearly different and hold nothing; regenerate with MULTIREF_FORCE=1 if not.",
  );
}

try {
  await main();
} catch (error) {
  console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
