// Judge-verified generation loop (S-03): up to MAX_ATTEMPTS_PER_SCENE rounds of generate -> judge, stopping at the
// first accepted image. Every round is counted in `scene_attempts` before the paid call is made.
// Pure orchestration with injected dependencies (generator, judge, attempt store, clock), so every branch is
// unit-testable without Supabase or network. Free of `astro:env` and of `@/` aliases, like the other services.

import { DAILY_ATTEMPT_LIMIT, DAILY_ATTEMPT_WINDOW_HOURS, MAX_ATTEMPTS_PER_SCENE } from "../scenes-constants";
import { computeVerdict, JUDGE_MODEL } from "./ai/judge";
import { AiProviderError, type AiErrorKind, type ImageInput } from "./ai/openrouter";
import type { GeneratedImage, JudgeResult } from "../../types";

/** Media types the `images` bucket accepts, with the file extension used for each. */
const EXTENSION_BY_MEDIA_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** Provider errors that abort the whole request at once instead of using up another attempt. */
const FATAL_PROVIDER_ERRORS: readonly AiErrorKind[] = ["content_filtered", "auth", "rate_limit"];

/** File extension for a supported image media type (`png`, `jpg`, `webp`), or `null` for anything else. */
export function extensionForMediaType(mediaType: string): string | null {
  const normalized = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return EXTENSION_BY_MEDIA_TYPE[normalized] ?? null;
}

export type AttemptStatus = "accepted" | "rejected" | "failed";

export interface AttemptFinish {
  status: AttemptStatus;
  judgeModel?: string;
  costUsd: number | null;
  reasons?: string[];
  errorKind?: string;
}

/** Persistence of attempt rows. Implementations throw on failure. */
export interface AttemptStore {
  /** Number of the user's attempts created at or after `since`. */
  countSince(since: Date): Promise<number>;
  /** Inserts a `pending` attempt row and returns its id. */
  start(attempt: { requestId: string; attemptNumber: number; generatorModel: string }): Promise<string>;
  /** Fills in the outcome columns of an attempt row. */
  finish(attemptId: string, outcome: AttemptFinish): Promise<void>;
}

export interface VerifiedGenerationDeps {
  generate(reference: ImageInput, scenePrompt: string): Promise<GeneratedImage>;
  judge(reference: ImageInput, candidate: ImageInput): Promise<JudgeResult>;
  attempts: AttemptStore;
  now(): Date;
}

export interface VerifiedGenerationInput {
  /** Groups the attempts of one request; becomes `scenes.id` when an image is accepted. */
  requestId: string;
  reference: ImageInput;
  scenePrompt: string;
  /** Model id recorded on each attempt row (`generator_model`). */
  generatorModel: string;
}

export type VerifiedGenerationFailureKind = "no_matching_result" | "daily_limit" | "db_failed" | "unsupported_image";

export type VerifiedGenerationResult =
  | { ok: true; image: GeneratedImage; attempts: number; totalCostUsd: number | null }
  | { ok: false; kind: VerifiedGenerationFailureKind; attempts: number; totalCostUsd: number | null };

/** Sum of the non-null costs, or `null` when every cost is null. */
function sumKnownCosts(costs: (number | null)[]): number | null {
  const known = costs.filter((cost): cost is number => cost !== null);
  return known.length === 0 ? null : known.reduce((total, cost) => total + cost, 0);
}

/**
 * Runs up to `MAX_ATTEMPTS_PER_SCENE` generate+judge rounds and returns the first accepted image.
 * Per round: daily-cap check -> `pending` row -> generate -> media-type check -> judge -> `computeVerdict`.
 * `content_filtered`, `auth` and `rate_limit` errors abort the request (rethrown); other provider errors use up
 * the attempt and the loop continues. When no round is accepted: `no_matching_result` if any round was rejected,
 * else the last failure (rethrown provider error, or `unsupported_image`).
 */
export async function runVerifiedGeneration(
  deps: VerifiedGenerationDeps,
  input: VerifiedGenerationInput,
): Promise<VerifiedGenerationResult> {
  const costs: (number | null)[] = [];
  let attempts = 0;
  let anyRejected = false;
  let lastFailure: AiProviderError | "unsupported_image" | null = null;

  const result = (kind: VerifiedGenerationFailureKind): VerifiedGenerationResult => ({
    ok: false,
    kind,
    attempts,
    totalCostUsd: sumKnownCosts(costs),
  });

  // A rethrown provider error carries the attempts used and their cost, so the route can log them.
  const withLoopStats = (error: AiProviderError): AiProviderError => {
    error.attempts = attempts;
    error.totalCostUsd = sumKnownCosts(costs);
    return error;
  };

  // A failed finish update is logged and does not change the outcome: the row stays `pending` but still counts.
  const finish = async (attemptId: string, outcome: AttemptFinish) => {
    try {
      await deps.attempts.finish(attemptId, outcome);
    } catch (error) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[scenes] Failed to finish scene attempt", {
        requestId: input.requestId,
        attemptId,
        status: outcome.status,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  for (let attemptNumber = 1; attemptNumber <= MAX_ATTEMPTS_PER_SCENE; attemptNumber++) {
    // 1. Daily cap, then 2. the counted row; no paid call happens without both.
    let attemptId: string;
    try {
      const since = new Date(deps.now().getTime() - DAILY_ATTEMPT_WINDOW_HOURS * 60 * 60 * 1000);
      if ((await deps.attempts.countSince(since)) >= DAILY_ATTEMPT_LIMIT) {
        return result("daily_limit");
      }
      attemptId = await deps.attempts.start({
        requestId: input.requestId,
        attemptNumber,
        generatorModel: input.generatorModel,
      });
    } catch (error) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[scenes] Failed to record scene attempt", {
        requestId: input.requestId,
        attemptNumber,
        message: error instanceof Error ? error.message : String(error),
      });
      return result("db_failed");
    }
    attempts = attemptNumber;

    let generateCost: number | null = null;
    let judgeStarted = false;
    try {
      // 3. Generate.
      const image = await deps.generate(input.reference, input.scenePrompt);
      generateCost = image.costUsd;

      // 4. Only types the bucket accepts; anything else uses up the attempt.
      if (extensionForMediaType(image.mediaType) === null) {
        costs.push(generateCost);
        lastFailure = "unsupported_image";
        await finish(attemptId, { status: "failed", costUsd: generateCost, errorKind: "unsupported_image" });
        continue;
      }

      // 5. Judge, 6. server-side verdict.
      judgeStarted = true;
      const judged = await deps.judge(input.reference, { bytes: image.bytes, mediaType: image.mediaType });
      const verdict = computeVerdict(judged.checks);
      const costUsd = sumKnownCosts([generateCost, judged.costUsd]);
      costs.push(costUsd);
      await finish(attemptId, {
        status: verdict.accepted ? "accepted" : "rejected",
        judgeModel: judged.model,
        costUsd,
        reasons: verdict.reasons,
      });
      if (verdict.accepted) {
        return { ok: true, image, attempts, totalCostUsd: sumKnownCosts(costs) };
      }
      anyRejected = true;
    } catch (error) {
      costs.push(generateCost);
      const errorKind = error instanceof AiProviderError ? error.kind : "internal";
      await finish(attemptId, {
        status: "failed",
        judgeModel: judgeStarted ? JUDGE_MODEL : undefined,
        costUsd: generateCost,
        errorKind,
      });
      if (!(error instanceof AiProviderError)) {
        throw error;
      }
      if (FATAL_PROVIDER_ERRORS.includes(error.kind)) {
        throw withLoopStats(error);
      }
      lastFailure = error;
    }
  }

  if (anyRejected) {
    return result("no_matching_result");
  }
  if (lastFailure instanceof AiProviderError) {
    throw withLoopStats(lastFailure);
  }
  return result("unsupported_image");
}
