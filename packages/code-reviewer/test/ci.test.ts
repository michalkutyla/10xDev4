import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runCi } from "../src/ci.ts";
import { COMMENT_MARKER } from "../src/comment.ts";
import type { review } from "../src/review.ts";
import { fakeRun } from "./fixtures.ts";

function setup(diff: string): { dir: string; env: NodeJS.ProcessEnv } {
  const dir = mkdtempSync(join(tmpdir(), "ai-cr-test-"));
  writeFileSync(join(dir, "diff.patch"), diff);
  writeFileSync(join(dir, "github_output"), "");
  return {
    dir,
    env: { DIFF_FILE: "diff.patch", OUT_DIR: "out", GITHUB_OUTPUT: join(dir, "github_output"), PR_TITLE: "Add tags" },
  };
}

const silent = (): void => undefined;

describe("runCi", () => {
  it("writes the failure comment and verdict=error for an empty diff, without calling the model", async () => {
    const { dir, env } = setup("  \n");
    let called = false;
    const stub: typeof review = () => {
      called = true;
      return Promise.resolve(fakeRun([7, 7, 7, 7, 7, 7]));
    };

    const code = await runCi({ review: stub, env, cwd: dir, log: silent });

    assert.equal(code, 1);
    assert.equal(called, false);
    const comment = readFileSync(join(dir, "out", "comment.md"), "utf8");
    assert.ok(comment.startsWith(`${COMMENT_MARKER}\n`));
    assert.match(comment, /diff is empty/);
    assert.equal(readFileSync(join(dir, "github_output"), "utf8"), "verdict=error\n");
  });

  it("writes review.json, comment.md and the rule verdict on success", async () => {
    const { dir, env } = setup("+ added line\n");
    let input: Parameters<typeof review>[0] | undefined;
    const stub: typeof review = (i) => {
      input = i;
      return Promise.resolve(fakeRun([4, 9, 9, 9, 9, 9]));
    };

    const code = await runCi({ review: stub, env, cwd: dir, log: silent });

    assert.equal(code, 0);
    assert.equal(input?.title, "Add tags");
    const saved = JSON.parse(readFileSync(join(dir, "out", "review.json"), "utf8")) as { verdict: { verdict: string } };
    assert.equal(saved.verdict.verdict, "fail");
    assert.match(readFileSync(join(dir, "out", "comment.md"), "utf8"), /❌ AI code review: failed/);
    assert.equal(readFileSync(join(dir, "github_output"), "utf8"), "verdict=fail\n");
  });

  it("reports an out-of-range score as an error, not a verdict", async () => {
    const { dir, env } = setup("+ added line\n");
    const stub: typeof review = () => Promise.resolve(fakeRun([11, 7, 7, 7, 7, 7]));

    const code = await runCi({ review: stub, env, cwd: dir, log: silent });

    assert.equal(code, 1);
    assert.equal(readFileSync(join(dir, "github_output"), "utf8"), "verdict=error\n");
  });
});
