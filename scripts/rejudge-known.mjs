// S-06 phase 1: re-judge the F-03 matrix images that hold the known judge misses (Tim drawn wrong but accepted),
// using the spike endpoint's judge-only mode (no generate call). Prints each character's new verdict next to the
// human label from the F-03 run, then whether the stricter judge meets the phase's bar.
//
// Run (spends real money on judge calls only, about 13 x $0.005; local dev server must be running with
// SPIKE_ENABLED=true; the F-03 matrix outputs in tmp/multiref/ must exist):
//   BASE_URL=http://localhost:4321 SPIKE_EMAIL=... SPIKE_PASSWORD=... node scripts/rejudge-known.mjs

import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import { callSpike, signIn } from "./spike-client.mjs";

const OUTPUT_DIR = "tmp/multiref";
const REFERENCES_MANIFEST = path.join(OUTPUT_DIR, "references", "manifest.json");
const RESULTS_CSV = path.join(OUTPUT_DIR, "results.csv");
/** Matrix images holding the known misses; image tmp/multiref/<n>/<promptId>.png used the first n characters. */
const KNOWN_IMAGES = [
  { n: 5, promptId: "01" },
  { n: 5, promptId: "02" },
  { n: 3, promptId: "04" },
];
/** Phase bar: every known miss rejected, at most this many other characters rejected. */
const MAX_OTHER_REJECTS = 1;

// ---------- CSV (same parser as scripts/multiref-bakeoff.mjs) ----------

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

// ---------- inputs ----------

async function loadReferences() {
  if (!existsSync(REFERENCES_MANIFEST)) {
    throw new Error(`${REFERENCES_MANIFEST} not found; run \`node scripts/multiref-references.mjs\` first`);
  }
  const manifest = JSON.parse(await readFile(REFERENCES_MANIFEST, "utf8"));
  const references = (manifest.characters ?? []).map((c) => ({ name: c.name, path: c.file }));
  const maxN = Math.max(...KNOWN_IMAGES.map((image) => image.n));
  if (references.length < maxN) {
    throw new Error(`${REFERENCES_MANIFEST} lists ${references.length} characters; need ${maxN}`);
  }
  const unusable = references.filter((r) => typeof r.path !== "string" || !existsSync(r.path));
  if (unusable.length) {
    throw new Error(`missing reference files for: ${unusable.map((r) => r.name).join(", ")}`);
  }
  return references;
}

/** Map of "n/promptId/character" -> human label (match | mismatch | ""). */
async function loadHumanLabels() {
  if (!existsSync(RESULTS_CSV)) {
    throw new Error(`${RESULTS_CSV} not found (the F-03 matrix results with human labels)`);
  }
  const [header, ...records] = parseCsv(await readFile(RESULTS_CSV, "utf8"));
  const index = Object.fromEntries((header ?? []).map((name, i) => [name.trim(), i]));
  const missing = ["n", "prompt_id", "character", "judge_accepted", "human_label"].filter((name) => !(name in index));
  if (missing.length) {
    throw new Error(`${RESULTS_CSV} is missing columns: ${missing.join(", ")}`);
  }
  const labels = new Map();
  for (const record of records) {
    const get = (name) => (record[index[name]] ?? "").trim();
    labels.set(`${get("n")}/${get("prompt_id")}/${get("character")}`, {
      human: get("human_label").toLowerCase(),
      oldAccepted: get("judge_accepted").toLowerCase(),
    });
  }
  return labels;
}

// ---------- main ----------

async function main() {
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

  const allReferences = await loadReferences();
  const labels = await loadHumanLabels();
  for (const { n, promptId } of KNOWN_IMAGES) {
    const imagePath = path.join(OUTPUT_DIR, String(n), `${promptId}.png`);
    if (!existsSync(imagePath)) throw new Error(`${imagePath} not found`);
  }

  const session = await signIn(env.BASE_URL, env.SPIKE_EMAIL, env.SPIKE_PASSWORD);
  console.log(`Signed in at ${session.baseUrl}; re-judging ${KNOWN_IMAGES.length} images (judge-only, no generate)`);

  const rows = [];
  let spentUsd = 0;
  let failed = false;
  for (const { n, promptId } of KNOWN_IMAGES) {
    const imagePath = path.join(OUTPUT_DIR, String(n), `${promptId}.png`);
    const references = allReferences.slice(0, n);
    const { status, ok, body } = await callSpike(session, {
      references,
      candidatePath: imagePath,
      judgeModel: process.env.SPIKE_JUDGE_MODEL,
    });
    if (!ok) {
      failed = true;
      console.error(
        `${imagePath}  ERROR ${body?.error?.kind ?? `http_${status}`}: ${body?.error?.message ?? body?.raw}`,
      );
      continue;
    }
    if (typeof body.cost?.totalUsd === "number") spentUsd += body.cost.totalUsd;
    const characters = Array.isArray(body.characters) ? body.characters : [];
    references.forEach((reference, i) => {
      const character = characters[i];
      if (character?.name !== reference.name) {
        failed = true;
        console.error(`${imagePath}  ERROR no verdict for ${reference.name}`);
        return;
      }
      const label = labels.get(`${n}/${promptId}/${reference.name}`) ?? { human: "", oldAccepted: "" };
      rows.push({
        image: `${n}/${promptId}`,
        character: reference.name,
        human_label: label.human || "(none)",
        old_accepted: label.oldAccepted || "(none)",
        new_accepted: character.verdict.accepted,
        reasons: character.verdict.reasons.join("; "),
      });
    });
  }

  console.table(rows);

  const knownMisses = rows.filter((r) => r.human_label === "mismatch");
  const others = rows.filter((r) => r.human_label !== "mismatch");
  const missesRejected = knownMisses.filter((r) => !r.new_accepted).length;
  const othersRejected = others.filter((r) => !r.new_accepted);
  console.log("");
  console.log(`Known misses (human mismatch) rejected: ${missesRejected}/${knownMisses.length}`);
  console.log(
    `Other characters rejected: ${othersRejected.length}/${others.length}` +
      (othersRejected.length ? ` (${othersRejected.map((r) => `${r.image} ${r.character}`).join(", ")})` : ""),
  );
  console.log(`Spent: $${spentUsd.toFixed(4)}`);

  const pass =
    !failed &&
    knownMisses.length > 0 &&
    missesRejected === knownMisses.length &&
    othersRejected.length <= MAX_OTHER_REJECTS;
  console.log(
    pass
      ? `PASS  every known miss rejected, at most ${MAX_OTHER_REJECTS} other character rejected`
      : "FAIL  the stricter judge does not meet the phase bar (see above)",
  );
  if (!pass) process.exit(1);
}

try {
  await main();
} catch (error) {
  console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
