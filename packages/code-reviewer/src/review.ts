import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { query, type ModelUsage } from "@anthropic-ai/claude-agent-sdk";
import { REVIEW_JSON_SCHEMA, REVIEWER_PROMPT, ReviewResult } from "./review-schema.ts";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_MODEL = "claude-sonnet-5-5";
const DEFAULT_SAMPLE = "sample-diff.patch";
// Hard ceiling per review: the SDK stops the run and returns error_max_budget_usd above it.
const MAX_BUDGET_USD = 0.5;
// About 15k tokens: enough for a typical PR, and a cap on what one review can cost.
export const MAX_DIFF_CHARS = 60_000;

export interface ReviewMeta {
  model: string;
  durationMs: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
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

/**
 * Token totals over every model call of the run. `usage` on the result covers only the main loop and leaves
 * cached input out, so input counts fresh, cache-written and cache-read tokens together.
 */
function sumUsage(models: readonly ModelUsage[]): { inputTokens: number; outputTokens: number } {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const m of models) {
    inputTokens += m.inputTokens + m.cacheCreationInputTokens + m.cacheReadInputTokens;
    outputTokens += m.outputTokens;
  }
  return { inputTokens, outputTokens };
}

export async function review(rawDiff: string, model = DEFAULT_MODEL): Promise<ReviewRun> {
  if (!rawDiff.trim()) throw new Error("The diff is empty: nothing to review.");

  const { diff, truncated } = limitDiff(rawDiff);
  const note = truncated ? `\n\n[The diff was truncated to the first ${MAX_DIFF_CHARS} characters.]` : "";

  const run = query({
    prompt: `Review this diff:\n\n${diff}${note}`,
    options: {
      systemPrompt: REVIEWER_PROMPT,
      model,
      settingSources: [], // no CLAUDE.md or .claude/ settings: the review sees only the prompt and the diff
      tools: [], // no file, shell or web tools: the diff is the whole input
      maxTurns: 2, // turn 1: assess the diff; turn 2: return the structured output
      maxBudgetUsd: MAX_BUDGET_USD,
      persistSession: false,
      outputFormat: { type: "json_schema", schema: REVIEW_JSON_SCHEMA },
    },
  });

  for await (const message of run) {
    if (message.type !== "result") continue;
    if (message.subtype !== "success") {
      throw new Error(`Review failed (${message.subtype}): ${message.errors.join("; ")}`);
    }
    const parsed = ReviewResult.safeParse(message.structured_output);
    if (!parsed.success) throw new Error(`Invalid structured output: ${parsed.error.message}`);
    return {
      review: parsed.data,
      meta: {
        model,
        durationMs: message.duration_ms,
        turns: message.num_turns,
        ...sumUsage(Object.values(message.modelUsage)),
        costUsd: message.total_cost_usd,
        diffChars: rawDiff.length,
        truncated,
      },
    };
  }
  throw new Error("The agent returned no result.");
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
  // Without ANTHROPIC_API_KEY the SDK falls back to the local Claude Code login (consumer terms; see README).
  const localEnv = `${PACKAGE_DIR}.env`;
  if (!process.env.ANTHROPIC_API_KEY && existsSync(localEnv)) process.loadEnvFile(localEnv);

  const { diff, source } = await readInput();
  // An empty REVIEW_MODEL= (as in .env.example) means "use the default".
  const model = process.env.REVIEW_MODEL?.trim() ? process.env.REVIEW_MODEL.trim() : DEFAULT_MODEL;
  const run = await review(diff, model);
  console.log(JSON.stringify(run, null, 2));

  const { meta } = run;
  console.error(
    `[code-reviewer] ${source} → ${run.review.verdict} | ${meta.model} | ${meta.durationMs} ms | ` +
      `${meta.turns} turns | ${meta.inputTokens} in / ${meta.outputTokens} out | ` +
      `~$${meta.costUsd.toFixed(5)} (SDK estimate)` +
      (meta.truncated ? " | diff truncated" : ""),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`[code-reviewer] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
