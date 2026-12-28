// Shared entity and DTO types.

// --- AI generation and judging (F-02 spike; foundation for S-02/S-03) ---

/** One generated scene image, as returned by the generator service. */
export interface GeneratedImage {
  /** MIME type reported by the provider, e.g. "image/png". */
  mediaType: string;
  /** The image encoded as base64 (no data-URL prefix). */
  base64: string;
  /** The decoded image bytes; `bytes.byteLength` is the image size. */
  bytes: Uint8Array;
  /** Cost in USD reported by OpenRouter; `null` when the provider did not report it. */
  costUsd: number | null;
  /** The model id that produced the image. */
  model: string;
  /** Wall time of the provider call in milliseconds. */
  durationMs: number;
}

export type JudgeFeature = "hair" | "face" | "eyes" | "skin" | "outfit" | "accessories" | "proportions";

export interface FeatureCheck {
  feature: JudgeFeature;
  result: "match" | "mismatch" | "not_visible";
  /** Short justification from the judge model. */
  evidence: string;
}

export interface JudgeResult {
  /** Exactly one check per `JudgeFeature`, in a fixed order. */
  checks: FeatureCheck[];
  summary: string;
  /** Cost in USD reported by OpenRouter; `null` when the provider did not report it. */
  costUsd: number | null;
  model: string;
  durationMs: number;
}

/** Accept/reject decision computed by the server from the judge's checklist. */
export interface Verdict {
  accepted: boolean;
  reasons: string[];
}

// --- Characters (S-01) ---

/** A character owned by the current user (row of `public.characters`). */
export interface Character {
  id: string;
  name: string;
  /** Storage path in the `images` bucket: `<uid>/references/<character_id>.<ext>`. */
  imagePath: string;
  /** ISO 8601 timestamp. */
  createdAt: string;
}

/** One entry of the character list, with a short-lived signed URL for the reference image. */
export interface CharacterListItem {
  id: string;
  name: string;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** Signed URL of the reference image; `null` when signing failed or the file is missing. */
  imageUrl: string | null;
}

/** A character as a scene-generator option: its id (what `POST /api/scenes` takes) and its name (S-06). */
export interface CharacterOption {
  id: string;
  name: string;
}

/** One character with the data its page (`/characters/[id]`) renders (S-05). */
export interface CharacterDetail {
  id: string;
  name: string;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** Signed URL of the reference image; `null` when signing failed or the file is missing. */
  imageUrl: string | null;
  /** Number of the character's scenes; advisory for the UI (the `scene_characters` FK enforces the delete block). */
  sceneCount: number;
}

// --- Scenes (S-02) ---

/** A freshly saved scene, as returned by `POST /api/scenes` and `POST /api/scenes/attempts/[id]/save`. */
export interface GeneratedSceneResult {
  id: string;
  /** The scene's character names, in link `position` order. */
  characterNames: string[];
  prompt: string;
  /** Signed URL of the scene image; `null` when signing failed after a successful save. */
  imageUrl: string | null;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** `false` for a rejected attempt the user saved to the gallery (S-08). */
  verified: boolean;
  /** Characters the judge rejected in the saved image, in link `position` order; `[]` when verified. */
  failedCharacters: string[];
}

/** One character's judge verdict in a finished round of `POST /api/scenes` (S-08). */
export interface SceneRoundCharacter {
  name: string;
  accepted: boolean;
  /** The failed features as `"feature: evidence"`; `[]` when accepted. */
  reasons: string[];
}

/**
 * One line of the `POST /api/scenes` NDJSON stream (S-08). Rounds report `round_started` and `round_result`; the
 * stream always ends with exactly one `done`, which is the request's result (the HTTP status is 200 regardless).
 */
export type SceneStreamEvent =
  | { type: "round_started"; attempt: number; maxAttempts: number }
  | {
      type: "round_result";
      attempt: number;
      /** The round's attempt id; a rejected attempt is saved with `POST /api/scenes/attempts/<attemptId>/save`. */
      attemptId: string;
      status: "accepted" | "rejected" | "failed";
      /** Every character's verdict; on a failed round only the judges that finished (possibly none). */
      characters: SceneRoundCharacter[];
      /** Signed URL of the round's stored image; `null` for a failed round or when storing it failed. */
      imageUrl: string | null;
      errorKind?: string;
    }
  | { type: "done"; ok: true; scene: GeneratedSceneResult }
  | { type: "done"; ok: false; error: { kind: string; message: string } };

/** One card of the scene gallery (`/gallery`), with a short-lived signed URL for the scene image. */
export interface SceneGalleryItem {
  id: string;
  /** The scene's character names, in link `position` order. */
  characterNames: string[];
  prompt: string;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** Signed URL of the scene image; `null` when signing failed or the file is missing. */
  imageUrl: string | null;
  /** `false` when any of the scene's links is `verified = false` (S-08). */
  verified: boolean;
  /** Names on the scene's `verified = false` links, in link `position` order; `[]` when verified. */
  failedCharacters: string[];
}

/** The gallery's scene list, newest first, capped at `GALLERY_SCENE_LIMIT`. */
export interface SceneGalleryPage {
  scenes: SceneGalleryItem[];
  /** `true` when the account has more scenes than the cap. */
  hasMore: boolean;
}
