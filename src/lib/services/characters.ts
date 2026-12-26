// Characters (S-01, S-05): validation, create (row + reference upload, with compensation), list with signed URLs,
// and read / replace reference / rename / delete of a single character.
// Always called with the request's Supabase client so RLS applies; never sets `owner_id`, never uses a service-role key.

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  MAX_NAME_LENGTH,
  MAX_REFERENCE_BYTES,
  REFERENCE_MEDIA_TYPES,
  type ReferenceMediaType,
} from "@/lib/characters-constants";
import type { Character, CharacterDetail, CharacterListItem, CharacterOption } from "@/types";

export { MAX_NAME_LENGTH, MAX_REFERENCE_BYTES, REFERENCE_MEDIA_TYPES };

const IMAGES_BUCKET = "images";
const SIGNED_URL_TTL_SECONDS = 3600;
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const NO_ROWS = "PGRST116";

const EXTENSION_BY_MEDIA_TYPE: Record<ReferenceMediaType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** Character name rule, shared by create and rename (matches the `characters_name_check` constraint). */
export const characterNameSchema = z
  .string({ message: "Name is required" })
  .trim()
  .min(1, { message: "Name is required" })
  .max(MAX_NAME_LENGTH, { message: `Name must be at most ${MAX_NAME_LENGTH} characters` });

/** Reference image rule, shared by create and replace (matches the `images` bucket MIME types and size limit). */
export const referenceImageSchema = z
  .instanceof(File, { message: "Reference image is required" })
  .refine((file) => (REFERENCE_MEDIA_TYPES as readonly string[]).includes(file.type), {
    message: "Reference image must be a PNG, JPEG or WebP file",
  })
  .refine((file) => file.size > 0, { message: "Reference image is empty" })
  .refine((file) => file.size <= MAX_REFERENCE_BYTES, { message: "Reference image must be at most 4 MB" });

export const createCharacterSchema = z.object({ name: characterNameSchema, reference: referenceImageSchema });

export const renameCharacterSchema = z.object({ name: characterNameSchema });

export const replaceReferenceSchema = z.object({ reference: referenceImageSchema });

export type CreateCharacterInput = z.infer<typeof createCharacterSchema>;

export type CreateCharacterErrorKind = "duplicate_name" | "upload_failed" | "db_failed";

export type CreateCharacterResult =
  { ok: true; character: Character } | { ok: false; kind: CreateCharacterErrorKind; message: string };

interface CharacterRow {
  id: string;
  name: string;
  image_path: string;
  created_at: string;
}

const CHARACTER_COLUMNS = "id, name, image_path, created_at";

/**
 * Inserts the character row, then uploads the reference image to `<userId>/references/<id>.<ext>`.
 * If the upload fails the row is deleted again so no character points at a missing file.
 */
export async function createCharacter(
  supabase: SupabaseClient,
  userId: string,
  input: CreateCharacterInput,
): Promise<CreateCharacterResult> {
  const id = crypto.randomUUID();
  const extension = EXTENSION_BY_MEDIA_TYPE[input.reference.type as ReferenceMediaType];
  const imagePath = `${userId}/references/${id}.${extension}`;

  const { data: row, error: insertError } = await supabase
    .from("characters")
    .insert({ id, name: input.name, image_path: imagePath })
    .select(CHARACTER_COLUMNS)
    .single<CharacterRow>();
  if (insertError) {
    if (insertError.code === UNIQUE_VIOLATION) {
      return { ok: false, kind: "duplicate_name", message: insertError.message };
    }
    return { ok: false, kind: "db_failed", message: insertError.message };
  }

  const { error: uploadError } = await supabase.storage
    .from(IMAGES_BUCKET)
    .upload(imagePath, input.reference, { contentType: input.reference.type });
  if (uploadError) {
    const { error: deleteError } = await supabase.from("characters").delete().eq("id", id);
    if (deleteError) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[characters] Failed to delete character row after upload error", {
        characterId: id,
        imagePath,
        uploadError: uploadError.message,
        message: deleteError.message,
      });
    }
    return { ok: false, kind: "upload_failed", message: uploadError.message };
  }

  return {
    ok: true,
    character: { id: row.id, name: row.name, imagePath: row.image_path, createdAt: row.created_at },
  };
}

/** Lists the current user's characters, newest first, with signed reference image URLs (one batched call). */
export async function listCharacters(supabase: SupabaseClient): Promise<CharacterListItem[]> {
  const { data: rows, error } = await supabase
    .from("characters")
    .select(CHARACTER_COLUMNS)
    .order("created_at", { ascending: false })
    .overrideTypes<CharacterRow[], { merge: false }>();
  if (error) {
    throw new Error(`Failed to list characters: ${error.message}`);
  }
  if (rows.length === 0) {
    return [];
  }

  const signedUrls = new Map<string, string>();
  const { data: signed, error: signError } = await supabase.storage.from(IMAGES_BUCKET).createSignedUrls(
    rows.map((row) => row.image_path),
    SIGNED_URL_TTL_SECONDS,
  );
  if (signError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[characters] Failed to sign reference image URLs", { message: signError.message });
  } else {
    for (const entry of signed) {
      if (!entry.error && entry.path && entry.signedUrl) {
        signedUrls.set(entry.path, entry.signedUrl);
      }
    }
  }

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    imageUrl: signedUrls.get(row.image_path) ?? null,
  }));
}

/**
 * Lists the current user's characters as `{ id, name }` options for the scene generator, sorted alphabetically by
 * name (case-insensitive; the same order a scene's characters get). No URL signing.
 */
export async function listCharacterOptions(supabase: SupabaseClient): Promise<CharacterOption[]> {
  const { data: rows, error } = await supabase
    .from("characters")
    .select("id, name")
    .overrideTypes<CharacterOption[], { merge: false }>();
  if (error) {
    throw new Error(`Failed to list character options: ${error.message}`);
  }
  return rows
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

export type UpdateCharacterErrorKind = "not_found" | "duplicate_name" | "has_scenes" | "upload_failed" | "db_failed";

export type UpdateCharacterResult = { ok: true } | { ok: false; kind: UpdateCharacterErrorKind; message: string };

const NOT_FOUND_MESSAGE = "Character not found";

/** Reads the character's `image_path`; `null` when RLS hides the row or it does not exist. */
async function readImagePath(
  supabase: SupabaseClient,
  id: string,
): Promise<{ ok: true; imagePath: string | null } | { ok: false; message: string }> {
  const { data: row, error } = await supabase
    .from("characters")
    .select("image_path")
    .eq("id", id)
    .maybeSingle<{ image_path: string }>();
  if (error) {
    return { ok: false, message: error.message };
  }
  return { ok: true, imagePath: row?.image_path ?? null };
}

/**
 * Reads one of the current user's characters with a signed reference image URL and its scene count.
 * Returns `null` when RLS hides the row or it does not exist.
 */
export async function getCharacter(supabase: SupabaseClient, id: string): Promise<CharacterDetail | null> {
  const { data: row, error } = await supabase
    .from("characters")
    .select(CHARACTER_COLUMNS)
    .eq("id", id)
    .maybeSingle<CharacterRow>();
  if (error) {
    throw new Error(`Failed to read character: ${error.message}`);
  }
  if (!row) {
    return null;
  }

  // One `scene_characters` link per scene the character appears in.
  const { count, error: countError } = await supabase
    .from("scene_characters")
    .select("scene_id", { count: "exact", head: true })
    .eq("character_id", id);
  if (countError) {
    throw new Error(`Failed to count scenes: ${countError.message}`);
  }

  let imageUrl: string | null = null;
  const { data: signed, error: signError } = await supabase.storage
    .from(IMAGES_BUCKET)
    .createSignedUrl(row.image_path, SIGNED_URL_TTL_SECONDS);
  if (signError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[characters] Failed to sign reference image URL", {
      characterId: id,
      imagePath: row.image_path,
      message: signError.message,
    });
  } else {
    imageUrl = signed.signedUrl;
  }

  return { id: row.id, name: row.name, createdAt: row.created_at, imageUrl, sceneCount: count ?? 0 };
}

/**
 * Replaces the reference image, keeping the path contract `<userId>/references/<id>.<ext>`.
 * The upload always uses `upsert` (same-extension overwrite, or a file left at the target by an earlier failed
 * cleanup). When the extension changes, the row is pointed at the new file first; the old file is removed only
 * after that succeeds, so the row never points at a missing file.
 */
export async function replaceCharacterReference(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  file: File,
): Promise<UpdateCharacterResult> {
  const current = await readImagePath(supabase, id);
  if (!current.ok) {
    return { ok: false, kind: "db_failed", message: current.message };
  }
  if (current.imagePath === null) {
    return { ok: false, kind: "not_found", message: NOT_FOUND_MESSAGE };
  }
  const oldPath = current.imagePath;

  const extension = EXTENSION_BY_MEDIA_TYPE[file.type as ReferenceMediaType];
  const newPath = `${userId}/references/${id}.${extension}`;

  const { error: uploadError } = await supabase.storage
    .from(IMAGES_BUCKET)
    .upload(newPath, file, { contentType: file.type, upsert: true });
  if (uploadError) {
    return { ok: false, kind: "upload_failed", message: uploadError.message };
  }
  if (newPath === oldPath) {
    return { ok: true };
  }

  const { data: updated, error: updateError } = await supabase
    .from("characters")
    .update({ image_path: newPath })
    .eq("id", id)
    .select("id");
  if (updateError || updated.length === 0) {
    const { error: removeError } = await supabase.storage.from(IMAGES_BUCKET).remove([newPath]);
    if (removeError) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[characters] Failed to remove new reference image after update error", {
        characterId: id,
        imagePath: newPath,
        updateError: updateError?.message ?? "no rows updated",
        message: removeError.message,
      });
    }
    if (updateError) {
      return { ok: false, kind: "db_failed", message: updateError.message };
    }
    return { ok: false, kind: "not_found", message: NOT_FOUND_MESSAGE };
  }

  const { error: removeOldError } = await supabase.storage.from(IMAGES_BUCKET).remove([oldPath]);
  if (removeOldError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[characters] Failed to remove old reference image after replace", {
      characterId: id,
      imagePath: oldPath,
      message: removeOldError.message,
    });
  }
  return { ok: true };
}

/** Renames the character. A name already used by another of the owner's characters (ignoring case) is rejected. */
export async function renameCharacter(
  supabase: SupabaseClient,
  id: string,
  name: string,
): Promise<UpdateCharacterResult> {
  const { data: updated, error } = await supabase.from("characters").update({ name }).eq("id", id).select("id");
  if (error) {
    if (error.code === UNIQUE_VIOLATION) {
      return { ok: false, kind: "duplicate_name", message: error.message };
    }
    if (error.code === NO_ROWS) {
      return { ok: false, kind: "not_found", message: NOT_FOUND_MESSAGE };
    }
    return { ok: false, kind: "db_failed", message: error.message };
  }
  if (updated.length === 0) {
    return { ok: false, kind: "not_found", message: NOT_FOUND_MESSAGE };
  }
  return { ok: true };
}

/**
 * Deletes the character row, then its reference image. A character that still appears in any scene is rejected by
 * the `scene_characters` composite FK (`23503`). The file is removed only after the row is gone; a failed removal
 * is logged.
 */
export async function deleteCharacter(supabase: SupabaseClient, id: string): Promise<UpdateCharacterResult> {
  const current = await readImagePath(supabase, id);
  if (!current.ok) {
    return { ok: false, kind: "db_failed", message: current.message };
  }
  if (current.imagePath === null) {
    return { ok: false, kind: "not_found", message: NOT_FOUND_MESSAGE };
  }
  const imagePath = current.imagePath;

  const { data: deleted, error } = await supabase.from("characters").delete().eq("id", id).select("id");
  if (error) {
    if (error.code === FOREIGN_KEY_VIOLATION) {
      return { ok: false, kind: "has_scenes", message: error.message };
    }
    return { ok: false, kind: "db_failed", message: error.message };
  }
  if (deleted.length === 0) {
    return { ok: false, kind: "not_found", message: NOT_FOUND_MESSAGE };
  }

  const { error: removeError } = await supabase.storage.from(IMAGES_BUCKET).remove([imagePath]);
  if (removeError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[characters] Failed to remove reference image after delete", {
      characterId: id,
      imagePath,
      message: removeError.message,
    });
  }
  return { ok: true };
}
