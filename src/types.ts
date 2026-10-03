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
