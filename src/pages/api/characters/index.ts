// S-01: create a character from the multipart form on /characters (form POST + redirect, not JSON).

import type { APIRoute } from "astro";

import { createClient } from "@/lib/supabase";
import { createCharacter, createCharacterSchema } from "@/lib/services/characters";

export const prerender = false;

const RETRY_MESSAGE = "Could not save the character. Please try again.";

/** Missing form fields come back as `null`; zod expects `undefined` for absent values. */
function field(form: FormData, name: string): FormDataEntryValue | undefined {
  return form.get(name) ?? undefined;
}

export const POST: APIRoute = async (context) => {
  const backWithError = (message: string) => context.redirect(`/characters?error=${encodeURIComponent(message)}`, 303);

  const user = context.locals.user;
  if (!user) {
    return context.redirect("/auth/signin", 303);
  }

  const supabase = createClient(context.request.headers, context.cookies);
  if (!supabase) {
    return backWithError("Supabase is not configured");
  }

  let form: FormData;
  try {
    form = await context.request.formData();
  } catch {
    return backWithError("Expected a multipart/form-data body");
  }

  const parsed = createCharacterSchema.safeParse({
    name: field(form, "name"),
    reference: field(form, "reference"),
  });
  if (!parsed.success) {
    return backWithError(parsed.error.issues[0]?.message ?? "Invalid character data");
  }

  const result = await createCharacter(supabase, user.id, parsed.data);
  if (!result.ok) {
    if (result.kind === "duplicate_name") {
      return backWithError("You already have a character with this name");
    }
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[api/characters] Failed to create character", {
      userId: user.id,
      kind: result.kind,
      message: result.message,
    });
    return backWithError(RETRY_MESSAGE);
  }

  return context.redirect("/characters", 303);
};
