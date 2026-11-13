// Judge: compares a candidate scene against the reference with a per-feature checklist (strict JSON),
// using a model from a different vendor than the generator. The accept/reject decision is `computeVerdict`, not the model's.
// Scenes with several characters are judged either per character (N targeted calls in parallel) or in one
// combined call; `computeSceneVerdict` turns the per-character verdicts into the scene's.

import { z } from "zod";

import type {
  CharacterJudgement,
  FeatureCheck,
  JudgeFeature,
  JudgeResult,
  NamedReference,
  SceneJudgeResult,
  SceneVerdict,
  Verdict,
} from "../../../types";
import { MAX_SCENE_CHARACTERS } from "./imageGenerator";
import { AiProviderError, isRecord, openRouterRequest, toDataUrl, type ImageInput } from "./openrouter";

export const JUDGE_MODEL = "anthropic/claude-haiku-4.5";
/** Judge models the multi-reference spike compares; `JUDGE_MODEL` is the default. */
export const JUDGE_MODELS = ["anthropic/claude-haiku-4.5", "anthropic/claude-sonnet-5.5"] as const;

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

// Shared tail of every judge instruction: what to ignore, the checklist and the summary.
const CHECKLIST_LINES = [
  "Ignore pose, facial expression, background, lighting and composition: they are expected to differ.",
  "Also ignore objects the character holds or interacts with in either image: the scene decides those, they are not part of the character's appearance.",
  "For each feature answer `match`, `mismatch`, or `not_visible` (the feature cannot be seen in the candidate), with a short evidence sentence:",
  ...JUDGE_FEATURES.map((feature) => `- ${feature}: ${FEATURE_DESCRIPTIONS[feature]}`),
  "Finish with a one-sentence summary.",
];

// Single-reference instruction; must stay byte-identical to keep the single-character judge behaviour.
const INSTRUCTION = [
  "The first image above is Image 1 (REFERENCE). The second image above is Image 2 (CANDIDATE).",
  "Decide, feature by feature, whether the character in Image 2 (CANDIDATE) has the same appearance as the character in Image 1 (REFERENCE).",
  ...CHECKLIST_LINES,
].join("\n");

export interface JudgeTarget {
  /** The character that should look like the reference. */
  name: string;
  /** How many characters the scene was generated with. */
  characterCount: number;
}

/** Instruction for one character of a multi-character scene; the candidate is the last image. */
function targetedInstruction({ name, characterCount }: JudgeTarget): string {
  return [
    `The first image above is Image 1 (REFERENCE): it shows the character "${name}". The second and last image above is Image 2 (CANDIDATE).`,
    `Image 2 (CANDIDATE) is a scene that may show up to ${characterCount} different characters. Find "${name}" in it and judge only that character; ignore every other character.`,
    `Decide, feature by feature, whether "${name}" in Image 2 (CANDIDATE) has the same appearance as the character in Image 1 (REFERENCE).`,
    ...CHECKLIST_LINES,
  ].join("\n");
}

/** Combined key of the n-th reference (1-based); positional because names are user text and can collide. */
function characterKey(position: number): string {
  return `character_${position}`;
}

/** Instruction for the combined judge: N references, then the candidate as the last image (Image N+1). */
function combinedInstruction(references: NamedReference[]): string {
  const count = references.length;
  const candidate = count + 1;
  return [
    `The first ${count} images above are the REFERENCES, one per character:`,
    ...references.map(
      (reference, index) =>
        `- Image ${index + 1} (REFERENCE) shows "${reference.name}"; report it as ${characterKey(index + 1)}.`,
    ),
    `The last image above is Image ${candidate} (CANDIDATE): a scene that should show all ${count} characters.`,
    `For every character, find them in Image ${candidate} (CANDIDATE) and decide, feature by feature, whether they have the same appearance as in their own REFERENCE image. Do not compare characters with each other.`,
    ...CHECKLIST_LINES,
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
const checksJsonSchema = {
  type: "object",
  properties: Object.fromEntries(JUDGE_FEATURES.map((feature) => [feature, checkJsonSchema])),
  required: [...JUDGE_FEATURES],
  additionalProperties: false,
};

export const JUDGE_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    checks: checksJsonSchema,
    summary: { type: "string" },
  },
  required: ["checks", "summary"],
  additionalProperties: false,
};

/** Combined-judge schema for `count` characters: `characters.character_1..N`, each a feature-keyed checklist. */
function combinedResponseJsonSchema(count: number) {
  const keys = Array.from({ length: count }, (_, index) => characterKey(index + 1));
  return {
    type: "object",
    properties: {
      characters: {
        type: "object",
        properties: Object.fromEntries(keys.map((key) => [key, checksJsonSchema])),
        required: keys,
        additionalProperties: false,
      },
      summary: { type: "string" },
    },
    required: ["characters", "summary"],
    additionalProperties: false,
  };
}

const checkSchema = z.object({ result: z.enum(CHECK_RESULTS), evidence: z.string() });
const checksSchema = z.object({
  hair: checkSchema,
  face: checkSchema,
  eyes: checkSchema,
  skin: checkSchema,
  outfit: checkSchema,
  accessories: checkSchema,
  proportions: checkSchema,
});
const judgeResponseSchema = z.object({
  checks: checksSchema,
  summary: z.string(),
});

function combinedResponseSchema(count: number) {
  const shape: Record<string, typeof checksSchema> = {};
  for (let position = 1; position <= count; position++) shape[characterKey(position)] = checksSchema;
  return z.object({ characters: z.object(shape), summary: z.string() });
}

type Checks = z.infer<typeof checksSchema>;

function toFeatureChecks(checks: Checks): FeatureCheck[] {
  return JUDGE_FEATURES.map((feature) => ({ feature, ...checks[feature] }));
}

function sumCosts(costs: (number | null)[]): number | null {
  return costs.some((cost) => cost === null) ? null : costs.reduce<number>((total, cost) => total + (cost ?? 0), 0);
}

function assertReferenceCount(references: NamedReference[], caller: string): void {
  if (references.length === 0 || references.length > MAX_SCENE_CHARACTERS) {
    throw new RangeError(`${caller} takes 1 to ${MAX_SCENE_CHARACTERS} references, got ${references.length}`);
  }
}

export interface JudgeSceneInput {
  reference: ImageInput;
  candidate: ImageInput;
  apiKey: string;
  /** See `OpenRouterRequestOptions.baseUrl`. */
  baseUrl?: string;
  /** Defaults to `JUDGE_MODEL`. */
  model?: string;
  /** For a scene with several characters: which one should match the reference. Ignored when `characterCount` is 1. */
  target?: JudgeTarget;
}

function parseJudgeContent<T extends z.ZodType>(json: Record<string, unknown>, schema: T): z.infer<T> {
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
  const result = schema.safeParse(parsed);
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
  apiKey,
  baseUrl,
  model = JUDGE_MODEL,
  target,
}: JudgeSceneInput): Promise<JudgeResult> {
  const instruction = target && target.characterCount > 1 ? targetedInstruction(target) : INSTRUCTION;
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
    { apiKey, timeoutMs: JUDGE_TIMEOUT_MS, baseUrl },
  );
  const durationMs = Date.now() - startedAt;

  const { checks, summary } = parseJudgeContent(json, judgeResponseSchema);
  return {
    checks: toFeatureChecks(checks),
    summary,
    costUsd,
    model,
    durationMs,
  };
}

export interface JudgeSceneMultiInput {
  /** 1 to `MAX_SCENE_CHARACTERS` references, in the order the scene was generated with. */
  references: NamedReference[];
  candidate: ImageInput;
  apiKey: string;
  /** See `OpenRouterRequestOptions.baseUrl`. */
  baseUrl?: string;
  /** Defaults to `JUDGE_MODEL`. */
  model?: string;
}

/** One targeted `judgeScene` call per character, all in parallel; costs are summed (`null` if any is `null`). */
export async function judgeScenePerCharacter({
  references,
  candidate,
  apiKey,
  baseUrl,
  model = JUDGE_MODEL,
}: JudgeSceneMultiInput): Promise<SceneJudgeResult> {
  assertReferenceCount(references, "judgeScenePerCharacter");
  const startedAt = Date.now();
  const judged = await Promise.all(
    references.map(async ({ name, image }) => ({
      name,
      result: await judgeScene({
        reference: image,
        candidate,
        apiKey,
        baseUrl,
        model,
        target: { name, characterCount: references.length },
      }),
    })),
  );
  const durationMs = Date.now() - startedAt;

  return {
    characters: judged.map(({ name, result }) => ({
      name,
      checks: result.checks,
      verdict: computeVerdict(result.checks),
    })),
    summary: judged.map(({ name, result }) => `${name}: ${result.summary}`).join(" "),
    costUsd: sumCosts(judged.map(({ result }) => result.costUsd)),
    model,
    design: "per_character",
    durationMs,
  };
}

/** One judge call for all characters: every reference, then the candidate last; one checklist per character. */
export async function judgeSceneCombined({
  references,
  candidate,
  apiKey,
  baseUrl,
  model = JUDGE_MODEL,
}: JudgeSceneMultiInput): Promise<SceneJudgeResult> {
  assertReferenceCount(references, "judgeSceneCombined");
  const startedAt = Date.now();
  const { json, costUsd } = await openRouterRequest(
    "/chat/completions",
    {
      model,
      messages: [
        {
          role: "user",
          // References in order (Image 1..N), the candidate last (Image N+1), then the instruction.
          content: [
            ...references.map((reference) => ({ type: "image_url", image_url: { url: toDataUrl(reference.image) } })),
            { type: "image_url", image_url: { url: toDataUrl(candidate) } },
            { type: "text", text: combinedInstruction(references) },
          ],
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "scene_appearance_checklists",
          strict: true,
          schema: combinedResponseJsonSchema(references.length),
        },
      },
      temperature: 0,
    },
    { apiKey, timeoutMs: JUDGE_TIMEOUT_MS, baseUrl },
  );
  const durationMs = Date.now() - startedAt;

  const { characters, summary } = parseJudgeContent(json, combinedResponseSchema(references.length));
  return {
    characters: references.map((reference, index): CharacterJudgement => {
      // Present for every position: the schema parse requires every `character_k`.
      const featureChecks = toFeatureChecks(characters[characterKey(index + 1)]);
      return { name: reference.name, checks: featureChecks, verdict: computeVerdict(featureChecks) };
    }),
    summary,
    costUsd,
    model,
    design: "combined",
    durationMs,
  };
}

/**
 * The server-side accept/reject rule. Rejects on any critical mismatch, on 2 or more minor mismatches,
 * or when no critical feature is visible; accepts otherwise. A feature missing from `checks` counts as not visible.
 */
export function computeVerdict(checks: FeatureCheck[]): Verdict {
  const byFeature = new Map(checks.map((check) => [check.feature, check]));
  const mismatches = checks.filter((check) => check.result === "mismatch");
  const reasons = mismatches.map((check) => `${check.feature}: ${check.evidence}`);

  const criticalMismatch = mismatches.some((check) => CRITICAL_FEATURES.includes(check.feature));
  const minorMismatches = mismatches.filter((check) => MINOR_FEATURES.includes(check.feature)).length;
  const noCriticalVisible = CRITICAL_FEATURES.every(
    (feature) => (byFeature.get(feature)?.result ?? "not_visible") === "not_visible",
  );

  if (noCriticalVisible) {
    reasons.push("none of the critical features (hair, face, outfit, accessories) is visible");
  }
  return { accepted: !criticalMismatch && minorMismatches < 2 && !noCriticalVisible, reasons };
}

/** Scene-level rule: accepted only when every character's `computeVerdict` accepts; lists the rejected names in order. */
export function computeSceneVerdict(characters: CharacterJudgement[]): SceneVerdict {
  const failedCharacters = characters
    .filter((character) => !computeVerdict(character.checks).accepted)
    .map((character) => character.name);
  return { accepted: failedCharacters.length === 0, failedCharacters };
}
