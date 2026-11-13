// Scene generator: 1-5 reference images + one scene description -> one image of the same character(s).

import type { GeneratedImage, NamedReference } from "../../../types";
import { AiProviderError, fromBase64, isRecord, openRouterRequest, toDataUrl } from "./openrouter";

export const GENERATOR_MODELS = ["google/gemini-3.1-flash-image", "openai/gpt-image-2.5-flare"] as const;
export type GeneratorModel = (typeof GENERATOR_MODELS)[number];
// Spike decision (F-02): gpt-image is about 3x cheaper than Gemini with the same consistency.
export const DEFAULT_GENERATOR_MODEL: GeneratorModel = "openai/gpt-image-2.5-flare";

/** Most references (characters) one scene may carry. */
export const MAX_SCENE_CHARACTERS = 5;

const GENERATE_TIMEOUT_MS = 120_000;

// PRD: one default style for the MVP — black-and-white diary-comic line art.
const STYLE =
  "Use a simple hand-drawn diary-comic doodle style: black ink lines on white paper, no colour fills and no shading. ";

// Single-reference prompt; must stay byte-identical (the E2E mock and the live judge behaviour depend on it).
const PROMPT_PREFIX =
  "Draw the exact character shown in the reference image in the scene described below. " +
  "Keep the character's appearance identical to the reference: same hair, face, eyes, skin, outfit, " +
  "accessories and body proportions. " +
  STYLE +
  "Scene: ";

/** Prompt for 2+ references: names every image by its position in `input_references`. */
function multiCharacterPrompt(references: NamedReference[], scenePrompt: string): string {
  const images = references.map((reference, index) => `Image ${index + 1} is ${reference.name}`).join(", ");
  return (
    `Draw all ${references.length} characters shown in the reference images together in the scene described below. ` +
    `${images}. ` +
    "Every character must appear exactly once. Keep each character's appearance identical to their own reference " +
    "image: same hair, face, eyes, skin, outfit, accessories and body proportions; do not mix features between " +
    "characters. " +
    STYLE +
    "Scene: " +
    scenePrompt
  );
}

export interface GenerateSceneInput {
  /** 1 to `MAX_SCENE_CHARACTERS` references, in the order the prompt numbers them. */
  references: NamedReference[];
  scenePrompt: string;
  model?: GeneratorModel;
  apiKey: string;
  /** See `OpenRouterRequestOptions.baseUrl`. */
  baseUrl?: string;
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
}: GenerateSceneInput): Promise<GeneratedImage> {
  if (references.length === 0 || references.length > MAX_SCENE_CHARACTERS) {
    // A caller bug, not a provider error.
    throw new RangeError(`generateScene takes 1 to ${MAX_SCENE_CHARACTERS} references, got ${references.length}`);
  }
  const prompt = references.length === 1 ? PROMPT_PREFIX + scenePrompt : multiCharacterPrompt(references, scenePrompt);

  const startedAt = Date.now();
  const { json, costUsd } = await openRouterRequest(
    "/images",
    {
      model,
      prompt,
      input_references: references.map((reference) => ({
        type: "image_url",
        image_url: { url: toDataUrl(reference.image) },
      })),
      aspect_ratio: "1:1",
      ...modelOptions(model),
    },
    { apiKey, timeoutMs: GENERATE_TIMEOUT_MS, baseUrl },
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
