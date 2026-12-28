import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { ToolLoopAgent, Output, isStepCount } from "ai";
import { REVIEWER_PROMPT, ReviewResult } from "./review-schema.ts";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_MODEL = "z-ai/glm-5.3";
const DEFAULT_SAMPLE = "sample-diff.patch";
// About 15k tokens: enough for a typical PR, and a hard cap on what one review can cost.
export const MAX_DIFF_CHARS = 60_000;

export interface ReviewMeta {
  model: string;
  durationMs: number;
  steps: number;
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  costUsd: number | undefined;
  diffChars: number;
  truncated: boolean;
}

export interface ReviewRun {
  review: ReviewResult;
  meta: ReviewMeta;
}

/** Cuts the diff to `max` characters so one review has a bounded cost; the model is told when that happened. */
export function limitDiff(diff: string, max = MAX_DIFF_CHARS): { diff: string; truncated: boolean } {
  if (diff.length <= max) return { diff, truncated: false };
  return { diff: diff.slice(0, max), truncated: true };
}

/** Sums OpenRouter's billed cost over all steps; undefined when the provider did not report it. */
function sumCost(steps: readonly { providerMetadata?: Record<string, unknown> }[]): number | undefined {
  let total: number | undefined;
  for (const step of steps) {
    const openrouter = step.providerMetadata?.openrouter as { usage?: { cost?: unknown } } | undefined;
    const cost = openrouter?.usage?.cost;
    if (typeof cost === "number") total = (total ?? 0) + cost;
  }
  return total;
}

export async function review(rawDiff: string, model = DEFAULT_MODEL): Promise<ReviewRun> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set (see packages/code-reviewer/.env.example).");
  if (!rawDiff.trim()) throw new Error("The diff is empty: nothing to review.");

  const { diff, truncated } = limitDiff(rawDiff);
  const openrouter = createOpenRouter({ apiKey });
  const reviewer = new ToolLoopAgent({
    model: openrouter(model, { usage: { include: true } }),
    instructions: REVIEWER_PROMPT,
    tools: {},
    output: Output.object({ schema: ReviewResult }),
    stopWhen: isStepCount(2),
  });

  const note = truncated ? `\n\n[The diff was truncated to the first ${MAX_DIFF_CHARS} characters.]` : "";
  const started = Date.now();
  const result = await reviewer.generate({ prompt: `Review this diff:\n\n${diff}${note}` });

  return {
    review: result.output,
    meta: {
      model,
      durationMs: Date.now() - started,
      steps: result.steps.length,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      costUsd: sumCost(result.steps),
      diffChars: rawDiff.length,
      truncated,
    },
  };
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Piped stdin wins (`git diff | npm run review`); otherwise a file from data/ (default: the sample diff). */
async function readInput(): Promise<{ diff: string; source: string }> {
  if (!process.stdin.isTTY) {
    const piped = await readStdin();
    if (piped.trim()) return { diff: piped, source: "stdin" };
  }
  const name = process.argv[2] ?? DEFAULT_SAMPLE;
  const path = new URL(`../data/${name}`, import.meta.url);
  return { diff: readFileSync(path, "utf8"), source: `data/${name}` };
}

async function main(): Promise<void> {
  const localEnv = `${PACKAGE_DIR}.env`;
  if (!process.env.OPENROUTER_API_KEY && existsSync(localEnv)) process.loadEnvFile(localEnv);

  const { diff, source } = await readInput();
  // An empty REVIEW_MODEL= (as in .env.example) means "use the default".
  const model = process.env.REVIEW_MODEL?.trim() ? process.env.REVIEW_MODEL.trim() : DEFAULT_MODEL;
  const run = await review(diff, model);
  console.log(JSON.stringify(run, null, 2));

  const { meta } = run;
  const cost = meta.costUsd === undefined ? "n/a" : `$${meta.costUsd.toFixed(5)}`;
  console.error(
    `[code-reviewer] ${source} → ${run.review.verdict} | ${meta.model} | ${meta.durationMs} ms | ` +
      `${meta.inputTokens ?? "?"} in / ${meta.outputTokens ?? "?"} out | ${cost}` +
      (meta.truncated ? " | diff truncated" : ""),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`[code-reviewer] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
