// S-05: replace a character's reference image from the multipart form on /characters/<id>.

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
import { replaceCharacterReference, replaceReferenceSchema } from "@/lib/services/characters";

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
    return toCharacterWithError(context, id, "Expected a multipart/form-data body");
  }

  const parsed = replaceReferenceSchema.safeParse({ reference: field(form, "reference") });
  if (!parsed.success) {
    return toCharacterWithError(context, id, parsed.error.issues[0]?.message ?? "Invalid reference image");
  }

  const result = await replaceCharacterReference(supabase, user.id, id, parsed.data.reference);
  if (!result.ok) {
    return failureRedirect(context, "reference", id, result);
  }

  return context.redirect(`/characters/${id}`, 303);
};
