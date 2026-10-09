// Characters (S-01): validation, create (row + reference upload, with compensation) and list with signed URLs.
// Always called with the request's Supabase client so RLS applies; never sets `owner_id`, never uses a service-role key.

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  MAX_NAME_LENGTH,
  MAX_REFERENCE_BYTES,
  REFERENCE_MEDIA_TYPES,
  type ReferenceMediaType,
} from "@/lib/characters-constants";
import type { Character, CharacterListItem } from "@/types";

export { MAX_NAME_LENGTH, MAX_REFERENCE_BYTES, REFERENCE_MEDIA_TYPES };

const IMAGES_BUCKET = "images";
const SIGNED_URL_TTL_SECONDS = 3600;
const UNIQUE_VIOLATION = "23505";

const EXTENSION_BY_MEDIA_TYPE: Record<ReferenceMediaType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export const createCharacterSchema = z.object({
  name: z
    .string({ message: "Name is required" })
    .trim()
    .min(1, { message: "Name is required" })
    .max(MAX_NAME_LENGTH, { message: `Name must be at most ${MAX_NAME_LENGTH} characters` }),
  reference: z
    .instanceof(File, { message: "Reference image is required" })
    .refine((file) => (REFERENCE_MEDIA_TYPES as readonly string[]).includes(file.type), {
      message: "Reference image must be a PNG, JPEG or WebP file",
    })
    .refine((file) => file.size > 0, { message: "Reference image is empty" })
    .refine((file) => file.size <= MAX_REFERENCE_BYTES, { message: "Reference image must be at most 4 MB" }),
});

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

/** Lists the current user's character names, sorted alphabetically (case-insensitive). No URL signing. */
export async function listCharacterNames(supabase: SupabaseClient): Promise<string[]> {
  const { data: rows, error } = await supabase
    .from("characters")
    .select("name")
    .overrideTypes<{ name: string }[], { merge: false }>();
  if (error) {
    throw new Error(`Failed to list character names: ${error.message}`);
  }
  return rows.map((row) => row.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
