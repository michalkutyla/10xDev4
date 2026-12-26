// Scene generator: 1-5 named reference images + one scene description -> one image of the same character(s).

import { MAX_SCENE_CHARACTERS } from "../../scenes-constants";
import type { GeneratedImage } from "../../../types";
import { AiProviderError, fromBase64, isRecord, openRouterRequest, toDataUrl, type ImageInput } from "./openrouter";

export const GENERATOR_MODELS = ["google/gemini-3.1-flash-image", "openai/gpt-image-2.5-flare"] as const;
export type GeneratorModel = (typeof GENERATOR_MODELS)[number];
// Spike decision (F-02): gpt-image is about 3x cheaper than Gemini with the same consistency.
export const DEFAULT_GENERATOR_MODEL: GeneratorModel = "openai/gpt-image-2.5-flare";

const GENERATE_TIMEOUT_MS = 120_000;

// Upper bound on references per scene; lives in the client-safe constants module so the picker can use it.
export { MAX_SCENE_CHARACTERS };

// PRD: one default style for the MVP — black-and-white diary-comic line art.
// Single-character prompt: must stay byte-identical (pinned by the production loop and its tests).
const PROMPT_PREFIX =
  "Draw the exact character shown in the reference image in the scene described below. " +
  "Keep the character's appearance identical to the reference: same hair, face, eyes, skin, outfit, " +
  "accessories and body proportions. Use a simple hand-drawn diary-comic doodle style: black ink lines on " +
  "white paper, no colour fills and no shading. " +
  "Scene: ";

/** Multi-character prompt prefix: names each reference in `input_references` order, then the scene. */
function multiCharacterPromptPrefix(names: readonly string[]): string {
  const imageNames = names.map((name, index) => `Image ${index + 1} is ${name}`).join(", ");
  return (
    `Draw the exact ${names.length} characters shown in the ${names.length} reference images together in the scene described below. ` +
    `The reference images are in this order: ${imageNames}. ` +
    "Keep every character's appearance identical to their own reference: same hair, face, eyes, skin, outfit, " +
    "accessories and body proportions; do not mix features between characters. " +
    "Each character keeps the apparent age, size and footwear of their own reference relative to the others: " +
    "a child stays child-sized next to adults, an adult stays adult-sized. Use a simple hand-drawn " +
    "diary-comic doodle style for every character: black ink lines on white paper, no colour fills and no shading. " +
    "Scene: "
  );
}

/** One character in a scene: its name (used in the multi-character prompt) and its reference image. */
export interface CharacterReference {
  name: string;
  image: ImageInput;
}

export interface GenerateSceneInput {
  /** 1 to `MAX_SCENE_CHARACTERS` references; `input_references` follows this order. */
  references: CharacterReference[];
  scenePrompt: string;
  model?: GeneratorModel;
  apiKey: string;
  /** See `OpenRouterRequestOptions.baseUrl`. */
  baseUrl?: string;
  /** See `OpenRouterRequestOptions.signal`; never part of the request body. */
  signal?: AbortSignal;
}

/** Model-specific options for OpenRouter's `POST /images`. */
function modelOptions(model: GeneratorModel): Record<string, string> {
  return model.startsWith("google/") ? { resolution: "1K" } : { quality: "medium" };
}

export async function generateScene({
  references,
  scenePrompt,
  model = DEFAULT_GENERATOR_MODEL,
  apiKey,
  baseUrl,
  signal,
}: GenerateSceneInput): Promise<GeneratedImage> {
  if (references.length < 1 || references.length > MAX_SCENE_CHARACTERS) {
    throw new AiProviderError(
      "invalid_request",
      `generateScene takes 1 to ${MAX_SCENE_CHARACTERS} references, got ${references.length}`,
    );
  }
  const prefix =
    references.length === 1 ? PROMPT_PREFIX : multiCharacterPromptPrefix(references.map((ref) => ref.name));
  const startedAt = Date.now();
  const { json, costUsd } = await openRouterRequest(
    "/images",
    {
      model,
      prompt: prefix + scenePrompt,
      input_references: references.map((ref) => ({ type: "image_url", image_url: { url: toDataUrl(ref.image) } })),
      aspect_ratio: "1:1",
      ...modelOptions(model),
    },
    { apiKey, timeoutMs: GENERATE_TIMEOUT_MS, baseUrl, signal },
  );
  const durationMs = Date.now() - startedAt;

  const first: unknown = Array.isArray(json.data) ? json.data[0] : undefined;
  if (!isRecord(first) || typeof first.b64_json !== "string" || first.b64_json.length === 0) {
    throw new AiProviderError("bad_response", "Image response has no data[0].b64_json");
  }
  const mediaType = typeof first.media_type === "string" ? first.media_type : "image/png";

  return {
    mediaType,
    base64: first.b64_json,
    bytes: fromBase64(first.b64_json),
    costUsd,
    model,
    durationMs,
  };
}
