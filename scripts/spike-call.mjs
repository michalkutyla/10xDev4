// F-02/F-03 spike: one generate + one judge per character, printed and saved to tmp/spike/.
// Run: BASE_URL=http://localhost:4321 SPIKE_EMAIL=... SPIKE_PASSWORD=... SPIKE_REF=tmp/leon.jpeg SPIKE_PROMPT="..." npm run spike
// Several characters (1-5): SPIKE_REF=tmp/ala.png,tmp/bob.png [SPIKE_NAMES=Ala,Bob] (names default to file base names).
// Optional: SPIKE_MODEL to override the default generator model.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { callSpike, signIn } from "./spike-client.mjs";

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const OUTPUT_DIR = "tmp/spike";

const env = {
  BASE_URL: process.env.BASE_URL ?? "http://localhost:4321",
  SPIKE_EMAIL: process.env.SPIKE_EMAIL,
  SPIKE_PASSWORD: process.env.SPIKE_PASSWORD,
  SPIKE_REF: process.env.SPIKE_REF,
  SPIKE_PROMPT: process.env.SPIKE_PROMPT,
};
const missing = Object.entries(env)
  .filter(([, value]) => !value)
  .map(([name]) => name);
if (missing.length) {
  console.error(`Missing env: ${missing.join(", ")}`);
  process.exit(1);
}

const splitList = (value) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
const referencePaths = splitList(env.SPIKE_REF);
const names = process.env.SPIKE_NAMES
  ? splitList(process.env.SPIKE_NAMES)
  : referencePaths.map((referencePath) => path.basename(referencePath, path.extname(referencePath)));
if (referencePaths.length === 0) {
  console.error("SPIKE_REF has no paths");
  process.exit(1);
}
if (names.length !== referencePaths.length) {
  console.error(
    `SPIKE_NAMES has ${names.length} names but SPIKE_REF has ${referencePaths.length} paths; send one name per reference`,
  );
  process.exit(1);
}

try {
  const session = await signIn(env.BASE_URL, env.SPIKE_EMAIL, env.SPIKE_PASSWORD);
  console.log(`Signed in at ${session.baseUrl}; calling spike (can take up to ~2 min)...`);

  const { status, ok, body, wallMs } = await callSpike(session, {
    references: referencePaths.map((referencePath, index) => ({ path: referencePath, name: names[index] })),
    scenePrompt: env.SPIKE_PROMPT,
    generatorModel: process.env.SPIKE_MODEL,
  });

  if (!ok) {
    console.error(`FAIL  ${status} after ${wallMs} ms`);
    console.error(JSON.stringify(body, null, 2));
    process.exit(1);
  }

  const { models, image, characters, scene, timings, cost, sizes } = body;
  const extension = EXTENSIONS[image.mediaType] ?? "bin";
  await mkdir(OUTPUT_DIR, { recursive: true });
  const imagePath = path.join(OUTPUT_DIR, `spike-${new Date().toISOString().replace(/[:.]/g, "-")}.${extension}`);
  await writeFile(imagePath, Buffer.from(image.base64, "base64"));

  console.log(`PASS  ${status}`);
  console.log(`models   generator=${models.generator} judge=${models.judge}`);
  for (const character of characters) {
    const { verdict } = character;
    console.log(
      `verdict  [${character.name}] accepted=${verdict.accepted} judgeMs=${character.judgeMs} judgeUsd=${character.judgeUsd}` +
        (verdict.reasons.length ? ` reasons=${verdict.reasons.join("; ")}` : ""),
    );
    console.log(`checks   [${character.name}] ${JSON.stringify(character.checks)}`);
  }
  console.log(`scene    accepted=${scene.accepted} (${characters.length} character(s))`);
  console.log(
    `timings  wallMs=${wallMs} totalMs=${timings.totalMs} generateMs=${timings.generateMs} judgesWallMs=${timings.judgesWallMs}`,
  );
  console.log(`cost     totalUsd=${cost.totalUsd} generateUsd=${cost.generateUsd} judgeUsd=${cost.judgeUsd}`);
  console.log(
    `sizes    referenceBytes=${sizes.referenceBytes.join(",")} imageBytes=${sizes.imageBytes} responseBase64Chars=${sizes.responseBase64Chars}`,
  );
  console.log(`image    ${imagePath} (${image.mediaType})`);
} catch (error) {
  console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
