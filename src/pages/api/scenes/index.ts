// S-02, S-06: generate a scene with 1-5 of the user's characters (JSON in; called by the /scenes island).
// S-08: refusals found before any paid call (validation, auth, configuration, characters, references, daily budget)
// stay plain JSON with their status. After them the answer is a 200 NDJSON stream (`SceneStreamEvent` lines):
// `round_started` / `round_result` per round, then exactly one `done` with the scene (verified or not) or the error.
// When the attempt limit runs out, the last rejected image comes back as an unverified scene with a `notice`.

import type { APIRoute } from "astro";
import { OPENROUTER_API_KEY, OPENROUTER_BASE_URL } from "astro:env/server";
import { z } from "zod";

import { createClient } from "@/lib/supabase";
import { AiProviderError, type AiErrorKind } from "@/lib/services/ai/openrouter";
import { MAX_ATTEMPTS_PER_SCENE } from "@/lib/scenes-constants";
import type { RoundEvent } from "@/lib/services/sceneAttempts";
import {
  generateSceneSchema,
  noMatchingResultMessage,
  prepareSceneGeneration,
  runSceneGeneration,
  type GenerateSceneErrorKind,
  type PreparedScene,
} from "@/lib/services/scenes";
import type { GeneratedSceneResult, SceneStreamEvent } from "@/types";

export const prerender = false;

const GENERATION_FAILED_MESSAGE = "Could not generate the scene. Please try again.";
const SAVE_FAILED_MESSAGE = "Could not save the scene. Please try again.";
const INTERNAL_MESSAGE = "Something went wrong. Please try again.";

// Provider errors only surface after the stream opened, inside `done`, so they carry no HTTP status.
const PROVIDER_ERRORS: Record<AiErrorKind, { kind: string; message: string }> = {
  content_filtered: {
    kind: "content_filtered",
    message: "The scene description was rejected by the content filter. Try describing it differently.",
  },
  rate_limit: {
    kind: "rate_limit",
    message: "Too many requests to the image service. Please wait a moment and try again.",
  },
  timeout: { kind: "timeout", message: "Generating the scene took too long. Please try again." },
  auth: { kind: "generation_failed", message: GENERATION_FAILED_MESSAGE },
  upstream: { kind: "generation_failed", message: GENERATION_FAILED_MESSAGE },
  bad_response: { kind: "generation_failed", message: GENERATION_FAILED_MESSAGE },
  // Reachable only if a reference count slips past `generateSceneSchema` (1-MAX_SCENE_CHARACTERS ids, all resolved);
  // a programming error, so a generic failure.
  invalid_request: { kind: "generation_failed", message: GENERATION_FAILED_MESSAGE },
  // The client closed the connection (`request.signal` or the stream's cancel); nobody reads the `done` line.
  aborted: { kind: "aborted", message: "The scene request was cancelled." },
};

// `status` applies to the pre-stream refusals; after the stream opened only `kind` and `message` reach `done`.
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

/** The loop's round report as a stream line; `maxAttempts` lets the client show "round n of N". */
function toStreamEvent(event: RoundEvent): SceneStreamEvent {
  if (event.type === "round_started") {
    return { type: "round_started", attempt: event.attempt, maxAttempts: MAX_ATTEMPTS_PER_SCENE };
  }
  return {
    type: "round_result",
    attempt: event.attempt,
    status: event.status,
    characters: event.characters.map(({ name, accepted, reasons }) => ({ name, accepted, reasons })),
    ...(event.errorKind ? { errorKind: event.errorKind } : {}),
  };
}

function doneError(kind: string, message: string): SceneStreamEvent {
  return { type: "done", ok: false, error: { kind, message } };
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

  // Pre-stream checks (lookups, references, daily budget): their refusals keep their JSON status (S-08).
  let prepared: PreparedScene;
  try {
    const preparation = await prepareSceneGeneration(supabase, parsed.data);
    if (!preparation.ok) {
      const mapped = SERVICE_ERRORS[preparation.kind];
      logError({ kind: preparation.kind, message: preparation.message });
      return errorResponse(mapped.status, mapped.kind, mapped.message);
    }
    prepared = preparation.prepared;
  } catch (error) {
    logError({ kind: "internal", message: error instanceof Error ? error.message : String(error) });
    return errorResponse(500, "internal", INTERNAL_MESSAGE);
  }

  // From here on the answer is a 200 NDJSON stream; every outcome travels in its single, last `done` line.
  // A cancelled stream (the client went away) aborts the loop through the same signal as a closed request.
  const cancelled = new AbortController();
  const signal = AbortSignal.any([context.request.signal, cancelled.signal]);
  const encoder = new TextEncoder();
  let open = true;
  const characterCount = prepared.characters.length;
  const apiKey = OPENROUTER_API_KEY;

  const run = async (write: (event: SceneStreamEvent) => void): Promise<void> => {
    try {
      const result = await runSceneGeneration(
        supabase,
        user.id,
        prepared,
        apiKey,
        OPENROUTER_BASE_URL,
        signal,
        (event) => {
          write(toStreamEvent(event));
        },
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
        const message = result.kind === "no_matching_result" ? noMatchingResultMessage(characterCount) : mapped.message;
        write(doneError(mapped.kind, message));
        return;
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
        write({
          type: "done",
          ok: true,
          scene,
          notice: result.notice ?? noMatchingResultMessage(scene.characterNames.length),
        });
        return;
      }
      write({ type: "done", ok: true, scene });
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
        write(doneError(mapped.kind, mapped.message));
        return;
      }
      logError({ kind: "internal", message: error instanceof Error ? error.message : String(error) });
      write(doneError("internal", INTERNAL_MESSAGE));
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Writes after the client went away are dropped, never thrown into the loop.
      const write = (event: SceneStreamEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          open = false;
        }
      };
      // Not awaited: the response is returned at once and the loop writes into it as rounds finish.
      void run(write).finally(() => {
        if (!open) return;
        open = false;
        try {
          controller.close();
        } catch {
          // Already closed or cancelled.
        }
      });
    },
    cancel() {
      open = false;
      cancelled.abort();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
  });
};
