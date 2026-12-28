// S-02, S-06: generate a scene with 1-5 of the user's characters (JSON in, JSON out; called by the /scenes island).
// S-08: when the attempt limit runs out, the last rejected image comes back as an unverified scene (201, `notice`).

import type { APIRoute } from "astro";
import { OPENROUTER_API_KEY, OPENROUTER_BASE_URL } from "astro:env/server";
import { z } from "zod";

import { createClient } from "@/lib/supabase";
import { AiProviderError, type AiErrorKind } from "@/lib/services/ai/openrouter";
import {
  generateSceneForCharacter,
  generateSceneSchema,
  noMatchingResultMessage,
  type GenerateSceneErrorKind,
} from "@/lib/services/scenes";
import type { GeneratedSceneResult } from "@/types";

export const prerender = false;

const GENERATION_FAILED_MESSAGE = "Could not generate the scene. Please try again.";
const SAVE_FAILED_MESSAGE = "Could not save the scene. Please try again.";

const PROVIDER_ERRORS: Record<AiErrorKind, { status: number; kind: string; message: string }> = {
  content_filtered: {
    status: 422,
    kind: "content_filtered",
    message: "The scene description was rejected by the content filter. Try describing it differently.",
  },
  rate_limit: {
    status: 429,
    kind: "rate_limit",
    message: "Too many requests to the image service. Please wait a moment and try again.",
  },
  timeout: { status: 504, kind: "timeout", message: "Generating the scene took too long. Please try again." },
  auth: { status: 502, kind: "generation_failed", message: GENERATION_FAILED_MESSAGE },
  upstream: { status: 502, kind: "generation_failed", message: GENERATION_FAILED_MESSAGE },
  bad_response: { status: 502, kind: "generation_failed", message: GENERATION_FAILED_MESSAGE },
  // Reachable only if a reference count slips past `generateSceneSchema` (1-MAX_SCENE_CHARACTERS ids, all resolved);
  // a programming error, so a generic failure.
  invalid_request: { status: 502, kind: "generation_failed", message: GENERATION_FAILED_MESSAGE },
  // The client closed the connection (`request.signal`); nobody reads this response, 499 only labels the log.
  aborted: { status: 499, kind: "aborted", message: "The scene request was cancelled." },
};

const SERVICE_ERRORS: Record<GenerateSceneErrorKind, { status: number; kind: string; message: string }> = {
  character_not_found: {
    status: 404,
    kind: "character_not_found",
    message: "You don't have one of the selected characters.",
  },
  unsupported_image: { status: 502, kind: "generation_failed", message: GENERATION_FAILED_MESSAGE },
  reference_missing: { status: 500, kind: "save_failed", message: SAVE_FAILED_MESSAGE },
  upload_failed: { status: 500, kind: "save_failed", message: SAVE_FAILED_MESSAGE },
  db_failed: { status: 500, kind: "save_failed", message: SAVE_FAILED_MESSAGE },
  no_matching_result: {
    status: 422,
    kind: "no_matching_result",
    // The one-character text; the route picks the wording by character count.
    message: noMatchingResultMessage(1),
  },
  daily_limit: {
    status: 429,
    kind: "daily_limit",
    message: "You've reached today's limit of scene attempts. Try again later.",
  },
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function errorResponse(status: number, kind: string, message: string, extra?: Record<string, unknown>): Response {
  return json({ error: { kind, message, ...extra } }, status);
}

export const POST: APIRoute = async (context) => {
  const startedAt = Date.now();
  const user = context.locals.user;
  if (!user) {
    return errorResponse(401, "unauthorized", "Sign in to generate scenes.");
  }

  const logError = (details: {
    kind: string;
    status?: number;
    message: string;
    attempts?: number;
    totalCostUsd?: number | null;
    failedCharacters?: string[];
  }) => {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[api/scenes] Scene generation failed", {
      userId: user.id,
      ...details,
      elapsedMs: Date.now() - startedAt,
    });
  };

  const supabase = createClient(context.request.headers, context.cookies);
  if (!supabase || !OPENROUTER_API_KEY) {
    const message = supabase ? "OPENROUTER_API_KEY is not configured" : "Supabase is not configured";
    logError({ kind: "not_configured", message });
    return errorResponse(503, "not_configured", "Scene generation is not available right now.");
  }

  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return errorResponse(400, "invalid_request", "Expected a JSON body.");
  }

  const parsed = generateSceneSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(400, "invalid_request", parsed.error.issues[0]?.message ?? "Invalid scene request.", {
      fields: z.flattenError(parsed.error).fieldErrors,
    });
  }

  try {
    const result = await generateSceneForCharacter(
      supabase,
      user.id,
      parsed.data,
      OPENROUTER_API_KEY,
      OPENROUTER_BASE_URL,
      context.request.signal,
    );
    if (!result.ok) {
      const mapped = SERVICE_ERRORS[result.kind];
      logError({
        kind: result.kind,
        message: result.message,
        attempts: result.attempts,
        totalCostUsd: result.totalCostUsd,
        failedCharacters: result.failedCharacters,
      });
      const message =
        result.kind === "no_matching_result"
          ? noMatchingResultMessage(parsed.data.characterIds.length)
          : mapped.message;
      return errorResponse(mapped.status, mapped.kind, message);
    }
    const scene: GeneratedSceneResult = result.scene;
    if (!scene.verified) {
      // The attempt limit ran out; the last rejected image was saved as an unverified scene.
      // Attempts and cost stay queryable in `scene_attempts` (request_id = scene id).
      // eslint-disable-next-line no-console -- same Workers observability channel as logError
      console.warn("[api/scenes] Saved unverified scene", {
        sceneId: scene.id,
        failedCharacters: scene.failedCharacters,
      });
      return json({ scene, notice: result.notice ?? noMatchingResultMessage(scene.characterNames.length) }, 201);
    }
    return json({ scene }, 200);
  } catch (error) {
    if (error instanceof AiProviderError) {
      const mapped = PROVIDER_ERRORS[error.kind];
      logError({
        kind: error.kind,
        status: error.status,
        message: error.message,
        attempts: error.attempts,
        totalCostUsd: error.totalCostUsd,
      });
      return errorResponse(mapped.status, mapped.kind, mapped.message);
    }
    logError({ kind: "internal", message: error instanceof Error ? error.message : String(error) });
    return errorResponse(500, "internal", "Something went wrong. Please try again.");
  }
};
