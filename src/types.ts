// Shared entity and DTO types.

import type { ImageInput } from "./lib/services/ai/openrouter";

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

// --- Multi-character scenes (M-2 multi-reference spike; foundation for S-06) ---

/** One character's reference image plus the name the prompts use for it. */
export interface NamedReference {
  name: string;
  image: ImageInput;
}

/** The judge's checklist for one character of a scene, with the server's verdict on it. */
export interface CharacterJudgement {
  name: string;
  /** Exactly one check per `JudgeFeature`, in a fixed order. */
  checks: FeatureCheck[];
  verdict: Verdict;
}

/** The judgement of a scene with one or more characters, in the order of the references. */
export interface SceneJudgeResult {
  characters: CharacterJudgement[];
  summary: string;
  /** Summed cost in USD; `null` when any provider call did not report it. */
  costUsd: number | null;
  model: string;
  /** `per_character`: one judge call per character, in parallel; `combined`: one call for all characters. */
  design: "per_character" | "combined";
  /** Wall time of the judge call(s) in milliseconds. */
  durationMs: number;
}

/** Accept/reject decision for a whole scene: accepted only when every character is. */
export interface SceneVerdict {
  accepted: boolean;
  /** Names of the rejected characters, in reference order. */
  failedCharacters: string[];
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

/** One character with the data its page (`/characters/[id]`) renders (S-05). */
export interface CharacterDetail {
  id: string;
  name: string;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** Signed URL of the reference image; `null` when signing failed or the file is missing. */
  imageUrl: string | null;
  /** Number of the character's scenes; advisory for the UI (the `scenes` FK enforces the delete block). */
  sceneCount: number;
}

// --- Scenes (S-02) ---

/** A freshly generated and saved scene, as returned by `POST /api/scenes`. */
export interface GeneratedSceneResult {
  id: string;
  characterName: string;
  prompt: string;
  /** Signed URL of the scene image; `null` when signing failed after a successful save. */
  imageUrl: string | null;
  /** ISO 8601 timestamp. */
  createdAt: string;
}

/** One card of the scene gallery (`/gallery`), with a short-lived signed URL for the scene image. */
export interface SceneGalleryItem {
  id: string;
  characterName: string;
  prompt: string;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** Signed URL of the scene image; `null` when signing failed or the file is missing. */
  imageUrl: string | null;
}

/** The gallery's scene list, newest first, capped at `GALLERY_SCENE_LIMIT`. */
export interface SceneGalleryPage {
  scenes: SceneGalleryItem[];
  /** `true` when the account has more scenes than the cap. */
  hasMore: boolean;
}
