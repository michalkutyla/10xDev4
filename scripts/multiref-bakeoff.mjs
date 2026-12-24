// F-03 spike matrix: N in {2, 3, 5} characters x every scene prompt through POST /api/spike/generate, then scoring.
// Modelled on scripts/bakeoff.mjs (F-02). Only the default generator runs; one attempt per cell, no retry.
//
// Run (spends real money; local dev server must be running with SPIKE_ENABLED=true; references from
// scripts/multiref-references.mjs must exist):
//   BASE_URL=http://localhost:4321 SPIKE_EMAIL=... SPIKE_PASSWORD=... node scripts/multiref-bakeoff.mjs run
//   Optional: MULTIREF_BUDGET_USD (default 3), MULTIREF_FORCE=1 to append to an existing results.csv.
//   Output: images in tmp/multiref/<n>/<prompt-id>.<ext>, one row per character per image in tmp/multiref/results.csv
//   (human_label empty). cost_usd, generate_ms and judges_wall_ms describe the whole attempt, so they repeat on
//   every character row of the same image.
//
// Score (after filling every human_label with `match` or `mismatch`):
//   node scripts/multiref-bakeoff.mjs score [path/to/results.csv]   (or MULTIREF_CSV=...; default tmp/multiref/results.csv)

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import { callSpike, signIn } from "./spike-client.mjs";

const CHARACTER_COUNTS = [2, 3, 5];
// F-02 single-character baseline (gpt-image human match rate); the limit is the largest N at or above it.
const MATCH_RATE_THRESHOLD = 0.6;
// Projection for the pre-run budget check: F-02 per-call costs for gpt-image (spike-results.md, F-02 archive).
const ESTIMATED_GENERATE_USD = 0.023;
const ESTIMATED_JUDGE_USD = 0.0047;

const OUTPUT_DIR = "tmp/multiref";
const REFERENCES_MANIFEST = path.join(OUTPUT_DIR, "references", "manifest.json");
const DEFAULT_CSV = path.join(OUTPUT_DIR, "results.csv");
const PROMPTS_PATH = new URL("./multiref-prompts.json", import.meta.url);
const CSV_COLUMNS = [
  "n",
  "prompt_id",
  "character",
  "judge_accepted",
  "judge_reasons",
  "cost_usd",
  "generate_ms",
  "judges_wall_ms",
  "human_label",
];
const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

// ---------- CSV (same as scripts/bakeoff.mjs) ----------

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

function formatUsd(value) {
  return `$${value.toFixed(4)}`;
}

async function loadPrompts() {
  const prompts = JSON.parse(await readFile(PROMPTS_PATH, "utf8"));
  if (
    !Array.isArray(prompts) ||
    prompts.some((p) => typeof p?.id !== "string" || typeof p?.prompt !== "string" || !p.prompt.includes("{names}"))
  ) {
    throw new Error(
      "scripts/multiref-prompts.json must be an array of { id, prompt } strings, each prompt with {names}",
    );
  }
  return prompts;
}

async function loadReferences() {
  if (!existsSync(REFERENCES_MANIFEST)) {
    throw new Error(`${REFERENCES_MANIFEST} not found; run \`node scripts/multiref-references.mjs\` first`);
  }
  const manifest = JSON.parse(await readFile(REFERENCES_MANIFEST, "utf8"));
  const references = (manifest.characters ?? []).map((c) => ({ name: c.name, path: c.file }));
  const maxN = Math.max(...CHARACTER_COUNTS);
  if (references.length < maxN) {
    throw new Error(`${REFERENCES_MANIFEST} lists ${references.length} characters; the matrix needs ${maxN}`);
  }
  const unusable = references.filter((r) => typeof r.path !== "string" || !existsSync(r.path));
  if (unusable.length) {
    throw new Error(
      `missing reference files for: ${unusable.map((r) => r.name).join(", ")} (rerun the reference script)`,
    );
  }
  return references;
}

/** "A and B", "A, B and C". */
function joinNames(names) {
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One call -> one CSV row per character plus the cost to add to the budget. Never throws. */
async function runOne(session, { n, promptEntry, references }) {
  const names = references.map((r) => r.name);
  const errorRows = (reason, costUsd = "") =>
    names.map((name) => [n, promptEntry.id, name, "", `ERROR ${reason}`, costUsd, "", "", ""]);

  let result;
  try {
    result = await callSpike(session, {
      references,
      scenePrompt: promptEntry.prompt.replaceAll("{names}", joinNames(names)),
    });
  } catch (error) {
    const kind = error instanceof Error && error.name === "TimeoutError" ? "client_timeout" : "client_error";
    const message = error instanceof Error ? error.message : String(error);
    return { rows: errorRows(`${kind}: ${message}`), costUsd: 0, kind, message };
  }

  const { status, ok, body } = result;
  if (!ok) {
    const kind = body?.error?.kind ?? `http_${status}`;
    const message = body?.error?.message ?? body?.raw ?? `HTTP ${status}`;
    return { rows: errorRows(`${kind}: ${message}`), costUsd: 0, kind, message };
  }

  const { image, timings, cost, characters } = body;
  const costKnown = typeof cost?.totalUsd === "number";
  const costUsd = costKnown ? cost.totalUsd : 0;
  let imagePath;
  try {
    const extension = EXTENSIONS[image.mediaType] ?? "bin";
    const imageDir = path.join(OUTPUT_DIR, String(n));
    await mkdir(imageDir, { recursive: true });
    imagePath = path.join(imageDir, `${promptEntry.id}.${extension}`);
    await writeFile(imagePath, Buffer.from(image.base64, "base64"));
    const valid =
      Array.isArray(characters) &&
      characters.length === names.length &&
      characters.every(
        (c, i) => c?.name === names[i] && typeof c.verdict?.accepted === "boolean" && Array.isArray(c.verdict.reasons),
      );
    if (!valid) throw new Error("no per-character verdicts matching the sent names");
  } catch (error) {
    // The call was paid for even if the response is unusable; keep its cost in the budget.
    const message = error instanceof Error ? error.message : String(error);
    return {
      rows: errorRows(`bad_response: ${message}`, costKnown ? cost.totalUsd : ""),
      costUsd,
      kind: "bad_response",
      message,
    };
  }

  return {
    rows: characters.map((c) => [
      n,
      promptEntry.id,
      c.name,
      String(c.verdict.accepted),
      c.verdict.reasons.join("; "),
      costKnown ? cost.totalUsd : "",
      timings.generateMs,
      timings.judgesWallMs,
      "",
    ]),
    costUsd,
    costKnown,
    characters,
    sceneAccepted: body.scene?.accepted === true,
    imagePath,
  };
}

async function run() {
  const env = {
    BASE_URL: process.env.BASE_URL ?? "http://localhost:4321",
    SPIKE_EMAIL: process.env.SPIKE_EMAIL,
    SPIKE_PASSWORD: process.env.SPIKE_PASSWORD,
  };
  const missing = Object.entries(env)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) {
    console.error(`Missing env: ${missing.join(", ")}`);
    process.exit(1);
  }
  const budgetUsd = Number(process.env.MULTIREF_BUDGET_USD ?? 3);
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
    console.error(`MULTIREF_BUDGET_USD must be a positive number (got ${process.env.MULTIREF_BUDGET_USD})`);
    process.exit(1);
  }
  const csvExists = existsSync(DEFAULT_CSV);
  if (csvExists && process.env.MULTIREF_FORCE !== "1") {
    console.error(
      `${DEFAULT_CSV} already exists; move it away to start a clean run, or set MULTIREF_FORCE=1 to append to it.`,
    );
    process.exit(1);
  }

  const prompts = await loadPrompts();
  const allReferences = await loadReferences();
  const total = prompts.length * CHARACTER_COUNTS.length;
  const projectedUsd = CHARACTER_COUNTS.reduce(
    (sum, n) => sum + prompts.length * (ESTIMATED_GENERATE_USD + n * ESTIMATED_JUDGE_USD),
    0,
  );
  if (projectedUsd > budgetUsd) {
    console.error(
      `Projected spend ${formatUsd(projectedUsd)} for ${total} calls exceeds MULTIREF_BUDGET_USD ${formatUsd(budgetUsd)}; not starting.`,
    );
    process.exit(1);
  }

  await mkdir(OUTPUT_DIR, { recursive: true });
  if (!csvExists) await writeFile(DEFAULT_CSV, csvLine(CSV_COLUMNS));

  const session = await signIn(env.BASE_URL, env.SPIKE_EMAIL, env.SPIKE_PASSWORD);
  console.log(
    `Signed in at ${session.baseUrl}; ${total} calls (${prompts.length} prompts x N=${CHARACTER_COUNTS.join("/")}), ` +
      `projected ${formatUsd(projectedUsd)}, budget ${formatUsd(budgetUsd)}`,
  );
  console.log(`Characters in order: ${allReferences.map((r) => r.name).join(", ")} (N uses the first N)`);

  // Prompt-major order: if the budget stops the run, every N has covered the same prompts.
  let spentUsd = 0;
  let done = 0;
  let errors = 0;
  let unknownCost = 0;
  let stoppedAtBudget = false;
  outer: for (const promptEntry of prompts) {
    for (const n of CHARACTER_COUNTS) {
      if (spentUsd >= budgetUsd) {
        stoppedAtBudget = true;
        break outer;
      }
      done++;
      const outcome = await runOne(session, { n, promptEntry, references: allReferences.slice(0, n) });
      await appendFile(DEFAULT_CSV, outcome.rows.map(csvLine).join(""));
      spentUsd += outcome.costUsd;

      const label = `[${done}/${total}] N=${n} #${promptEntry.id}`;
      if (outcome.kind) {
        errors++;
        console.log(`${label}  ERROR ${outcome.kind}: ${outcome.message}  total ${formatUsd(spentUsd)}`);
        continue;
      }
      if (!outcome.costKnown) {
        unknownCost++;
        console.warn(`${label}  WARNING cost.totalUsd is null; counted as $0 toward the budget`);
      }
      const cost = outcome.costKnown ? formatUsd(outcome.costUsd) : "unknown";
      const verdicts = outcome.characters.map((c) => `${c.name}:${c.verdict.accepted ? "ok" : "x"}`).join(" ");
      console.log(
        `${label}  scene ${outcome.sceneAccepted ? "ACCEPT" : "REJECT"} [${verdicts}]  cost ${cost}  total ${formatUsd(spentUsd)}  ${outcome.imagePath}`,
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
  console.log(
    `Label human_label (match | mismatch) per character in ${DEFAULT_CSV}, then run: node scripts/multiref-bakeoff.mjs score`,
  );
}

// ---------- score ----------

function percentile50(sortedValues) {
  return sortedValues[Math.ceil(sortedValues.length / 2) - 1];
}

function percent(part, whole) {
  return whole ? `${((part / whole) * 100).toFixed(0)}% (${part}/${whole})` : "n/a";
}

async function score() {
  const csvPath = process.argv[3] ?? process.env.MULTIREF_CSV ?? DEFAULT_CSV;
  if (!existsSync(csvPath)) {
    console.error(`CSV not found: ${csvPath} (run \`node scripts/multiref-bakeoff.mjs run\` first, or pass a path)`);
    process.exit(1);
  }
  const [header, ...records] = parseCsv(await readFile(csvPath, "utf8"));
  const index = Object.fromEntries((header ?? []).map((name, i) => [name.trim(), i]));
  const missingColumns = CSV_COLUMNS.filter((name) => !(name in index));
  if (missingColumns.length) {
    console.error(`CSV ${csvPath} is missing columns: ${missingColumns.join(", ")}`);
    process.exit(1);
  }

  // Per N: character rows, plus attempts (one image each) keyed by prompt_id.
  const byN = new Map();
  for (const record of records) {
    const get = (name) => (record[index[name]] ?? "").trim();
    const n = Number(get("n"));
    if (!byN.has(n)) {
      byN.set(n, { rows: 0, errors: 0, unlabelled: 0, invalidLabels: 0, labelled: [], attempts: new Map() });
    }
    const stats = byN.get(n);
    stats.rows++;

    const promptId = get("prompt_id");
    if (!stats.attempts.has(promptId)) {
      const costText = get("cost_usd");
      stats.attempts.set(promptId, {
        error: false,
        cost: costText === "" ? null : Number(costText),
        wallMs: Number(get("generate_ms")) + Number(get("judges_wall_ms")),
        labels: [],
      });
    }
    const attempt = stats.attempts.get(promptId);

    const accepted = get("judge_accepted").toLowerCase();
    if (accepted !== "true" && accepted !== "false") {
      stats.errors++;
      attempt.error = true;
      continue;
    }

    const label = get("human_label").toLowerCase();
    if (label === "") {
      stats.unlabelled++;
      attempt.labels.push(null);
    } else if (label !== "match" && label !== "mismatch") {
      stats.invalidLabels++;
      attempt.labels.push(null);
      console.warn(`Rejected row: n=${n} prompt_id=${promptId} character=${get("character")} human_label="${label}"`);
    } else {
      const humanMatch = label === "match";
      stats.labelled.push({ judgeAccepted: accepted === "true", humanMatch });
      attempt.labels.push(humanMatch);
    }
  }

  if (byN.size === 0) {
    console.error(`CSV ${csvPath} has no data rows`);
    process.exit(1);
  }

  console.log(`Scoring ${csvPath}`);
  console.log(
    "Human/judge metrics use labelled character rows; all-match scenes need every character labelled; " +
      "cost and wall time (generate + judges) use every successful attempt.",
  );
  console.log("");
  const table = [];
  const matchRates = new Map();
  for (const [n, stats] of [...byN].sort(([a], [b]) => a - b)) {
    const labelled = stats.labelled.length;
    const humanMatches = stats.labelled.filter((r) => r.humanMatch).length;
    const falseAccepts = stats.labelled.filter((r) => r.judgeAccepted && !r.humanMatch).length;
    const falseRejects = stats.labelled.filter((r) => !r.judgeAccepted && r.humanMatch).length;
    const okAttempts = [...stats.attempts.values()].filter((a) => !a.error);
    const fullyLabelled = okAttempts.filter((a) => a.labels.length === n && a.labels.every((l) => l !== null));
    const allMatch = fullyLabelled.filter((a) => a.labels.every(Boolean)).length;
    const costs = okAttempts.map((a) => a.cost).filter((c) => typeof c === "number" && Number.isFinite(c));
    const times = okAttempts
      .map((a) => a.wallMs)
      .filter((t) => Number.isFinite(t))
      .sort((a, b) => a - b);
    if (labelled) matchRates.set(n, humanMatches / labelled);
    table.push({
      n,
      images: stats.attempts.size,
      rows: stats.rows,
      errors: stats.errors,
      unlabelled: stats.unlabelled,
      invalid_label: stats.invalidLabels,
      human_match_rate: percent(humanMatches, labelled),
      meets_60pct: labelled ? (humanMatches / labelled >= MATCH_RATE_THRESHOLD ? "yes" : "no") : "n/a",
      judge_agreement: percent(labelled - falseAccepts - falseRejects, labelled),
      judge_false_accepts: falseAccepts,
      judge_false_rejects: falseRejects,
      all_match_scenes: percent(allMatch, fullyLabelled.length),
      mean_cost_usd: costs.length ? (costs.reduce((a, b) => a + b, 0) / costs.length).toFixed(4) : "n/a",
      p50_wall_ms: times.length ? percentile50(times) : "n/a",
      max_wall_ms: times.length ? times[times.length - 1] : "n/a",
    });
  }
  console.table(table);

  const skippedErrors = table.reduce((sum, r) => sum + r.errors, 0);
  const skippedUnlabelled = table.reduce((sum, r) => sum + r.unlabelled, 0);
  const skippedInvalid = table.reduce((sum, r) => sum + r.invalid_label, 0);
  console.log(
    `Skipped: ${skippedErrors} error rows, ${skippedUnlabelled} unlabelled rows, ${skippedInvalid} rejected rows (human_label not match/mismatch).`,
  );
  if (skippedUnlabelled || skippedInvalid) {
    console.warn("WARNING: not every row has a valid human_label; the decision below is provisional.");
  }

  const passing = [...matchRates].filter(([, rate]) => rate >= MATCH_RATE_THRESHOLD).map(([n]) => n);
  console.log("");
  console.log(
    passing.length
      ? `Limit decision: N = ${Math.max(...passing)} (largest N with per-character human match rate >= ${MATCH_RATE_THRESHOLD * 100}%)`
      : `Limit decision: none above 1 (no N reached a per-character human match rate of ${MATCH_RATE_THRESHOLD * 100}%)`,
  );
}

// ---------- main ----------

const mode = process.argv[2];
try {
  if (mode === "run") await run();
  else if (mode === "score") await score();
  else {
    console.error("Usage: node scripts/multiref-bakeoff.mjs run | score [csv-path]");
    process.exit(1);
  }
} catch (error) {
  console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
