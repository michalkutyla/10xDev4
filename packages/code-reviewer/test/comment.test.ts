import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COMMENT_MARKER, renderFailureComment, renderReviewComment } from "../src/comment.ts";
import { ruleVerdict } from "../src/verdict.ts";
import { fakeRun } from "./fixtures.ts";

describe("renderReviewComment", () => {
  it("starts with the marker and shows the rule verdict, table and metrics", () => {
    const run = fakeRun([7, 7, 7, 7, 7, 7]);
    const comment = renderReviewComment(run, ruleVerdict(run.review.criteria));
    assert.ok(comment.startsWith(`${COMMENT_MARKER}\n`));
    assert.match(comment, /✅ AI code review: passed/);
    assert.match(comment, /\| Correctness \| 7\/10 \| correctness rationale \|/);
    assert.match(comment, /Model verdict: pass\n/);
    assert.match(comment, /~\$0\.0123 \(estimate\)/);
    assert.doesNotMatch(comment, /diff truncated/);
  });

  it("shows both verdicts when the model and the rule disagree", () => {
    const run = fakeRun([3, 7, 7, 7, 7, 7]); // the model says pass, the rule says fail
    const comment = renderReviewComment(run, ruleVerdict(run.review.criteria));
    assert.match(comment, /❌ AI code review: failed/);
    assert.match(comment, /Model verdict: pass ⚠️ differs from the rule verdict \(fail\)/);
  });

  it("escapes pipes and collapses newlines in table cells", () => {
    const run = fakeRun([7, 7, 7, 7, 7, 7]);
    run.review.criteria.simplicity.rationale = "a | b\nnext line";
    const comment = renderReviewComment(run, ruleVerdict(run.review.criteria));
    assert.match(comment, /\| a \\\| b next line \|/);
  });

  it("notes a truncated diff", () => {
    const run = fakeRun([7, 7, 7, 7, 7, 7], { truncated: true, diffChars: 90_000 });
    const comment = renderReviewComment(run, ruleVerdict(run.review.criteria));
    assert.match(comment, /diff truncated/);
  });
});

describe("renderFailureComment", () => {
  it("starts with the marker, gives the reason and no scores", () => {
    const comment = renderFailureComment("Review failed (error_max_budget_usd):\nbudget");
    assert.ok(comment.startsWith(`${COMMENT_MARKER}\n`));
    assert.match(comment, /could not run/);
    assert.match(comment, /Reason: Review failed \(error_max_budget_usd\): budget/);
    assert.doesNotMatch(comment, /\/10/);
  });
});
