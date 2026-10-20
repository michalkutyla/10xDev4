// S-05: delete a character from the confirm step on /characters/<id>?confirm=delete.

import type { APIRoute } from "astro";

import {
  CHARACTER_NOT_FOUND_MESSAGE,
  characterIdSchema,
  failureRedirect,
  toCharacterWithError,
  toListWithError,
} from "@/lib/character-routes";
import { createClient } from "@/lib/supabase";
import { deleteCharacter } from "@/lib/services/characters";

export const prerender = false;

export const POST: APIRoute = async (context) => {
  const user = context.locals.user;
  if (!user) {
    return context.redirect("/auth/signin", 303);
  }

  const idParsed = characterIdSchema.safeParse(context.params.id);
  if (!idParsed.success) {
    return toListWithError(context, CHARACTER_NOT_FOUND_MESSAGE);
  }
  const id = idParsed.data;

  const supabase = createClient(context.request.headers, context.cookies);
  if (!supabase) {
    return toCharacterWithError(context, id, "Supabase is not configured");
  }

  const result = await deleteCharacter(supabase, id);
  if (!result.ok) {
    return failureRedirect(context, "delete", id, result);
  }

  return context.redirect("/characters", 303);
};
