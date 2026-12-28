// Judge: compares a candidate scene against the reference with a per-feature checklist (strict JSON),
// using a model from a different vendor than the generator. The accept/reject decision is `computeVerdict`, not the model's.

import { z } from "zod";

import type { FeatureCheck, JudgeFeature, JudgeResult, Verdict } from "../../../types";
import { AiProviderError, isRecord, openRouterRequest, toDataUrl, type ImageInput } from "./openrouter";

export const JUDGE_MODEL = "anthropic/claude-sonnet-5.5";

/** Judge models the spike may compare (S-06 Phase 1); production uses `JUDGE_MODEL`. */
export const JUDGE_MODELS = ["anthropic/claude-haiku-4.5", "anthropic/claude-sonnet-5.5"] as const;
export type JudgeModel = (typeof JUDGE_MODELS)[number];

/** Fixed order of the checklist; `JudgeResult.checks` follows it. */
export const JUDGE_FEATURES = [
  "hair",
  "face",
  "eyes",
  "skin",
  "outfit",
  "accessories",
  "proportions",
] as const satisfies readonly JudgeFeature[];

export const CRITICAL_FEATURES: readonly JudgeFeature[] = ["hair", "face", "outfit", "accessories"];
export const MINOR_FEATURES: readonly JudgeFeature[] = ["eyes", "skin", "proportions"];

const JUDGE_TIMEOUT_MS = 30_000;
const CHECK_RESULTS = ["match", "mismatch", "not_visible"] as const;

const FEATURE_DESCRIPTIONS: Record<JudgeFeature, string> = {
  hair: "hair style, length and colour",
  face: "face shape",
  eyes: "eye shape and colour",
  skin: "skin / fur colour",
  outfit: "outfit and its colours",
  accessories:
    "signature accessories WORN as part of the character's identity (glasses, hat, jewellery, scarf, badge, ...); " +
    "objects the character holds, carries or interacts with (toys, tools, food, props) are NOT accessories, so " +
    "holding a different object or nothing is not a mismatch",
  proportions: "body proportions",
};

const INSTRUCTION = [
  "The first image above is Image 1 (REFERENCE). The second image above is Image 2 (CANDIDATE).",
  "Decide, feature by feature, whether the character in Image 2 (CANDIDATE) has the same appearance as the character in Image 1 (REFERENCE).",
  "Ignore pose, facial expression, background, lighting and composition: they are expected to differ.",
  "Also ignore objects the character holds or interacts with in either image: the scene decides those, they are not part of the character's appearance.",
  "For each feature answer `match`, `mismatch`, or `not_visible` (the feature cannot be seen in the candidate), with a short evidence sentence:",
  ...JUDGE_FEATURES.map((feature) => `- ${feature}: ${FEATURE_DESCRIPTIONS[feature]}`),
  "Finish with a one-sentence summary.",
].join("\n");

/**
 * Multi-character variant (F-03): the candidate may show several characters; only the figure matching Image 1 is
 * evaluated. Same checklist and schema as `INSTRUCTION`; only the framing differs.
 */
function multiCharacterInstruction({ characterName, otherCharacterCount }: MultiCharacterJudging): string {
  return [
    "The first image above is Image 1 (REFERENCE). The second image above is Image 2 (CANDIDATE).",
    `Image 1 (REFERENCE) shows one character, ${characterName}. Image 2 (CANDIDATE) is a scene that may show several characters: ` +
      `${characterName} and ${otherCharacterCount} other character${otherCharacterCount === 1 ? "" : "s"}.`,
    `First locate the one figure in Image 2 (CANDIDATE) that is ${characterName}, i.e. the figure that best matches the character in Image 1 (REFERENCE). ` +
      "Evaluate ONLY that figure; ignore every other character in the candidate, and do not borrow features from them.",
    "Characters may overlap: one may stand in front of another, ride on another's shoulders or back, sit on a lap, be carried or be hugged. " +
      `A figure that is partly hidden is still present: if the parts of a figure you can see match ${characterName}, that figure is ${characterName}.`,
    `If no figure in Image 2 (CANDIDATE) matches ${characterName}, do not answer \`match\` for ${CRITICAL_FEATURES.join(", ")}: answer \`mismatch\` and say in the evidence that ${characterName} was not found.`,
    "Where figures overlap, trace which hair, face, clothing and limbs belong to which figure. Never judge the figure by another character's body or clothes that cover or touch it.",
    "Judge every feature only from what is actually visible on that figure. A feature hidden behind another character, or cropped out of the image, is `not_visible`, never a `mismatch`. " +
      "If only part of a feature is visible, such as part of the outfit, answer from that part: when the visible part matches, the feature is a `match`.",
    "Decide, feature by feature, whether that figure has the same appearance as the character in Image 1 (REFERENCE).",
    `The figure must keep the apparent age and build of ${characterName} in Image 1 (REFERENCE): a child stays clearly child-sized next to the adults in the scene, ` +
      "and an adult stays adult-sized. A figure whose apparent age, size or build differs from the reference is a `mismatch` for proportions.",
    "Judge proportions from the figure's own body (head size, limb length, torso), not from how high it is in the image: " +
      "a child on an adult's shoulders, back or lap is higher up but no bigger, and a kneeling, sitting or crouching adult is lower but no smaller. " +
      "If too little of the body is visible to judge its size and build, proportions are `not_visible`.",
    `A feature that matches a different character in the scene but not ${characterName} in Image 1 (REFERENCE) is a \`mismatch\`, not a \`match\`.`,
    "Footwear is part of outfit: visible shoes, boots, sneakers or slippers that differ from the reference are an outfit `mismatch`; " +
      "footwear that is hidden or cropped is not evidence either way and must not turn outfit into a `mismatch` on its own.",
    "Ignore pose, facial expression, background, lighting and composition: they are expected to differ.",
    "Also ignore objects the character holds or interacts with in either image: the scene decides those, they are not part of the character's appearance.",
    "For each feature answer `match`, `mismatch`, or `not_visible` (the feature cannot be seen on that figure in the candidate), with a short evidence sentence:",
    ...JUDGE_FEATURES.map((feature) => `- ${feature}: ${FEATURE_DESCRIPTIONS[feature]}`),
    "Finish with a one-sentence summary.",
  ].join("\n");
}

const checkJsonSchema = {
  type: "object",
  properties: {
    result: { type: "string", enum: CHECK_RESULTS },
    evidence: { type: "string" },
  },
  required: ["result", "evidence"],
  additionalProperties: false,
};

// Checks are keyed by feature, so the schema itself enforces exactly one check per feature.
export const JUDGE_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    checks: {
      type: "object",
      properties: Object.fromEntries(JUDGE_FEATURES.map((feature) => [feature, checkJsonSchema])),
      required: [...JUDGE_FEATURES],
      additionalProperties: false,
    },
    summary: { type: "string" },
  },
  required: ["checks", "summary"],
  additionalProperties: false,
};

const checkSchema = z.object({ result: z.enum(CHECK_RESULTS), evidence: z.string() });
const judgeResponseSchema = z.object({
  checks: z.object({
    hair: checkSchema,
    face: checkSchema,
    eyes: checkSchema,
    skin: checkSchema,
    outfit: checkSchema,
    accessories: checkSchema,
    proportions: checkSchema,
  }),
  summary: z.string(),
});

/** Tells the judge the candidate shows several characters and which one Image 1 is. */
export interface MultiCharacterJudging {
  characterName: string;
  /** How many other characters the candidate is expected to show besides `characterName`. */
  otherCharacterCount: number;
}

export interface JudgeSceneInput {
  reference: ImageInput;
  candidate: ImageInput;
  /** Absent: the single-character instruction (request identical to S-03). */
  multiCharacter?: MultiCharacterJudging;
  /** Defaults to `JUDGE_MODEL`; the request is unchanged when absent. */
  model?: JudgeModel;
  apiKey: string;
  /** See `OpenRouterRequestOptions.baseUrl`. */
  baseUrl?: string;
  /** See `OpenRouterRequestOptions.signal`; never part of the request body. */
  signal?: AbortSignal;
}

function parseJudgeContent(json: Record<string, unknown>): z.infer<typeof judgeResponseSchema> {
  const choice: unknown = Array.isArray(json.choices) ? json.choices[0] : undefined;
  if (!isRecord(choice) || !isRecord(choice.message)) {
    throw new AiProviderError("bad_response", "Judge response has no choices[0].message");
  }
  if (choice.finish_reason === "content_filter") {
    throw new AiProviderError("content_filtered", "Judge response was blocked by a content filter");
  }
  const content = choice.message.content;
  if (typeof content !== "string") {
    throw new AiProviderError("bad_response", "Judge response content is not a string");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new AiProviderError("bad_response", "Judge response content is not valid JSON");
  }
  const result = judgeResponseSchema.safeParse(parsed);
  if (!result.success) {
    throw new AiProviderError(
      "bad_response",
      `Judge response does not match the checklist schema: ${result.error.message}`,
    );
  }
  return result.data;
}

export async function judgeScene({
  reference,
  candidate,
  multiCharacter,
  model = JUDGE_MODEL,
  apiKey,
  baseUrl,
  signal,
}: JudgeSceneInput): Promise<JudgeResult> {
  const instruction = multiCharacter ? multiCharacterInstruction(multiCharacter) : INSTRUCTION;
  const startedAt = Date.now();
  const { json, costUsd } = await openRouterRequest(
    "/chat/completions",
    {
      model,
      messages: [
        {
          role: "user",
          // Images first, in a fixed order (reference, then candidate), followed by the instruction.
          content: [
            { type: "image_url", image_url: { url: toDataUrl(reference) } },
            { type: "image_url", image_url: { url: toDataUrl(candidate) } },
            { type: "text", text: instruction },
          ],
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "appearance_checklist", strict: true, schema: JUDGE_RESPONSE_SCHEMA },
      },
      temperature: 0,
    },
    { apiKey, timeoutMs: JUDGE_TIMEOUT_MS, baseUrl, signal },
  );
  const durationMs = Date.now() - startedAt;

  const { checks, summary } = parseJudgeContent(json);
  return {
    checks: JUDGE_FEATURES.map((feature) => ({ feature, ...checks[feature] })),
    summary,
    costUsd,
    model,
    durationMs,
  };
}

export interface VerdictOptions {
  /**
   * The candidate shows several characters (F-03/S-06): `proportions` becomes critical, so a child drawn
   * adult-sized (or the reverse) rejects on its own.
   */
  multiCharacter?: boolean;
}

/**
 * The server-side accept/reject rule. Rejects on any critical mismatch, on 2 or more minor mismatches,
 * or when no critical feature is visible; accepts otherwise. A feature missing from `checks` counts as not visible.
 * With `multiCharacter`, `proportions` is critical too; without options the rule is unchanged.
 */
export function computeVerdict(checks: FeatureCheck[], options: VerdictOptions = {}): Verdict {
  const criticalFeatures: readonly JudgeFeature[] = options.multiCharacter
    ? [...CRITICAL_FEATURES, "proportions"]
    : CRITICAL_FEATURES;
  const byFeature = new Map(checks.map((check) => [check.feature, check]));
  const mismatches = checks.filter((check) => check.result === "mismatch");
  const reasons = mismatches.map((check) => `${check.feature}: ${check.evidence}`);

  const criticalMismatch = mismatches.some((check) => criticalFeatures.includes(check.feature));
  const minorMismatches = mismatches.filter(
    (check) => MINOR_FEATURES.includes(check.feature) && !criticalFeatures.includes(check.feature),
  ).length;
  const noCriticalVisible = CRITICAL_FEATURES.every(
    (feature) => (byFeature.get(feature)?.result ?? "not_visible") === "not_visible",
  );

  if (noCriticalVisible) {
    reasons.push("none of the critical features (hair, face, outfit, accessories) is visible");
  }
  return { accepted: !criticalMismatch && minorMismatches < 2 && !noCriticalVisible, reasons };
}

/** One character's verdict within a scene, as recorded in `scene_attempts.character_results`. */
export interface CharacterVerdict {
  name: string;
  accepted: boolean;
  reasons: string[];
}

export interface SceneVerdict {
  /** `true` only when there is at least one verdict and every character is accepted. */
  accepted: boolean;
  /** Names of the rejected characters, in input order. */
  failedCharacters: string[];
  /** Mismatch reasons of the rejected characters; prefixed with the name when the scene has several characters. */
  reasons: string[];
}

/** The scene rule (S-06): a scene is accepted only if every character's verdict is accepted. */
export function combineSceneVerdict(perCharacter: readonly CharacterVerdict[]): SceneVerdict {
  const rejected = perCharacter.filter((verdict) => !verdict.accepted);
  const named = perCharacter.length > 1;
  return {
    accepted: perCharacter.length > 0 && rejected.length === 0,
    failedCharacters: rejected.map((verdict) => verdict.name),
    reasons: rejected.flatMap((verdict) =>
      named ? verdict.reasons.map((reason) => `${verdict.name}: ${reason}`) : verdict.reasons,
    ),
  };
}
