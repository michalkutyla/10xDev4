// Scene generator: one reference image + one scene description -> one image of the same character.

import type { GeneratedImage } from "../../../types";
import { AiProviderError, fromBase64, isRecord, openRouterRequest, toDataUrl, type ImageInput } from "./openrouter";

export const GENERATOR_MODELS = ["google/gemini-3.1-flash-image", "openai/gpt-image-2.5-flare"] as const;
export type GeneratorModel = (typeof GENERATOR_MODELS)[number];
// Spike decision (F-02): gpt-image is about 3x cheaper than Gemini with the same consistency.
export const DEFAULT_GENERATOR_MODEL: GeneratorModel = "openai/gpt-image-2.5-flare";

const GENERATE_TIMEOUT_MS = 120_000;

// PRD: one default style for the MVP — black-and-white diary-comic line art.
const PROMPT_PREFIX =
  "Draw the exact character shown in the reference image in the scene described below. " +
  "Keep the character's appearance identical to the reference: same hair, face, eyes, skin, outfit, " +
  "accessories and body proportions. Use a simple hand-drawn diary-comic doodle style: black ink lines on " +
  "white paper, no colour fills and no shading. " +
  "Scene: ";

export interface GenerateSceneInput {
  reference: ImageInput;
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
  reference,
  scenePrompt,
  model = DEFAULT_GENERATOR_MODEL,
  apiKey,
  baseUrl,
}: GenerateSceneInput): Promise<GeneratedImage> {
  const startedAt = Date.now();
  const { json, costUsd } = await openRouterRequest(
    "/images",
    {
      model,
      prompt: PROMPT_PREFIX + scenePrompt,
      input_references: [{ type: "image_url", image_url: { url: toDataUrl(reference) } }],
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
