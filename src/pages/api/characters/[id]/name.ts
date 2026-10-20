// S-05: rename a character from the form on /characters/<id>.

import type { APIRoute } from "astro";

import {
  CHARACTER_NOT_FOUND_MESSAGE,
  characterIdSchema,
  failureRedirect,
  field,
  toCharacterWithError,
  toListWithError,
} from "@/lib/character-routes";
import { createClient } from "@/lib/supabase";
import { renameCharacter, renameCharacterSchema } from "@/lib/services/characters";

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

  let form: FormData;
  try {
    form = await context.request.formData();
  } catch {
    return toCharacterWithError(context, id, "Expected a form body");
  }

  const parsed = renameCharacterSchema.safeParse({ name: field(form, "name") });
  if (!parsed.success) {
    return toCharacterWithError(context, id, parsed.error.issues[0]?.message ?? "Invalid name");
  }

  const result = await renameCharacter(supabase, id, parsed.data.name);
  if (!result.ok) {
    return failureRedirect(context, "name", id, result);
  }

  return context.redirect(`/characters/${id}`, 303);
};
