// S-05: delete a scene from the confirm step on /gallery?delete=<id>.

import type { APIContext, APIRoute } from "astro";
import { z } from "zod";

import { createClient } from "@/lib/supabase";
import { deleteScene } from "@/lib/services/scenes";

export const prerender = false;

/** A scene id in a URL; anything else is treated as "not found" before it reaches the database. */
const sceneIdSchema = z.uuid();

const SCENE_NOT_FOUND_MESSAGE = "Scene not found";
const DELETE_FAILED_MESSAGE = "Could not delete the scene. Please try again.";

/** 303 back to the gallery with an error. */
function toGalleryWithError(context: APIContext, message: string): Response {
  return context.redirect(`/gallery?error=${encodeURIComponent(message)}`, 303);
}

export const POST: APIRoute = async (context) => {
  const user = context.locals.user;
  if (!user) {
    return context.redirect("/auth/signin", 303);
  }

  const idParsed = sceneIdSchema.safeParse(context.params.id);
  if (!idParsed.success) {
    return toGalleryWithError(context, SCENE_NOT_FOUND_MESSAGE);
  }
  const id = idParsed.data;

  const supabase = createClient(context.request.headers, context.cookies);
  if (!supabase) {
    return toGalleryWithError(context, "Supabase is not configured");
  }

  const result = await deleteScene(supabase, id);
  if (!result.ok) {
    if (result.kind === "not_found") {
      return toGalleryWithError(context, SCENE_NOT_FOUND_MESSAGE);
    }
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[api/scenes/delete] Failed to delete scene", {
      userId: user.id,
      sceneId: id,
      kind: result.kind,
      message: result.message,
    });
    return toGalleryWithError(context, DELETE_FAILED_MESSAGE);
  }

  return context.redirect("/gallery", 303);
};
