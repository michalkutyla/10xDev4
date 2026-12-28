import { z } from "zod";

// One criterion: a score and the reason for it. The 1-10 range is stated in the description and the prompt,
// not with min/max: Anthropic's structured output rejects minimum/maximum on numbers.
export const ReviewCriterion = z.object({
  score: z.number().describe("Integer score from 1 (worst) to 10 (best)."),
  rationale: z.string().describe("Why this score was given; concrete enough to explain a low score."),
});
export type ReviewCriterion = z.infer<typeof ReviewCriterion>;

// The six criteria from context/changes/ci-cd-code-review/requirements.md, each with a 1/10 rubric.
export const ReviewCriteria = z.object({
  correctness: ReviewCriterion.describe(
    "Does the change do what its title/description claims, without logic errors, unhandled errors or missed edge cases " +
      "(null, empty list, attempt limits)? 1: a visible bug on the main path. 10: no concerns.",
  ),
  securityIsolation: ReviewCriterion.describe(
    "Security and per-user data isolation: new tables have RLS with one policy per operation keyed on owner_id; " +
      "files go to the private `images` bucket under `<user_id>/<kind>/`; no service_role key in app code; " +
      "no secrets in code; API input is validated. 1: data leaks across accounts or a secret in the diff. " +
      "10: every isolation rule holds.",
  ),
  testsRiskCoverage: ReviewCriterion.describe(
    "Is changed behaviour covered by a test at the right level? A new owned table or file kind has cross-account " +
      "cases in tests/isolation.test.ts; E2E tests use role/label/text locators and never waitForTimeout. " +
      "1: significant logic change without any test. 10: the risk is covered at the right level.",
  ),
  projectConventions: ReviewCriterion.describe(
    "Follows the repo conventions: Astro for static content, React only for interactivity; cn() for class names; " +
      "zod validation and `export const prerender = false` in API routes; services in src/lib/services/, shared " +
      "types in src/types.ts; migration naming YYYYMMDDHHmmss_description.sql. 1: breaks several conventions. " +
      "10: indistinguishable from the rest of the repo.",
  ),
  simplicity: ReviewCriterion.describe(
    "No needless complexity, duplication or dead code; names say what things do; the change has one purpose " +
      "(no unrelated edits). 1: hard to tell what it does and why. 10: reads effortlessly.",
  ),
  documentation: ReviewCriterion.describe(
    "Is a behaviour or contract change reflected in context/ (plan, roadmap), README or " +
      "docs/reference/contract-surfaces.md, and does the PR description explain why? 1: contract changed with no " +
      "trace. 10: a reviewer does not have to guess the intent.",
  ),
});
export type ReviewCriteria = z.infer<typeof ReviewCriteria>;

export const ReviewResult = z.object({
  criteria: ReviewCriteria,
  verdict: z.enum(["pass", "fail"]).describe("Authoritative overall verdict for the change."),
  summary: z.string().describe("Markdown summary for a PR comment: lead with the verdict, then the key findings."),
});
export type ReviewResult = z.infer<typeof ReviewResult>;

// The prompt repeats the part of the contract the schema does not enforce: integers from 1 to 10.
export const REVIEWER_PROMPT = `You are a rigorous code reviewer for DoodleFam, an Astro 7 + React 19 app on Cloudflare Workers with Supabase (RLS, private Storage) and OpenRouter image generation.

Review the supplied diff and return ONLY the structured object the schema defines - no prose outside it.

Score these six criteria, each as an INTEGER from 1 (worst) to 10 (best), and give each a concrete rationale that justifies the number (especially low scores), citing files from the diff:
- correctness - does the change do what it claims, including edge cases and error paths?
- securityIsolation - RLS keyed on owner_id, private per-user storage paths, no service_role, no secrets, validated input
- testsRiskCoverage - are risky paths tested in proportion to their risk?
- projectConventions - does it follow the repo conventions named in the schema?
- simplicity - is it as simple as the problem allows, with one purpose?
- documentation - are contract changes and non-obvious decisions documented?

Judge only what the diff shows; if the diff was truncated, say so in the summary and do not guess about the missing part.

Then emit a single authoritative \`verdict\` ("pass" or "fail") and a \`summary\` written as markdown suitable for a PR comment.`;

// JSON Schema for the Claude Agent SDK outputFormat, derived from the same zod object.
export const REVIEW_JSON_SCHEMA = z.toJSONSchema(ReviewResult, { target: "draft-07" });
