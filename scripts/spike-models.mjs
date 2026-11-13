// Multi-reference spike, capability check (free, no generation): can the generators take up to 5 references,
// and can the judges take images + structured outputs?
// Run: OPENROUTER_API_KEY=... node scripts/spike-models.mjs
// Exits 1 when a model is missing from OpenRouter's listings (or a listing cannot be fetched).
// The listing shapes are not guaranteed: unexpected entries are printed raw so a human can read them.

const BASE_URL = "https://openrouter.ai/api/v1";
const TIMEOUT_MS = 30_000;
const RAW_PREVIEW_CHARS = 1500;

// Duplicated from GENERATOR_MODELS / JUDGE_MODELS in src/lib/services/ai/ (source of truth; .mjs cannot import TS).
const GENERATOR_MODELS = ["openai/gpt-image-2.5-flare", "google/gemini-3.1-flash-image"];
const JUDGE_MODELS = ["anthropic/claude-haiku-4.5", "anthropic/claude-sonnet-5.5"];
// The spike's maximum number of characters (MAX_SCENE_CHARACTERS).
const WANTED_REFERENCES = 5;

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  console.error("Missing env: OPENROUTER_API_KEY");
  process.exit(1);
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function raw(value) {
  const text = JSON.stringify(value, null, 2) ?? String(value);
  return text.length > RAW_PREVIEW_CHARS ? `${text.slice(0, RAW_PREVIEW_CHARS)}\n... (truncated)` : text;
}

async function getJson(path) {
  const response = await fetch(`${BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`GET ${path} returned HTTP ${response.status}: ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`GET ${path} returned a non-JSON body: ${text.slice(0, 300)}`);
  }
}

/** The list of entries in a listing: `{ data: [...] }`, `{ models: [...] }` or a bare array. */
function entriesOf(listing) {
  if (Array.isArray(listing)) return listing;
  if (isRecord(listing)) {
    for (const key of ["data", "models", "items"]) {
      if (Array.isArray(listing[key])) return listing[key];
    }
  }
  return [];
}

function findModel(entries, id) {
  return entries.find(
    (entry) => isRecord(entry) && [entry.id, entry.slug, entry.canonical_slug, entry.permaslug].includes(id),
  );
}

/** Every value under a key that mentions input_references (or reference images), with its path. */
function findReferenceLimits(value, path = "", found = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => findReferenceLimits(item, `${path}[${index}]`, found));
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      if (/input_?references?|reference_?images?|max_?images?/i.test(key)) found.push([childPath, child]);
      else findReferenceLimits(child, childPath, found);
    }
  }
  return found;
}

/** Parameter names: `/models` returns `supported_parameters` as a list, `/images/models` as an object keyed by name. */
function supportedParameters(value) {
  const params = value?.supported_parameters;
  if (Array.isArray(params)) return params;
  return isRecord(params) ? Object.keys(params) : undefined;
}

/** min/max out of a limit value such as `{ min, max }`, `{ minimum, maximum }` or a bare number. */
function range(limit) {
  if (typeof limit === "number") return { min: undefined, max: limit };
  if (!isRecord(limit)) return undefined;
  const min = limit.min ?? limit.minimum ?? limit.min_items;
  const max = limit.max ?? limit.maximum ?? limit.max_items ?? limit.max_count;
  return min === undefined && max === undefined ? undefined : { min, max };
}

function reportGenerator(entry) {
  const endpoints = Array.isArray(entry.endpoints) ? entry.endpoints : [entry];
  let maxSeen;
  endpoints.forEach((endpoint, index) => {
    const label = isRecord(endpoint)
      ? (endpoint.provider_name ?? endpoint.provider ?? endpoint.name ?? endpoint.tag ?? `endpoint ${index + 1}`)
      : `endpoint ${index + 1}`;
    const params = supportedParameters(endpoint) ?? supportedParameters(entry);
    const limits = findReferenceLimits(endpoint);
    console.log(`  - ${typeof label === "string" ? label : raw(label)}`);
    console.log(
      `      input_references in supported_parameters: ${params ? (params.includes("input_references") ? "yes" : "NO") : "unknown (no supported_parameters)"}`,
    );
    if (params) console.log(`      supported_parameters: ${params.join(", ")}`);
    if (limits.length === 0) {
      console.log("      input_references range: not found; raw endpoint:");
      console.log(raw(endpoint).replace(/^/gm, "        "));
    }
    for (const [limitPath, limit] of limits) {
      const parsed = range(limit);
      if (parsed) {
        console.log(`      ${limitPath}: min ${parsed.min ?? "?"}, max ${parsed.max ?? "?"}`);
        if (typeof parsed.max === "number") maxSeen = Math.max(maxSeen ?? 0, parsed.max);
      } else {
        console.log(`      ${limitPath} (raw): ${raw(limit)}`);
      }
    }
  });
  if (maxSeen !== undefined) {
    console.log(
      `  => max input_references ${maxSeen}: ${maxSeen >= WANTED_REFERENCES ? "OK" : "BELOW"} the spike's ${WANTED_REFERENCES}`,
    );
  }
}

function reportJudge(entry) {
  const architecture = isRecord(entry.architecture) ? entry.architecture : {};
  const modalities = architecture.input_modalities ?? entry.input_modalities;
  const params = supportedParameters(entry);
  const imageInput = Array.isArray(modalities)
    ? modalities.includes("image")
      ? "yes"
      : "NO"
    : typeof architecture.modality === "string"
      ? `unknown (modality: ${architecture.modality})`
      : "unknown";
  const structured = params
    ? ["structured_outputs", "response_format"]
        .map((name) => `${name} ${params.includes(name) ? "yes" : "NO"}`)
        .join(", ")
    : "unknown (no supported_parameters)";
  console.log(`  image input: ${imageInput}${Array.isArray(modalities) ? ` (${modalities.join(", ")})` : ""}`);
  console.log(`  structured outputs: ${structured}`);
  if (!Array.isArray(modalities) || !params) {
    console.log("  raw entry:");
    console.log(raw(entry).replace(/^/gm, "    "));
  }
}

let missing = 0;

try {
  const [imageListing, modelListing] = await Promise.all([getJson("/images/models"), getJson("/models")]);
  const imageEntries = entriesOf(imageListing);
  const modelEntries = entriesOf(modelListing);
  if (imageEntries.length === 0) {
    console.log("GET /images/models: no entry list found; raw response:");
    console.log(raw(imageListing));
  }

  console.log("== Generators (GET /images/models) ==");
  for (const id of GENERATOR_MODELS) {
    console.log(`\n${id}`);
    const entry = findModel(imageEntries, id);
    if (!entry) {
      console.log("  MISSING from /images/models");
      missing++;
      continue;
    }
    reportGenerator(entry);
  }

  console.log("\n== Judges (GET /models) ==");
  for (const id of JUDGE_MODELS) {
    console.log(`\n${id}`);
    const entry = findModel(modelEntries, id);
    if (!entry) {
      console.log("  MISSING from /models");
      missing++;
      continue;
    }
    reportJudge(entry);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

if (missing > 0) {
  console.error(`\n${missing} model(s) missing.`);
  process.exit(1);
}
