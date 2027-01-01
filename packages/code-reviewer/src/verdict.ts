import type { ReviewCriteria } from "./review-schema.ts";

// The verdict rule (human decision, requirements.md): pass iff no criterion scores below MIN_SCORE
// and the average is at least MIN_AVERAGE. The model's own verdict is shown, but this one decides.
export const MIN_SCORE = 5;
export const MIN_AVERAGE = 7.0;

export interface RuleVerdict {
  verdict: "pass" | "fail";
  average: number;
  lowest: { name: string; score: number };
}

/** A score outside the 1-10 integer range: the schema cannot enforce it, so it fails the run instead of the verdict. */
export class InvalidScoreError extends Error {
  readonly criterion: string;
  readonly score: number;

  constructor(criterion: string, score: number) {
    super(`Invalid score for ${criterion}: ${score} (expected an integer from 1 to 10).`);
    this.name = "InvalidScoreError";
    this.criterion = criterion;
    this.score = score;
  }
}

export function ruleVerdict(criteria: ReviewCriteria): RuleVerdict {
  const entries = Object.entries(criteria);
  let lowest: { name: string; score: number } | undefined;
  let sum = 0;
  for (const [name, { score }] of entries) {
    if (!Number.isInteger(score) || score < 1 || score > 10) throw new InvalidScoreError(name, score);
    sum += score;
    if (!lowest || score < lowest.score) lowest = { name, score };
  }
  if (!lowest) throw new Error("The review has no criteria.");

  const average = sum / entries.length;
  const verdict = lowest.score >= MIN_SCORE && average >= MIN_AVERAGE ? "pass" : "fail";
  return { verdict, average, lowest };
}
