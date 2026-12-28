// Scenes (S-02, S-06): character lookup by ids -> scene generation -> image upload + row and link inserts -> signed URL.
// S-08: split into `prepareSceneGeneration` (lookups, references, daily budget) and `runSceneGeneration` (the loop
// and the save), so the route can refuse cheaply before it opens its progress stream. Phase 5: every judged round's
// image is stored under `<uid>/attempts/`, a rejected one can be saved with `saveSceneAttempt`, and unsaved attempt
// files older than `ATTEMPT_IMAGE_RETENTION_HOURS` are removed at the start of the user's next generation.
// Always called with the request's Supabase client so RLS applies; never sets `owner_id`, never uses a service-role key.
// Free of `astro:env` (the API key is passed in) and of `@/` aliases, so vitest can import the pure helpers.

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { GALLERY_SCENE_LIMIT, MAX_ATTEMPTS_PER_SCENE, MAX_SCENE_PROMPT_LENGTH } from "../scenes-constants";
import { DEFAULT_GENERATOR_MODEL, generateScene, MAX_SCENE_CHARACTERS } from "./ai/imageGenerator";
import { judgeScene } from "./ai/judge";
import type { CharacterVerdict } from "./ai/judge";
import {
  dailyLimitReached,
  extensionForMediaType,
  runVerifiedGeneration,
  type AttemptImage,
  type AttemptStore,
  type RoundEvent,
  type SceneCharacter,
} from "./sceneAttempts";
import type { GeneratedSceneResult, SceneGalleryItem, SceneGalleryPage } from "../../types";

export { MAX_SCENE_CHARACTERS, MAX_SCENE_PROMPT_LENGTH, extensionForMediaType };

const IMAGES_BUCKET = "images";
const SIGNED_URL_TTL_SECONDS = 3600;

/** Unsaved attempt files older than this are removed at the start of the same user's next generation. */
export const ATTEMPT_IMAGE_RETENTION_HOURS = 24;
/** At most this many attempt files are removed per generation (best effort; the rest go next time). */
export const ATTEMPT_IMAGE_CLEANUP_BATCH = 50;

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
 * The `no_matching_result` error; the generator adds its own hint about saving one of the attempts (S-08 Phase 5).
 */
export function noMatchingResultMessage(characterCount: number): string {
  const look = characterCount > 1 ? "your characters' look" : "your character's look";
  return `We couldn't get an image that keeps ${look} after ${MAX_ATTEMPTS_PER_SCENE} tries. Try describing the scene differently.`;
}

export type GenerateSceneOutcome =
  | { ok: true; scene: GeneratedSceneResult }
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

/** Path of an attempt's stored image: `<uid>/attempts/<request_id>/<attempt_number>.<ext>`. */
function attemptImagePath(userId: string, requestId: string, attemptNumber: number, extension: string): string {
  return `${userId}/attempts/${requestId}/${attemptNumber}.${extension}`;
}

/** Whether `path` lies in the user's `attempts/` folder; cleanup and save touch nothing else. */
function isAttemptImagePath(userId: string, path: string): boolean {
  return path.startsWith(`${userId}/attempts/`) && !path.includes("..");
}

/**
 * Stores a judged round's image under the user's RLS session: upload, then `image_path` on the attempt row, then a
 * signed URL. If the row update fails, the file is removed again (cleanup only finds files through `image_path`).
 * Throws when the image is not stored; returns `null` when it is stored but signing failed.
 */
function supabaseAttemptImageStore(supabase: SupabaseClient, userId: string) {
  return async ({ attemptId, requestId, attemptNumber, bytes, mediaType }: AttemptImage): Promise<string | null> => {
    const extension = extensionForMediaType(mediaType);
    if (!extension) {
      throw new Error(`Unsupported attempt image media type: ${mediaType}`);
    }
    const imagePath = attemptImagePath(userId, requestId, attemptNumber, extension);
    const { error: uploadError } = await supabase.storage
      .from(IMAGES_BUCKET)
      .upload(imagePath, bytes, { contentType: MEDIA_TYPE_BY_EXTENSION[extension] ?? mediaType });
    if (uploadError) {
      throw new Error(`Failed to upload attempt image: ${uploadError.message}`);
    }
    const { error: updateError } = await supabase
      .from("scene_attempts")
      .update({ image_path: imagePath })
      .eq("id", attemptId);
    if (updateError) {
      await supabase.storage.from(IMAGES_BUCKET).remove([imagePath]);
      throw new Error(`Failed to record attempt image: ${updateError.message}`);
    }
    const { data: signed, error: signError } = await supabase.storage
      .from(IMAGES_BUCKET)
      .createSignedUrl(imagePath, SIGNED_URL_TTL_SECONDS);
    if (signError) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[scenes] Failed to sign attempt image URL", { attemptId, message: signError.message });
      return null;
    }
    return signed.signedUrl;
  };
}

/**
 * Best effort, bounded: removes the user's attempt files older than `ATTEMPT_IMAGE_RETENTION_HOURS` (at most
 * `ATTEMPT_IMAGE_CLEANUP_BATCH`) and clears their `image_path`. Driven by `scene_attempts.image_path` under RLS, so
 * it only ever sees the user's own rows, and it removes only paths in the user's `attempts/` folder: a saved scene
 * has its own copy under `scenes/`, which this never touches. Failures are logged and never thrown.
 */
export async function cleanupExpiredAttemptImages(
  supabase: SupabaseClient,
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  const log = (message: string, details: Record<string, unknown> = {}) => {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error(`[scenes] ${message}`, { userId, ...details });
  };
  try {
    const before = new Date(now.getTime() - ATTEMPT_IMAGE_RETENTION_HOURS * 60 * 60 * 1000);
    const { data: rows, error: selectError } = await supabase
      .from("scene_attempts")
      .select("id, image_path")
      .not("image_path", "is", null)
      .lt("created_at", before.toISOString())
      .order("created_at", { ascending: true })
      .limit(ATTEMPT_IMAGE_CLEANUP_BATCH)
      .overrideTypes<{ id: string; image_path: string }[], { merge: false }>();
    if (selectError) {
      log("Failed to list expired attempt images", { message: selectError.message });
      return;
    }
    if (rows.length === 0) return;

    const removable = rows.filter((row) => isAttemptImagePath(userId, row.image_path));
    if (removable.length > 0) {
      const { error: removeError } = await supabase.storage
        .from(IMAGES_BUCKET)
        .remove(removable.map((row) => row.image_path));
      if (removeError) {
        // Keep `image_path` so the next generation retries the removal.
        log("Failed to remove expired attempt images", { message: removeError.message });
        return;
      }
    }
    // A path outside `attempts/` is never removed, only forgotten, so it is not picked up again.
    const { error: updateError } = await supabase
      .from("scene_attempts")
      .update({ image_path: null })
      .in(
        "id",
        rows.map((row) => row.id),
      );
    if (updateError) {
      log("Failed to clear expired attempt image paths", { message: updateError.message });
    }
  } catch (error) {
    log("Attempt image cleanup failed", { message: error instanceof Error ? error.message : String(error) });
  }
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
 * First, best effort, the user's expired attempt files are cleaned up (`cleanupExpiredAttemptImages`).
 */
export async function prepareSceneGeneration(
  supabase: SupabaseClient,
  userId: string,
  input: GenerateSceneRequest,
): Promise<PrepareSceneOutcome> {
  // 0. Never blocks the generation; logs its own failures.
  await cleanupExpiredAttemptImages(supabase, userId);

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
 * Order: run the judge-verified generation loop (which stores every judged round's image under `attempts/`), upload
 * the accepted image to `scenes/`, insert the scene row, then its `scene_characters` links in name order. If the
 * scene insert fails the uploaded file is removed again; if the link insert fails the scene row is deleted and then
 * the file is removed, so a scene is never left without its characters or pointing at a missing file.
 * When the attempt limit runs out (S-08 Phase 5) nothing is saved: the outcome is `no_matching_result`, and the user
 * may save one of the stored attempts with `saveSceneAttempt`.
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
      storeImage: supabaseAttemptImageStore(supabase, userId),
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
}

/**
 * Uploads the accepted image to `scenes/`, then inserts the scene row and its links and signs the URL
 * (`insertSceneWithLinks`); the steps after the loop in `runSceneGeneration`. Accepted links omit `verified`
 * (column default `true`).
 */
async function saveScene(supabase: SupabaseClient, save: SaveSceneInput): Promise<GenerateSceneOutcome> {
  const { userId, sceneId, characters, image, attempts, totalCostUsd } = save;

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

  const inserted = await insertSceneWithLinks(supabase, {
    sceneId,
    prompt: save.prompt,
    imagePath,
    model: image.model,
    totalCostUsd,
    characters,
    rejected: null,
  });
  if (!inserted.ok) {
    return { ok: false, kind: "db_failed", message: inserted.message, attempts, totalCostUsd };
  }
  return { ok: true, scene: inserted.scene };
}

interface InsertSceneInput {
  sceneId: string;
  prompt: string;
  /** The scene's file, already in place under `<uid>/scenes/`. */
  imagePath: string;
  model: string;
  totalCostUsd: number | null;
  /** The scene's characters in name (= link `position`) order. */
  characters: CharacterLookupRow[];
  /** `null` for an accepted image; for a saved rejected attempt (S-08) the names the judge rejected in it. */
  rejected: ReadonlySet<string> | null;
}

type InsertSceneResult =
  | { ok: true; scene: GeneratedSceneResult }
  /** `duplicate`: a scene with this id exists already; its file is left alone, since that scene uses it. */
  | { ok: false; duplicate: boolean; message: string };

/**
 * Inserts the scene row (its file is already in place), then its links, then signs the URL. If the row insert
 * fails the file is removed again (unless the id was taken: the existing scene owns that file); if the link insert
 * fails the row is deleted and then the file removed. Unverified links set `verified` on every row.
 */
async function insertSceneWithLinks(supabase: SupabaseClient, save: InsertSceneInput): Promise<InsertSceneResult> {
  const { sceneId, imagePath, characters, rejected } = save;

  // 6. The scene row; on failure remove the file again.
  const { data: row, error: insertError } = await supabase
    .from("scenes")
    .insert({
      id: sceneId,
      prompt: save.prompt,
      image_path: imagePath,
      model: save.model,
      cost_usd: save.totalCostUsd,
    })
    .select("id, prompt, created_at")
    .single<SceneRow>();
  if (insertError) {
    if (insertError.code === "23505") {
      return { ok: false, duplicate: true, message: insertError.message };
    }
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
    return { ok: false, duplicate: false, message: insertError.message };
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
    return { ok: false, duplicate: false, message: linkError.message };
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

export const saveSceneAttemptSchema = generateSceneSchema;

export type SaveSceneAttemptRequest = GenerateSceneRequest;

export type SaveSceneAttemptErrorKind =
  "attempt_not_found" | "already_saved" | "attempt_expired" | "invalid_request" | "upload_failed" | "db_failed";

export type SaveSceneAttemptOutcome =
  { ok: true; scene: GeneratedSceneResult } | { ok: false; kind: SaveSceneAttemptErrorKind; message: string };

interface AttemptSaveRow {
  id: string;
  request_id: string;
  status: string;
  generator_model: string;
  image_path: string | null;
  character_results: CharacterVerdict[] | null;
}

/** The HTTP-ish status code of a Storage error (`"404"`, `"409"`, …), when the API reported one. */
function storageStatusCode(error: unknown): string | null {
  if (error && typeof error === "object" && "statusCode" in error && typeof error.statusCode === "string") {
    return error.statusCode;
  }
  return null;
}

/**
 * Turns one of the user's stored, rejected attempts into a gallery scene marked "Not verified" (S-08 Phase 5).
 * Order: load the attempt under RLS -> it must be `rejected` (an `accepted` one is already saved) -> no scene with
 * the attempt's id yet (the scene id is the attempt id, which makes a repeated save a 409) -> its file is still
 * there -> the characters resolve under RLS and their names equal the attempt's `character_results` names -> copy
 * the file to `<uid>/scenes/<attempt_id>.<ext>` -> scene row and links (`verified` per character from
 * `character_results`, positions in name order) -> signed URL. The attempt file itself is left for the cleanup.
 * `cost_usd` is the request's total over all its attempts, as for an accepted scene.
 */
export async function saveSceneAttempt(
  supabase: SupabaseClient,
  userId: string,
  attemptId: string,
  input: SaveSceneAttemptRequest,
): Promise<SaveSceneAttemptOutcome> {
  // 1. The attempt, under RLS: another account's attempt is simply not found.
  const { data: attempt, error: attemptError } = await supabase
    .from("scene_attempts")
    .select("id, request_id, status, generator_model, image_path, character_results")
    .eq("id", attemptId)
    .maybeSingle<AttemptSaveRow>();
  if (attemptError) {
    return { ok: false, kind: "db_failed", message: attemptError.message };
  }
  if (!attempt) {
    return { ok: false, kind: "attempt_not_found", message: "Attempt not found" };
  }
  if (attempt.status === "accepted") {
    return { ok: false, kind: "already_saved", message: "An accepted attempt is saved automatically" };
  }
  if (attempt.status !== "rejected") {
    // A failed or unfinished round has no judged image to save.
    return { ok: false, kind: "attempt_not_found", message: `Attempt has no judged image (${attempt.status})` };
  }

  // 2. Already saved: the scene id is the attempt id.
  const { data: existing, error: existingError } = await supabase
    .from("scenes")
    .select("id")
    .eq("id", attempt.id)
    .maybeSingle<{ id: string }>();
  if (existingError) {
    return { ok: false, kind: "db_failed", message: existingError.message };
  }
  if (existing) {
    return { ok: false, kind: "already_saved", message: "Attempt is already saved" };
  }

  // 3. The stored file; it is gone after the cleanup (or was never stored).
  const sourcePath = attempt.image_path;
  const extension = sourcePath?.split(".").pop()?.toLowerCase() ?? "";
  if (!sourcePath || !isAttemptImagePath(userId, sourcePath) || !(extension in MEDIA_TYPE_BY_EXTENSION)) {
    return { ok: false, kind: "attempt_expired", message: "Attempt image is no longer stored" };
  }

  // 4. The characters the client generated with: all must resolve, with the names the judge saw.
  const { data: found, error: lookupError } = await supabase
    .from("characters")
    .select("id, name, image_path")
    .in("id", input.characterIds)
    .overrideTypes<CharacterLookupRow[], { merge: false }>();
  if (lookupError) {
    return { ok: false, kind: "db_failed", message: lookupError.message };
  }
  const verdicts = attempt.character_results ?? [];
  const characters = [...found].sort((a, b) => compareNames(a.name, b.name));
  const judgedNames = verdicts.map((verdict) => verdict.name).sort(compareNames);
  const sameNames =
    found.length === input.characterIds.length &&
    characters.length === judgedNames.length &&
    characters.every((character, index) => character.name === judgedNames[index]);
  if (!sameNames) {
    return { ok: false, kind: "invalid_request", message: "The characters do not match this attempt" };
  }
  const rejected = new Set(verdicts.filter((verdict) => !verdict.accepted).map((verdict) => verdict.name));

  // 5. The request's total cost, as `scenes.cost_usd` records for an accepted scene; unknown on failure.
  let totalCostUsd: number | null = null;
  const { data: costs, error: costError } = await supabase
    .from("scene_attempts")
    .select("cost_usd")
    .eq("request_id", attempt.request_id)
    .overrideTypes<{ cost_usd: number | string | null }[], { merge: false }>();
  if (costError) {
    // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
    console.error("[scenes] Failed to sum the attempt request's cost", { attemptId, message: costError.message });
  } else {
    const known = costs.map((row) => row.cost_usd).filter((cost) => cost !== null);
    totalCostUsd = known.length === 0 ? null : known.reduce<number>((total, cost) => total + Number(cost), 0);
  }

  // 6. Copy, never move: the scene gets its own file under `scenes/`, out of the cleanup's reach.
  const imagePath = `${userId}/scenes/${attempt.id}.${extension}`;
  const { error: copyError } = await supabase.storage.from(IMAGES_BUCKET).copy(sourcePath, imagePath);
  if (copyError) {
    const status = storageStatusCode(copyError);
    if (status === "404") {
      return { ok: false, kind: "attempt_expired", message: copyError.message };
    }
    if (status === "409") {
      // A concurrent save of the same attempt placed the file first; it belongs to that save.
      return { ok: false, kind: "already_saved", message: copyError.message };
    }
    return { ok: false, kind: "upload_failed", message: copyError.message };
  }

  // 7. Row, links and signed URL, with the same compensating cleanup as a generated scene.
  const inserted = await insertSceneWithLinks(supabase, {
    sceneId: attempt.id,
    prompt: input.scenePrompt,
    imagePath,
    model: attempt.generator_model,
    totalCostUsd,
    characters,
    rejected,
  });
  if (!inserted.ok) {
    return inserted.duplicate
      ? { ok: false, kind: "already_saved", message: inserted.message }
      : { ok: false, kind: "db_failed", message: inserted.message };
  }
  return { ok: true, scene: inserted.scene };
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
