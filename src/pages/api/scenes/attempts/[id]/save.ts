// S-08 Phase 5: save one of the user's stored, rejected attempts to the gallery as a "Not verified" scene
// (JSON in, JSON out; called by the /scenes island). The scene id is the attempt id, so a second save is a 409.

import type { APIRoute } from "astro";
import { z } from "zod";

import { createClient } from "@/lib/supabase";
import { saveSceneAttempt, saveSceneAttemptSchema, type SaveSceneAttemptErrorKind } from "@/lib/services/scenes";

export const prerender = false;

const ATTEMPT_NOT_FOUND_MESSAGE = "This attempt can't be found.";

/** An attempt id in a URL; anything else is "not found" before it reaches the database. */
const attemptIdSchema = z.uuid();

const SAVE_ERRORS: Record<SaveSceneAttemptErrorKind, { status: number; kind: string; message: string }> = {
  attempt_not_found: { status: 404, kind: "attempt_not_found", message: ATTEMPT_NOT_FOUND_MESSAGE },
  already_saved: { status: 409, kind: "already_saved", message: "This attempt is already in your gallery." },
  attempt_expired: {
    status: 410,
    kind: "attempt_expired",
    message: "This attempt's image is no longer available. Generate the scene again.",
  },
  invalid_request: { status: 400, kind: "invalid_request", message: "The characters don't match this attempt." },
  upload_failed: { status: 500, kind: "save_failed", message: "Could not save the attempt. Please try again." },
  db_failed: { status: 500, kind: "save_failed", message: "Could not save the attempt. Please try again." },
};

function errorResponse(status: number, kind: string, message: string, extra?: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ error: { kind, message, ...extra } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const POST: APIRoute = async (context) => {
  const user = context.locals.user;
  if (!user) {
    return errorResponse(401, "unauthorized", "Sign in to save scenes.");
  }

  const idParsed = attemptIdSchema.safeParse(context.params.id);
  if (!idParsed.success) {
    return errorResponse(404, "attempt_not_found", ATTEMPT_NOT_FOUND_MESSAGE);
  }
  const attemptId = idParsed.data;

  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return errorResponse(400, "invalid_request", "Expected a JSON body.");
  }
  const parsed = saveSceneAttemptSchema.safeParse(body);
  if (!parsed.success) {
    return errorResponse(400, "invalid_request", parsed.error.issues[0]?.message ?? "Invalid save request.", {
      fields: z.flattenError(parsed.error).fieldErrors,
    });
  }

  const supabase = createClient(context.request.headers, context.cookies);
  if (!supabase) {
    return errorResponse(503, "not_configured", "Saving scenes is not available right now.");
  }

  let result: Awaited<ReturnType<typeof saveSceneAttempt>>;
  try {
    result = await saveSceneAttempt(supabase, user.id, attemptId, parsed.data);
  } catch (error) {
    result = { ok: false, kind: "db_failed", message: error instanceof Error ? error.message : String(error) };
  }
  if (!result.ok) {
    const mapped = SAVE_ERRORS[result.kind];
    if (mapped.status >= 500) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[api/scenes/attempts/save] Failed to save attempt", {
        userId: user.id,
        attemptId,
        kind: result.kind,
        message: result.message,
      });
    }
    return errorResponse(mapped.status, mapped.kind, mapped.message);
  }

  return new Response(JSON.stringify({ scene: result.scene }), {
    status: 201,
    headers: { "Content-Type": "application/json" },
  });
};
