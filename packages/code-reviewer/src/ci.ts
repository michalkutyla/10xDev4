import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderFailureComment, renderReviewComment } from "./comment.ts";
import { loadLocalEnv, resolveModel, review } from "./review.ts";
import { ruleVerdict } from "./verdict.ts";

/**
 * CI entry point (`npm run ci`). Inputs come from the environment:
 * DIFF_FILE (required), PR_TITLE, PR_BODY, REVIEW_MODEL, OUT_DIR; auth from CLAUDE_CODE_OAUTH_TOKEN or
 * ANTHROPIC_API_KEY. Writes OUT_DIR/review.json and OUT_DIR/comment.md, and `verdict=pass|fail|error`
 * to $GITHUB_OUTPUT when set. Returns the exit code: 0 when the review ran (pass or fail), 1 when it could not.
 */
export interface CiDeps {
  review: typeof review;
  env: NodeJS.ProcessEnv;
  /** Base for relative paths. `npm run --prefix` runs in the package dir, so main passes the caller's dir. */
  cwd: string;
  log: (message: string) => void;
}

export async function runCi({ review: runReview, env, cwd, log }: CiDeps): Promise<number> {
  // An empty OUT_DIR means "use the default", like REVIEW_MODEL.
  const outDir = resolve(cwd, env.OUT_DIR?.trim() ? env.OUT_DIR.trim() : join(tmpdir(), "ai-cr"));

  const writeVerdict = (verdict: string): void => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `verdict=${verdict}\n`);
  };

  try {
    mkdirSync(outDir, { recursive: true });
    const diffFile = env.DIFF_FILE?.trim();
    if (!diffFile) throw new Error("DIFF_FILE is not set: nothing to review.");
    const diff = readFileSync(resolve(cwd, diffFile), "utf8");
    if (!diff.trim()) throw new Error("The diff is empty: nothing to review.");

    const run = await runReview({ diff, title: env.PR_TITLE, body: env.PR_BODY }, resolveModel(env.REVIEW_MODEL));
    const verdict = ruleVerdict(run.review.criteria);

    writeFileSync(join(outDir, "review.json"), `${JSON.stringify({ ...run, verdict }, null, 2)}\n`);
    writeFileSync(join(outDir, "comment.md"), renderReviewComment(run, verdict));
    writeVerdict(verdict.verdict);

    const { meta } = run;
    log(
      `[code-reviewer] ${verdict.verdict} (model: ${run.review.verdict}) | avg ${verdict.average.toFixed(2)} | ` +
        `${meta.model} | ${meta.durationMs} ms | ~$${meta.costUsd.toFixed(4)} | ${outDir}`,
    );
    return 0;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    log(`[code-reviewer] review failed: ${message}`);
    try {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "comment.md"), renderFailureComment(message));
      writeVerdict("error");
    } catch (writeError: unknown) {
      log(`[code-reviewer] could not write the failure output: ${String(writeError)}`);
    }
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadLocalEnv();
  process.exitCode = await runCi({
    review,
    env: process.env,
    cwd: process.env.INIT_CWD ?? process.cwd(),
    log: (message) => {
      console.error(message);
    },
  });
}
