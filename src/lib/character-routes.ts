// S-05: helpers shared by the single-character form routes (`/api/characters/[id]/…`) and the character page.

import type { APIContext } from "astro";
import { z } from "zod";

import type { UpdateCharacterErrorKind } from "@/lib/services/characters";

/** A character id in a URL; anything else is treated as "not found" before it reaches the database. */
export const characterIdSchema = z.uuid();

export const CHARACTER_NOT_FOUND_MESSAGE = "Character not found";

/** User-facing message for each service failure kind (`not_found` redirects to the list instead). */
const FAILURE_MESSAGES: Record<Exclude<UpdateCharacterErrorKind, "not_found">, string> = {
  duplicate_name: "You already have a character with this name",
  has_scenes: "Delete this character's scenes in the gallery first",
  upload_failed: "Could not save the change. Please try again.",
  db_failed: "Could not save the change. Please try again.",
};

/** Missing form fields come back as `null`; zod expects `undefined` for absent values. */
export function field(form: FormData, name: string): FormDataEntryValue | undefined {
  return form.get(name) ?? undefined;
}

/** 303 back to the character list with an error. */
export function toListWithError(context: APIContext, message: string): Response {
  return context.redirect(`/characters?error=${encodeURIComponent(message)}`, 303);
}

/** 303 back to the character page with an error. */
export function toCharacterWithError(context: APIContext, id: string, message: string): Response {
  return context.redirect(`/characters/${id}?error=${encodeURIComponent(message)}`, 303);
}

/**
 * Maps a failed service result to its redirect. Unexpected kinds (`upload_failed`, `db_failed`) are logged with
 * the route's tag.
 */
export function failureRedirect(
  context: APIContext,
  route: string,
  id: string,
  failure: { kind: UpdateCharacterErrorKind; message: string },
): Response {
  if (failure.kind === "not_found") {
    return toListWithError(context, CHARACTER_NOT_FOUND_MESSAGE);
  }
  if (failure.kind === "upload_failed" || failure.kind === "db_failed") {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error(`[api/characters/${route}] Failed to update character`, {
      userId: context.locals.user?.id,
      characterId: id,
      kind: failure.kind,
      message: failure.message,
    });
  }
  return toCharacterWithError(context, id, FAILURE_MESSAGES[failure.kind]);
}
