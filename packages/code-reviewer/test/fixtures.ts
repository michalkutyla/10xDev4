import type { ReviewRun } from "../src/review.ts";
import type { ReviewCriteria } from "../src/review-schema.ts";

const NAMES = [
  "correctness",
  "securityIsolation",
  "testsRiskCoverage",
  "projectConventions",
  "simplicity",
  "documentation",
] as const;

/** Builds criteria from six scores in schema order (missing scores default to 7). */
export function criteria(scores: readonly number[]): ReviewCriteria {
  return Object.fromEntries(
    NAMES.map((name, i) => [name, { score: scores[i] ?? 7, rationale: `${name} rationale` }]),
  ) as ReviewCriteria;
}

/** A complete review run, as review() would return it, without calling a model. */
export function fakeRun(scores: readonly number[], overrides: Partial<ReviewRun["meta"]> = {}): ReviewRun {
  return {
    review: { criteria: criteria(scores), verdict: "pass", summary: "Looks fine overall." },
    meta: {
      model: "claude-test",
      durationMs: 12_345,
      turns: 2,
      inputTokens: 1000,
      outputTokens: 200,
      costUsd: 0.01234,
      diffChars: 3000,
      truncated: false,
      ...overrides,
    },
  };
}
