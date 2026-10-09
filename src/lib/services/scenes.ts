// Scenes (S-02): character lookup by name -> scene generation -> image upload + row insert -> signed URL.
// Always called with the request's Supabase client so RLS applies; never sets `owner_id`, never uses a service-role key.
// Free of `astro:env` (the API key is passed in) and of `@/` aliases, so vitest can import the pure helpers.

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { MAX_NAME_LENGTH } from "../characters-constants";
import { MAX_SCENE_PROMPT_LENGTH } from "../scenes-constants";
import { generateScene } from "./ai/imageGenerator";
import type { GeneratedSceneResult } from "../../types";

export { MAX_SCENE_PROMPT_LENGTH };

const IMAGES_BUCKET = "images";
const SIGNED_URL_TTL_SECONDS = 3600;

/** Media types the `images` bucket accepts, with the file extension used for each. */
const EXTENSION_BY_MEDIA_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const MEDIA_TYPE_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export const generateSceneSchema = z.object({
  characterName: z
    .string({ message: "Character name is required" })
    .trim()
    .min(1, { message: "Character name is required" })
    .max(MAX_NAME_LENGTH, { message: `Character name must be at most ${MAX_NAME_LENGTH} characters` }),
  scenePrompt: z
    .string({ message: "Scene description is required" })
    .trim()
    .min(1, { message: "Scene description is required" })
    .max(MAX_SCENE_PROMPT_LENGTH, {
      message: `Scene description must be at most ${MAX_SCENE_PROMPT_LENGTH} characters`,
    }),
});

export type GenerateSceneRequest = z.infer<typeof generateSceneSchema>;

export type GenerateSceneErrorKind =
  "character_not_found" | "reference_missing" | "unsupported_image" | "upload_failed" | "db_failed";

export type GenerateSceneOutcome =
  { ok: true; scene: GeneratedSceneResult } | { ok: false; kind: GenerateSceneErrorKind; message: string };

interface CharacterLookupRow {
  id: string;
  name: string;
  image_path: string;
}

interface SceneRow {
  id: string;
  prompt: string;
  created_at: string;
}

/**
 * Escapes the LIKE/ILIKE wildcards `%` and `_` and the escape character `\` (Postgres' default escape),
 * so the value matches only itself.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** File extension for a supported image media type (`png`, `jpg`, `webp`), or `null` for anything else. */
export function extensionForMediaType(mediaType: string): string | null {
  const normalized = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return EXTENSION_BY_MEDIA_TYPE[normalized] ?? null;
}

/** Media type of a downloaded reference: the blob's type when supported, else derived from the path's extension. */
function referenceMediaType(blobType: string, path: string): string | null {
  if (extensionForMediaType(blobType) !== null) {
    return blobType.split(";")[0]?.trim().toLowerCase() ?? null;
  }
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return MEDIA_TYPE_BY_EXTENSION[extension] ?? null;
}

/**
 * Turns `(characterName, scenePrompt)` into a saved scene for the current user.
 * Order: look up the character, download its reference, generate, upload the image, insert the row.
 * If the insert fails the uploaded file is removed again, so a scene row never points at a missing file.
 * Provider failures propagate as `AiProviderError`; the caller maps them.
 */
export async function generateSceneForCharacter(
  supabase: SupabaseClient,
  userId: string,
  input: GenerateSceneRequest,
  apiKey: string,
): Promise<GenerateSceneOutcome> {
  // 1. Case-insensitive name lookup (RLS limits it to the user's own characters; names are unique per owner
  // case-insensitively). PostgREST also treats `*` as a wildcard and offers no escape for it, so the
  // result is narrowed to an exact case-insensitive match.
  const { data: candidates, error: lookupError } = await supabase
    .from("characters")
    .select("id, name, image_path")
    .ilike("name", escapeLikePattern(input.characterName))
    .overrideTypes<CharacterLookupRow[], { merge: false }>();
  if (lookupError) {
    throw new Error(`Failed to look up character: ${lookupError.message}`);
  }
  const wanted = input.characterName.toLowerCase();
  const character = candidates.find((row) => row.name.toLowerCase() === wanted);
  if (!character) {
    return { ok: false, kind: "character_not_found", message: `No character named "${input.characterName}"` };
  }

  // 2. Reference bytes from the private bucket.
  const { data: blob, error: downloadError } = await supabase.storage
    .from(IMAGES_BUCKET)
    .download(character.image_path);
  if (downloadError) {
    return { ok: false, kind: "reference_missing", message: downloadError.message };
  }
  const referenceType = referenceMediaType(blob.type, character.image_path);
  if (!referenceType) {
    return { ok: false, kind: "reference_missing", message: "Reference image has an unsupported media type" };
  }
  const reference = { bytes: new Uint8Array(await blob.arrayBuffer()), mediaType: referenceType };

  // 3. Generate (AiProviderError propagates).
  const image = await generateScene({ reference, scenePrompt: input.scenePrompt, apiKey });

  // 4. Only types the bucket accepts.
  const extension = extensionForMediaType(image.mediaType);
  if (!extension) {
    return {
      ok: false,
      kind: "unsupported_image",
      message: `Generated image has an unsupported media type: ${image.mediaType}`,
    };
  }
  const contentType = MEDIA_TYPE_BY_EXTENSION[extension] ?? image.mediaType;

  // 5. Upload first.
  const sceneId = crypto.randomUUID();
  const imagePath = `${userId}/scenes/${sceneId}.${extension}`;
  const { error: uploadError } = await supabase.storage
    .from(IMAGES_BUCKET)
    .upload(imagePath, image.bytes, { contentType });
  if (uploadError) {
    return { ok: false, kind: "upload_failed", message: uploadError.message };
  }

  // 6. Then the row; on failure remove the file again.
  const { data: row, error: insertError } = await supabase
    .from("scenes")
    .insert({
      id: sceneId,
      character_id: character.id,
      prompt: input.scenePrompt,
      image_path: imagePath,
      model: image.model,
      cost_usd: image.costUsd,
    })
    .select("id, prompt, created_at")
    .single<SceneRow>();
  if (insertError) {
    const { error: removeError } = await supabase.storage.from(IMAGES_BUCKET).remove([imagePath]);
    if (removeError) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[scenes] Failed to remove scene image after insert error", {
        sceneId,
        imagePath,
        insertError: insertError.message,
        message: removeError.message,
      });
    }
    return { ok: false, kind: "db_failed", message: insertError.message };
  }

  // 7. Signed URL; a signing failure does not undo the saved scene.
  let imageUrl: string | null = null;
  const { data: signed, error: signError } = await supabase.storage
    .from(IMAGES_BUCKET)
    .createSignedUrl(imagePath, SIGNED_URL_TTL_SECONDS);
  if (signError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[scenes] Failed to sign scene image URL", { sceneId, message: signError.message });
  } else {
    imageUrl = signed.signedUrl;
  }

  return {
    ok: true,
    scene: {
      id: row.id,
      characterName: character.name,
      prompt: row.prompt,
      imageUrl,
      createdAt: row.created_at,
    },
  };
}
