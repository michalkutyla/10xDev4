// F-02 spike bake-off: every prompt x every generator model through POST /api/spike/generate, then scoring.
//
// Run (spends real money; local dev server must be running with SPIKE_ENABLED=true):
//   BASE_URL=http://localhost:4321 SPIKE_EMAIL=... SPIKE_PASSWORD=... SPIKE_REF=tmp/leon.jpeg node scripts/bakeoff.mjs run
//   Optional: BAKEOFF_BUDGET_USD (default 5), BAKEOFF_FORCE=1 to append to an existing results.csv.
//   Output: images in tmp/bakeoff/<model-slug>/<prompt-id>.<ext>, rows in tmp/bakeoff/results.csv (human_label empty).
//
// Score (after filling human_label with `match` or `mismatch`):
//   node scripts/bakeoff.mjs score [path/to/results.csv]   (or BAKEOFF_CSV=...; default tmp/bakeoff/results.csv)

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import { callSpike, signIn } from "./spike-client.mjs";

// Duplicated from GENERATOR_MODELS in src/lib/services/ai/imageGenerator.ts (source of truth; .mjs cannot import TS).
const GENERATOR_MODELS = ["google/gemini-3.1-flash-image", "openai/gpt-image-2.5-flare"];

const OUTPUT_DIR = "tmp/bakeoff";
const DEFAULT_CSV = path.join(OUTPUT_DIR, "results.csv");
const PROMPTS_PATH = new URL("./bakeoff-prompts.json", import.meta.url);
const CSV_COLUMNS = [
  "model",
  "prompt_id",
  "judge_accepted",
  "judge_reasons",
  "cost_usd",
  "generate_ms",
  "judge_ms",
  "human_label",
];
const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

// ---------- CSV ----------

function csvField(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvLine(values) {
  return values.map(csvField).join(",") + "\n";
}

/** RFC 4180 parser: quoted fields may contain commas, doubled quotes and newlines. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

// ---------- run ----------

function modelSlug(model) {
  return model.replace(/[^a-zA-Z0-9.-]+/g, "-");
}

function formatUsd(value) {
  return `$${value.toFixed(4)}`;
}

async function loadPrompts() {
  const prompts = JSON.parse(await readFile(PROMPTS_PATH, "utf8"));
  if (!Array.isArray(prompts) || prompts.some((p) => typeof p?.id !== "string" || typeof p?.prompt !== "string")) {
    throw new Error("scripts/bakeoff-prompts.json must be an array of { id, prompt } strings");
  }
  return prompts;
}

/** One call -> one CSV row (as an array) plus the cost to add to the budget. Never throws. */
async function runOne(session, { model, promptEntry, referencePath }) {
  let result;
  try {
    result = await callSpike(session, { referencePath, scenePrompt: promptEntry.prompt, generatorModel: model });
  } catch (error) {
    const kind = error instanceof Error && error.name === "TimeoutError" ? "client_timeout" : "client_error";
    const message = error instanceof Error ? error.message : String(error);
    return { row: [model, promptEntry.id, "", `ERROR ${kind}: ${message}`, "", "", "", ""], costUsd: 0, kind };
  }

  const { status, ok, body } = result;
  if (!ok) {
    const kind = body?.error?.kind ?? `http_${status}`;
    const message = body?.error?.message ?? body?.raw ?? `HTTP ${status}`;
    return {
      row: [model, promptEntry.id, "", `ERROR ${kind}: ${message}`, "", "", "", ""],
      costUsd: 0,
      kind,
    };
  }

  // Single-reference call: the one character's verdict (F-03 response shape: `characters[]`).
  const { image, timings, cost } = body;
  const character = body.characters?.[0];
  const verdict = character?.verdict ?? {};
  const costKnown = typeof cost?.totalUsd === "number";
  let imagePath;
  try {
    const extension = EXTENSIONS[image.mediaType] ?? "bin";
    const imageDir = path.join(OUTPUT_DIR, modelSlug(model));
    await mkdir(imageDir, { recursive: true });
    imagePath = path.join(imageDir, `${promptEntry.id}.${extension}`);
    await writeFile(imagePath, Buffer.from(image.base64, "base64"));
    if (typeof verdict.accepted !== "boolean" || !Array.isArray(verdict.reasons)) throw new Error("no verdict");
  } catch (error) {
    // The call was paid for even if the response is unusable; keep its cost in the budget.
    const message = error instanceof Error ? error.message : String(error);
    return {
      row: [model, promptEntry.id, "", `ERROR bad_response: ${message}`, costKnown ? cost.totalUsd : "", "", "", ""],
      costUsd: costKnown ? cost.totalUsd : 0,
      kind: "bad_response",
    };
  }

  return {
    row: [
      model,
      promptEntry.id,
      String(verdict.accepted),
      verdict.reasons.join("; "),
      costKnown ? cost.totalUsd : "",
      timings.generateMs,
      character.judgeMs,
      "",
    ],
    costUsd: costKnown ? cost.totalUsd : 0,
    costKnown,
    accepted: verdict.accepted,
    imagePath,
  };
}

async function run() {
  const env = {
    BASE_URL: process.env.BASE_URL ?? "http://localhost:4321",
    SPIKE_EMAIL: process.env.SPIKE_EMAIL,
    SPIKE_PASSWORD: process.env.SPIKE_PASSWORD,
    SPIKE_REF: process.env.SPIKE_REF,
  };
  const missing = Object.entries(env)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) {
    console.error(`Missing env: ${missing.join(", ")}`);
    process.exit(1);
  }
  const budgetUsd = Number(process.env.BAKEOFF_BUDGET_USD ?? 5);
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
    console.error(`BAKEOFF_BUDGET_USD must be a positive number (got ${process.env.BAKEOFF_BUDGET_USD})`);
    process.exit(1);
  }
  const csvExists = existsSync(DEFAULT_CSV);
  if (csvExists && process.env.BAKEOFF_FORCE !== "1") {
    console.error(
      `${DEFAULT_CSV} already exists; move it away to start a clean run, or set BAKEOFF_FORCE=1 to append to it.`,
    );
    process.exit(1);
  }

  const prompts = await loadPrompts();
  await mkdir(OUTPUT_DIR, { recursive: true });
  if (!csvExists) await writeFile(DEFAULT_CSV, csvLine(CSV_COLUMNS));

  const session = await signIn(env.BASE_URL, env.SPIKE_EMAIL, env.SPIKE_PASSWORD);
  const total = prompts.length * GENERATOR_MODELS.length;
  console.log(
    `Signed in at ${session.baseUrl}; ${total} calls (${prompts.length} prompts x ${GENERATOR_MODELS.length} models), budget ${formatUsd(budgetUsd)}`,
  );

  // Prompt-major order: if the budget stops the run, both models have covered the same prompts.
  let spentUsd = 0;
  let done = 0;
  let errors = 0;
  let unknownCost = 0;
  let stoppedAtBudget = false;
  outer: for (const promptEntry of prompts) {
    for (const model of GENERATOR_MODELS) {
      if (spentUsd >= budgetUsd) {
        stoppedAtBudget = true;
        break outer;
      }
      done++;
      const outcome = await runOne(session, { model, promptEntry, referencePath: env.SPIKE_REF });
      await appendFile(DEFAULT_CSV, csvLine(outcome.row));
      spentUsd += outcome.costUsd;

      const label = `[${done}/${total}] ${model} #${promptEntry.id}`;
      if (outcome.kind) {
        errors++;
        console.log(`${label}  ERROR ${outcome.row[3].slice("ERROR ".length)}  total ${formatUsd(spentUsd)}`);
        continue;
      }
      if (!outcome.costKnown) {
        unknownCost++;
        console.warn(`${label}  WARNING cost.totalUsd is null; counted as $0 toward the budget`);
      }
      const cost = outcome.costKnown ? formatUsd(outcome.costUsd) : "unknown";
      console.log(
        `${label}  ${outcome.accepted ? "ACCEPT" : "REJECT"}  cost ${cost}  total ${formatUsd(spentUsd)}  ${outcome.imagePath}`,
      );
    }
  }

  console.log("");
  if (stoppedAtBudget) {
    console.log(
      `STOPPED at budget: spent ${formatUsd(spentUsd)} >= ${formatUsd(budgetUsd)} after ${done}/${total} calls`,
    );
  }
  console.log(`Done: ${done} calls, ${errors} errors, spent ${formatUsd(spentUsd)}`);
  if (unknownCost)
    console.warn(`WARNING: ${unknownCost} calls had unknown cost (counted as $0); real spend is higher.`);
  console.log(`Label human_label (match | mismatch) in ${DEFAULT_CSV}, then run: node scripts/bakeoff.mjs score`);
}

// ---------- score ----------

function percentile50(sortedValues) {
  return sortedValues[Math.ceil(sortedValues.length / 2) - 1];
}

async function score() {
  const csvPath = process.argv[3] ?? process.env.BAKEOFF_CSV ?? DEFAULT_CSV;
  if (!existsSync(csvPath)) {
    console.error(`CSV not found: ${csvPath} (run \`node scripts/bakeoff.mjs run\` first, or pass a path)`);
    process.exit(1);
  }
  const [header, ...records] = parseCsv(await readFile(csvPath, "utf8"));
  const index = Object.fromEntries((header ?? []).map((name, i) => [name.trim(), i]));
  const missingColumns = CSV_COLUMNS.filter((name) => !(name in index));
  if (missingColumns.length) {
    console.error(`CSV ${csvPath} is missing columns: ${missingColumns.join(", ")}`);
    process.exit(1);
  }

  const byModel = new Map();
  for (const record of records) {
    const get = (name) => (record[index[name]] ?? "").trim();
    const model = get("model");
    if (!byModel.has(model)) {
      byModel.set(model, { rows: 0, errors: 0, unlabelled: 0, invalidLabels: 0, labelled: [], ok: [] });
    }
    const stats = byModel.get(model);
    stats.rows++;

    const accepted = get("judge_accepted").toLowerCase();
    if (accepted !== "true" && accepted !== "false") {
      stats.errors++;
      continue;
    }
    const costText = get("cost_usd");
    const generateMs = Number(get("generate_ms"));
    stats.ok.push({ cost: costText === "" ? null : Number(costText), generateMs });

    const label = get("human_label").toLowerCase();
    if (label === "") {
      stats.unlabelled++;
    } else if (label !== "match" && label !== "mismatch") {
      stats.invalidLabels++;
    } else {
      stats.labelled.push({ judgeAccepted: accepted === "true", humanMatch: label === "match" });
    }
  }

  if (byModel.size === 0) {
    console.error(`CSV ${csvPath} has no data rows`);
    process.exit(1);
  }

  console.log(`Scoring ${csvPath}`);
  console.log("Judge/human metrics use labelled rows; cost and time use every successful (non-error) row.");
  console.log("");
  const table = [];
  for (const [model, stats] of byModel) {
    const labelled = stats.labelled.length;
    const humanMatches = stats.labelled.filter((r) => r.humanMatch).length;
    const falseAccepts = stats.labelled.filter((r) => r.judgeAccepted && !r.humanMatch).length;
    const falseRejects = stats.labelled.filter((r) => !r.judgeAccepted && r.humanMatch).length;
    const costs = stats.ok.map((r) => r.cost).filter((c) => typeof c === "number" && Number.isFinite(c));
    const times = stats.ok
      .map((r) => r.generateMs)
      .filter((t) => Number.isFinite(t))
      .sort((a, b) => a - b);
    table.push({
      model,
      rows: stats.rows,
      errors: stats.errors,
      unlabelled: stats.unlabelled,
      invalid_label: stats.invalidLabels,
      labelled,
      human_match_rate: labelled
        ? `${((humanMatches / labelled) * 100).toFixed(0)}% (${humanMatches}/${labelled})`
        : "n/a",
      judge_false_accepts: falseAccepts,
      judge_false_rejects: falseRejects,
      mean_cost_usd: costs.length ? (costs.reduce((a, b) => a + b, 0) / costs.length).toFixed(4) : "n/a",
      p50_generate_ms: times.length ? percentile50(times) : "n/a",
      max_generate_ms: times.length ? times[times.length - 1] : "n/a",
    });
  }
  console.table(table);

  const skippedErrors = table.reduce((sum, r) => sum + r.errors, 0);
  const skippedUnlabelled = table.reduce((sum, r) => sum + r.unlabelled, 0);
  const skippedInvalid = table.reduce((sum, r) => sum + r.invalid_label, 0);
  console.log(
    `Skipped: ${skippedErrors} error rows, ${skippedUnlabelled} unlabelled rows, ${skippedInvalid} rows with a label other than match/mismatch.`,
  );
}

// ---------- main ----------

const mode = process.argv[2];
try {
  if (mode === "run") await run();
  else if (mode === "score") await score();
  else {
    console.error("Usage: node scripts/bakeoff.mjs run | score [csv-path]");
    process.exit(1);
  }
} catch (error) {
  console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
