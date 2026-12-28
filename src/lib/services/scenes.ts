// Scenes (S-02, S-06): character lookup by ids -> scene generation -> image upload + row and link inserts -> signed URL.
// S-08: split into `prepareSceneGeneration` (lookups, references, daily budget) and `runSceneGeneration` (the loop
// and the save), so the route can refuse cheaply before it opens its progress stream.
// Always called with the request's Supabase client so RLS applies; never sets `owner_id`, never uses a service-role key.
// Free of `astro:env` (the API key is passed in) and of `@/` aliases, so vitest can import the pure helpers.

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { GALLERY_SCENE_LIMIT, MAX_ATTEMPTS_PER_SCENE, MAX_SCENE_PROMPT_LENGTH } from "../scenes-constants";
import { DEFAULT_GENERATOR_MODEL, generateScene, MAX_SCENE_CHARACTERS } from "./ai/imageGenerator";
import { judgeScene } from "./ai/judge";
import {
  dailyLimitReached,
  extensionForMediaType,
  runVerifiedGeneration,
  type AttemptStore,
  type RoundEvent,
  type SceneCharacter,
} from "./sceneAttempts";
import type { GeneratedSceneResult, SceneGalleryItem, SceneGalleryPage } from "../../types";

export { MAX_SCENE_CHARACTERS, MAX_SCENE_PROMPT_LENGTH, extensionForMediaType };

const IMAGES_BUCKET = "images";
const SIGNED_URL_TTL_SECONDS = 3600;

const MEDIA_TYPE_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export const generateSceneSchema = z.object({
  characterIds: z
    .array(z.uuid({ message: "Each selected character must be a valid id" }), {
      message: "Select at least one character",
    })
    .min(1, { message: "Select at least one character" })
    .max(MAX_SCENE_CHARACTERS, { message: `Select at most ${MAX_SCENE_CHARACTERS} characters` })
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
      message: "Each character can be selected only once",
    }),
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
  | "character_not_found"
  | "reference_missing"
  | "unsupported_image"
  | "upload_failed"
  | "db_failed"
  | "no_matching_result"
  | "daily_limit";

/**
 * One character: word-for-word the S-03 text (the E2E exhaustion spec matches it); several: "your characters' look".
 * Shown with an unverified scene (S-08) and, when no round produced an image, as the `no_matching_result` error.
 */
export function noMatchingResultMessage(characterCount: number): string {
  const look = characterCount > 1 ? "your characters' look" : "your character's look";
  return `We couldn't get an image that keeps ${look} after ${MAX_ATTEMPTS_PER_SCENE} tries. Try describing the scene differently.`;
}

export type GenerateSceneOutcome =
  | {
      ok: true;
      scene: GeneratedSceneResult;
      /** Set only for an unverified scene (`scene.verified === false`): the exhaustion message for the UI. */
      notice?: string;
    }
  | {
      ok: false;
      kind: GenerateSceneErrorKind;
      message: string;
      /** Generate+judge attempts used by this request; absent when the loop never ran. */
      attempts?: number;
      /** Sum of the known attempt costs in USD; absent when the loop never ran. */
      totalCostUsd?: number | null;
      /** Characters rejected in the last rejected round; absent when the loop never ran. */
      failedCharacters?: string[];
    };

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

interface SceneGalleryRow {
  id: string;
  prompt: string;
  image_path: string;
  created_at: string;
  /** One-to-many embed of the scene's links; each embeds its character through the composite FK. */
  scene_characters: { position: number; verified: boolean; characters: { name: string | null } | null }[] | null;
}

// The FK is named explicitly so PostgREST cannot treat the scene_characters -> characters relationship as ambiguous.
const SCENE_GALLERY_COLUMNS =
  "id, prompt, image_path, created_at, scene_characters(position, verified, characters!scene_characters_character_id_owner_id_fkey(name))";

/** Alphabetical, case-insensitive: the scene's character order, the same as `listCharacterOptions`. */
function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

/** Media type of a downloaded reference: the blob's type when supported, else derived from the path's extension. */
function referenceMediaType(blobType: string, path: string): string | null {
  if (extensionForMediaType(blobType) !== null) {
    return blobType.split(";")[0]?.trim().toLowerCase() ?? null;
  }
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return MEDIA_TYPE_BY_EXTENSION[extension] ?? null;
}

/** `scene_attempts` store under the user's RLS session (owner_id defaults to `auth.uid()`). */
function supabaseAttemptStore(supabase: SupabaseClient): AttemptStore {
  return {
    async countSince(since) {
      const { count, error } = await supabase
        .from("scene_attempts")
        .select("id", { count: "exact", head: true })
        .gte("created_at", since.toISOString());
      if (error) {
        throw new Error(`Failed to count scene attempts: ${error.message}`);
      }
      return count ?? 0;
    },
    async start({ requestId, attemptNumber, generatorModel }) {
      const { data, error } = await supabase
        .from("scene_attempts")
        .insert({ request_id: requestId, attempt_number: attemptNumber, generator_model: generatorModel })
        .select("id")
        .single<{ id: string }>();
      if (error) {
        throw new Error(`Failed to insert scene attempt: ${error.message}`);
      }
      return data.id;
    },
    async finish(attemptId, { status, judgeModel, costUsd, reasons, errorKind, characterResults }) {
      const { error } = await supabase
        .from("scene_attempts")
        .update({
          status,
          judge_model: judgeModel ?? null,
          cost_usd: costUsd,
          reasons: reasons ?? null,
          error_kind: errorKind ?? null,
          character_results: characterResults ?? null,
          finished_at: new Date().toISOString(),
        })
        .eq("id", attemptId);
      if (error) {
        throw new Error(`Failed to finish scene attempt: ${error.message}`);
      }
    },
  };
}

/** A request that passed every pre-generation check, ready for `runSceneGeneration`. */
export interface PreparedScene {
  prompt: string;
  /** The scene's characters in name (= link `position`) order. */
  characters: CharacterLookupRow[];
  /** The same characters with their downloaded reference bytes, in the same order. */
  sceneCharacters: SceneCharacter[];
}

export type PrepareSceneOutcome =
  { ok: true; prepared: PreparedScene } | { ok: false; kind: GenerateSceneErrorKind; message: string };

/**
 * The cheap checks before any paid call (S-08: what the route still refuses with a plain JSON status, before it
 * opens the progress stream): look up every character (all must resolve), download their references, then check
 * the daily attempt budget. The loop re-checks the budget before every round, so a limit reached mid-request
 * still ends as `daily_limit`.
 */
export async function prepareSceneGeneration(
  supabase: SupabaseClient,
  input: GenerateSceneRequest,
): Promise<PrepareSceneOutcome> {
  // 1. One lookup for every id; RLS limits it to the user's own characters, so another account's id stays unresolved.
  const { data: found, error: lookupError } = await supabase
    .from("characters")
    .select("id, name, image_path")
    .in("id", input.characterIds)
    .overrideTypes<CharacterLookupRow[], { merge: false }>();
  if (lookupError) {
    throw new Error(`Failed to look up characters: ${lookupError.message}`);
  }
  const foundIds = new Set(found.map((row) => row.id.toLowerCase()));
  const missing = input.characterIds.filter((id) => !foundIds.has(id.toLowerCase()));
  if (missing.length > 0) {
    return { ok: false, kind: "character_not_found", message: `No character with id ${missing.join(", ")}` };
  }
  const characters = [...found].sort((a, b) => compareNames(a.name, b.name));

  // 2. Reference bytes from the private bucket, in scene order.
  const sceneCharacters: SceneCharacter[] = [];
  for (const character of characters) {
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
    sceneCharacters.push({
      name: character.name,
      reference: { bytes: new Uint8Array(await blob.arrayBuffer()), mediaType: referenceType },
    });
  }

  // Then the daily budget, the same check the loop makes before every round; a failed count is `db_failed`, as there.
  try {
    if (await dailyLimitReached(supabaseAttemptStore(supabase), new Date())) {
      return { ok: false, kind: "daily_limit", message: "Daily attempt limit reached" };
    }
  } catch (error) {
    return { ok: false, kind: "db_failed", message: error instanceof Error ? error.message : String(error) };
  }

  return { ok: true, prepared: { prompt: input.scenePrompt, characters, sceneCharacters } };
}

/**
 * Turns a prepared request into a saved scene for the current user.
 * Order: run the judge-verified generation loop, upload the accepted image, insert the scene row, then its
 * `scene_characters` links in name order. If the scene insert fails the uploaded file is removed again; if the link
 * insert fails the scene row is deleted and then the file is removed, so a scene is never left without its
 * characters or pointing at a missing file.
 * When the attempt limit runs out after a rejected round (S-08), the last rejected image is saved the same way as an
 * unverified scene: its links carry `verified = false` for the characters the judge rejected, and the outcome
 * carries the exhaustion message as `notice`. Only when no round produced a judged image is the outcome the
 * `no_matching_result` failure.
 * Aborting provider failures (including an abort of `signal`) propagate as `AiProviderError`; the caller maps them.
 */
export async function runSceneGeneration(
  supabase: SupabaseClient,
  userId: string,
  prepared: PreparedScene,
  apiKey: string,
  /** OpenRouter base URL override; unset outside the local E2E build. */
  baseUrl?: string,
  /** Once aborted, no new round starts and in-flight AI calls are cancelled. */
  signal?: AbortSignal,
  /** Progress of every round (S-08), passed through to the loop's `onRound`. */
  onRound?: (event: RoundEvent) => void,
): Promise<GenerateSceneOutcome> {
  const { characters, sceneCharacters } = prepared;

  // 3. Judge-verified generation; the scene id doubles as the attempts' `request_id` (AiProviderError propagates).
  // A single-character judge call carries no `multiCharacter`, so its request stays the S-03 one.
  const sceneId = crypto.randomUUID();
  const generation = await runVerifiedGeneration(
    {
      generate: (references, scenePrompt) =>
        generateScene({
          references: references.map((character) => ({ name: character.name, image: character.reference })),
          scenePrompt,
          model: DEFAULT_GENERATOR_MODEL,
          apiKey,
          baseUrl,
          signal,
        }),
      judge: (character, candidate, otherCharacterCount) =>
        judgeScene({
          reference: character.reference,
          candidate,
          ...(otherCharacterCount > 0
            ? { multiCharacter: { characterName: character.name, otherCharacterCount } }
            : {}),
          apiKey,
          baseUrl,
          signal,
        }),
      attempts: supabaseAttemptStore(supabase),
      now: () => new Date(),
    },
    {
      requestId: sceneId,
      characters: sceneCharacters,
      scenePrompt: prepared.prompt,
      generatorModel: DEFAULT_GENERATOR_MODEL,
      signal,
      onRound,
    },
  );
  if (!generation.ok) {
    if (generation.kind === "no_matching_result" && generation.lastRejected) {
      const { image, characters: verdicts } = generation.lastRejected;
      const rejected = new Set(verdicts.filter((verdict) => !verdict.accepted).map((verdict) => verdict.name));
      const saved = await saveScene(supabase, {
        userId,
        sceneId,
        prompt: prepared.prompt,
        characters,
        image,
        attempts: generation.attempts,
        totalCostUsd: generation.totalCostUsd,
        rejected,
      });
      return saved.ok ? { ...saved, notice: noMatchingResultMessage(characters.length) } : saved;
    }
    return {
      ok: false,
      kind: generation.kind,
      message: `Verified generation ended with ${generation.kind}`,
      attempts: generation.attempts,
      totalCostUsd: generation.totalCostUsd,
      failedCharacters: generation.failedCharacters,
    };
  }
  const { image, attempts, totalCostUsd } = generation;
  return saveScene(supabase, {
    userId,
    sceneId,
    prompt: prepared.prompt,
    characters,
    image,
    attempts,
    totalCostUsd,
    rejected: null,
  });
}

interface SaveSceneInput {
  userId: string;
  sceneId: string;
  prompt: string;
  /** The scene's characters in name (= link `position`) order. */
  characters: CharacterLookupRow[];
  image: { bytes: Uint8Array; mediaType: string; model: string };
  attempts: number;
  totalCostUsd: number | null;
  /** `null` for an accepted image; for an unverified one (S-08) the names the judge rejected in it. */
  rejected: ReadonlySet<string> | null;
}

/**
 * Uploads the image, inserts the scene row, then its links, then signs the URL (the steps after
 * the loop in `runSceneGeneration`), with the same compensating cleanup for an accepted and an unverified image.
 * Accepted links omit `verified` (column default `true`); unverified links set it on every row.
 */
async function saveScene(supabase: SupabaseClient, save: SaveSceneInput): Promise<GenerateSceneOutcome> {
  const { userId, sceneId, characters, image, attempts, totalCostUsd, rejected } = save;

  // 4. The loop only accepts types the bucket takes.
  const extension = extensionForMediaType(image.mediaType);
  if (!extension) {
    return {
      ok: false,
      kind: "unsupported_image",
      message: `Generated image has an unsupported media type: ${image.mediaType}`,
      attempts,
      totalCostUsd,
    };
  }
  const contentType = MEDIA_TYPE_BY_EXTENSION[extension] ?? image.mediaType;

  // 5. Upload first.
  const imagePath = `${userId}/scenes/${sceneId}.${extension}`;
  const { error: uploadError } = await supabase.storage
    .from(IMAGES_BUCKET)
    .upload(imagePath, image.bytes, { contentType });
  if (uploadError) {
    return { ok: false, kind: "upload_failed", message: uploadError.message, attempts, totalCostUsd };
  }

  // 6. Then the scene row; on failure remove the file again.
  const { data: row, error: insertError } = await supabase
    .from("scenes")
    .insert({
      id: sceneId,
      prompt: save.prompt,
      image_path: imagePath,
      model: image.model,
      cost_usd: totalCostUsd,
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
    return { ok: false, kind: "db_failed", message: insertError.message, attempts, totalCostUsd };
  }

  // 7. Then the links, in name order; there is no transaction, so on failure delete the scene row, then the file.
  const { error: linkError } = await supabase.from("scene_characters").insert(
    characters.map((linked, position) => ({
      scene_id: sceneId,
      character_id: linked.id,
      position,
      ...(rejected ? { verified: !rejected.has(linked.name) } : {}),
    })),
  );
  if (linkError) {
    await removeUnlinkedScene(supabase, sceneId, imagePath, linkError.message);
    return { ok: false, kind: "db_failed", message: linkError.message, attempts, totalCostUsd };
  }

  // 8. Signed URL; a signing failure does not undo the saved scene.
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

  const failedCharacters = rejected ? characters.filter((linked) => rejected.has(linked.name)) : [];
  return {
    ok: true,
    scene: {
      id: row.id,
      characterNames: characters.map((linked) => linked.name),
      prompt: row.prompt,
      imageUrl,
      createdAt: row.created_at,
      verified: failedCharacters.length === 0,
      failedCharacters: failedCharacters.map((linked) => linked.name),
    },
  };
}

/**
 * Lists the current user's scenes, newest first (`created_at desc`, then `id desc`), capped at `limit`, with
 * signed image URLs from one batched call. Fetches `limit + 1` rows to compute `hasMore` without a count query;
 * the extra row is dropped before signing.
 */
export async function listScenes(supabase: SupabaseClient, limit = GALLERY_SCENE_LIMIT): Promise<SceneGalleryPage> {
  const { data: fetched, error } = await supabase
    .from("scenes")
    .select(SCENE_GALLERY_COLUMNS)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1)
    .overrideTypes<SceneGalleryRow[], { merge: false }>();
  if (error) {
    throw new Error(`Failed to list scenes: ${error.message}`);
  }
  if (fetched.length === 0) {
    return { scenes: [], hasMore: false };
  }
  const hasMore = fetched.length > limit;
  const rows = hasMore ? fetched.slice(0, limit) : fetched;

  const signedUrls = new Map<string, string>();
  const { data: signed, error: signError } = await supabase.storage.from(IMAGES_BUCKET).createSignedUrls(
    rows.map((row) => row.image_path),
    SIGNED_URL_TTL_SECONDS,
  );
  if (signError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[scenes] Failed to sign scene image URLs", { message: signError.message });
  } else {
    for (const entry of signed) {
      if (!entry.error && entry.path && entry.signedUrl) {
        signedUrls.set(entry.path, entry.signedUrl);
      }
    }
  }

  const scenes = rows.map((row): SceneGalleryItem => {
    const links = [...(row.scene_characters ?? [])].sort((a, b) => a.position - b.position);
    const names = links.map((link) => link.characters?.name);
    if (names.length === 0 || names.some((name) => name == null)) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[scenes] Scene has a missing embedded character name", { sceneId: row.id });
    }
    const failedNames = links.filter((link) => !link.verified).map((link) => link.characters?.name);
    return {
      id: row.id,
      characterNames: names.filter((name): name is string => name != null),
      prompt: row.prompt,
      createdAt: row.created_at,
      imageUrl: signedUrls.get(row.image_path) ?? null,
      verified: links.every((link) => link.verified),
      failedCharacters: failedNames.filter((name): name is string => name != null),
    };
  });

  return { scenes, hasMore };
}

/**
 * Undoes a scene whose link insert failed: deletes the scene row first (no row may point at a removed file),
 * then its image. Failures are logged; the caller reports the scene as not saved either way.
 */
async function removeUnlinkedScene(
  supabase: SupabaseClient,
  sceneId: string,
  imagePath: string,
  linkError: string,
): Promise<void> {
  const { error: deleteError } = await supabase.from("scenes").delete().eq("id", sceneId);
  if (deleteError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[scenes] Failed to delete scene row after link insert error", {
      sceneId,
      linkError,
      message: deleteError.message,
    });
    return;
  }
  const { error: removeError } = await supabase.storage.from(IMAGES_BUCKET).remove([imagePath]);
  if (removeError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[scenes] Failed to remove scene image after link insert error", {
      sceneId,
      imagePath,
      linkError,
      message: removeError.message,
    });
  }
}

export type DeleteSceneResult = { ok: true } | { ok: false; kind: "not_found" | "db_failed"; message: string };

const SCENE_NOT_FOUND_MESSAGE = "Scene not found";

/**
 * Deletes one of the current user's scenes: the row first, then its image. `image_path` is read before the
 * delete because the row is gone afterwards; a failed file removal is logged, not reported. Its
 * `scene_attempts` rows are left alone (they have no FK to the scene and cannot be deleted).
 */
export async function deleteScene(supabase: SupabaseClient, id: string): Promise<DeleteSceneResult> {
  const { data: current, error: readError } = await supabase
    .from("scenes")
    .select("image_path")
    .eq("id", id)
    .maybeSingle<{ image_path: string }>();
  if (readError) {
    return { ok: false, kind: "db_failed", message: readError.message };
  }
  if (!current) {
    return { ok: false, kind: "not_found", message: SCENE_NOT_FOUND_MESSAGE };
  }
  const imagePath = current.image_path;

  const { data: deleted, error } = await supabase.from("scenes").delete().eq("id", id).select("id");
  if (error) {
    return { ok: false, kind: "db_failed", message: error.message };
  }
  if (deleted.length === 0) {
    return { ok: false, kind: "not_found", message: SCENE_NOT_FOUND_MESSAGE };
  }

  const { error: removeError } = await supabase.storage.from(IMAGES_BUCKET).remove([imagePath]);
  if (removeError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[scenes] Failed to remove scene image after delete", {
      sceneId: id,
      imagePath,
      message: removeError.message,
    });
  }
  return { ok: true };
}
