import type { ReviewCriteria } from "./review-schema.ts";
import type { ReviewRun } from "./review.ts";
import { MIN_AVERAGE, MIN_SCORE, type RuleVerdict } from "./verdict.ts";

/** First line of every reviewer comment; Phase 2 finds the comment to update by it. */
export const COMMENT_MARKER = "<!-- ai-cr -->";

const CRITERION_LABELS: Record<keyof ReviewCriteria, string> = {
  correctness: "Correctness",
  securityIsolation: "Security & data isolation",
  testsRiskCoverage: "Tests & risk coverage",
  projectConventions: "Project conventions",
  simplicity: "Simplicity & readability",
  documentation: "Documentation & decision trail",
};

// Failure reasons are logs, not prose: keep the comment short.
const MAX_REASON_CHARS = 500;

function oneLine(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, " ").trim();
}

/** A markdown table cell: `|` escaped, newlines collapsed so the row stays one line. */
export function tableCell(text: string): string {
  return oneLine(text).replace(/\|/g, "\\|");
}

function label(name: string): string {
  return name in CRITERION_LABELS ? CRITERION_LABELS[name as keyof ReviewCriteria] : name;
}

export function renderReviewComment(run: ReviewRun, verdict: RuleVerdict): string {
  const { review, meta } = run;
  const passed = verdict.verdict === "pass";
  const rows = Object.entries(review.criteria).map(
    ([name, c]) => `| ${tableCell(label(name))} | ${c.score}/10 | ${tableCell(c.rationale)} |`,
  );
  const modelVerdict =
    review.verdict === verdict.verdict
      ? `Model verdict: ${review.verdict}`
      : `Model verdict: ${review.verdict} ⚠️ differs from the rule verdict (${verdict.verdict}); the rule decides.`;
  const metrics = [
    meta.model,
    `${(meta.durationMs / 1000).toFixed(1)} s`,
    `${meta.turns} turns`,
    `${meta.inputTokens} in / ${meta.outputTokens} out tokens`,
    `~$${meta.costUsd.toFixed(4)} (estimate)`,
    ...(meta.truncated ? [`⚠️ diff truncated (${meta.diffChars} characters, only the start was reviewed)`] : []),
  ];

  return [
    COMMENT_MARKER,
    `## ${passed ? "✅" : "❌"} AI code review: ${passed ? "passed" : "failed"}`,
    "",
    `Rule: every score ≥ ${MIN_SCORE} and average ≥ ${MIN_AVERAGE.toFixed(1)}. ` +
      `Average ${verdict.average.toFixed(2)}, lowest ${label(verdict.lowest.name)} ${verdict.lowest.score}.`,
    "",
    "| Criterion | Score | Rationale |",
    "| --- | --- | --- |",
    ...rows,
    "",
    modelVerdict,
    "",
    review.summary.trim(),
    "",
    `<sub>${metrics.join(" · ")}</sub>`,
    "",
  ].join("\n");
}

/** The comment for a run that could not review: the same marker, a short reason, no scores. */
export function renderFailureComment(message: string): string {
  const reason = oneLine(message);
  const short = reason.length > MAX_REASON_CHARS ? `${reason.slice(0, MAX_REASON_CHARS)}…` : reason;
  return [
    COMMENT_MARKER,
    "## ⚠️ AI code review could not run",
    "",
    `Reason: ${short || "unknown error"}`,
    "",
    "No scores were produced for this run. See the workflow log for details.",
    "",
  ].join("\n");
}
