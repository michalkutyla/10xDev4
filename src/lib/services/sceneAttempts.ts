// Judge-verified generation loop (S-03, S-06): up to MAX_ATTEMPTS_PER_SCENE rounds of generate -> judge every
// character, stopping at the first image in which every character is accepted. Every round is counted in
// `scene_attempts` before the paid call is made. S-08 Phase 5: every judged round's image is stored (`storeImage`),
// so the user can see each attempt and save a rejected one; nothing is kept in memory past its round.
// Pure orchestration with injected dependencies (generator, judge, attempt store, clock), so every branch is
// unit-testable without Supabase or network. Free of `astro:env` and of `@/` aliases, like the other services.

import { DAILY_ATTEMPT_LIMIT, DAILY_ATTEMPT_WINDOW_HOURS, MAX_ATTEMPTS_PER_SCENE } from "../scenes-constants";
import { combineSceneVerdict, computeVerdict, JUDGE_MODEL, type CharacterVerdict } from "./ai/judge";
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
  /** Per-character judge results (`scene_attempts.character_results`); on a failed round only the judges that finished. */
  characterResults?: CharacterVerdict[];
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

/** One character of the scene: its name and its reference image. */
export interface SceneCharacter {
  name: string;
  reference: ImageInput;
}

/** A judged round's image, handed to `VerifiedGenerationDeps.storeImage`. */
export interface AttemptImage {
  attemptId: string;
  requestId: string;
  attemptNumber: number;
  bytes: Uint8Array;
  /** A media type the bucket accepts (checked by the loop before judging). */
  mediaType: string;
}

export interface VerifiedGenerationDeps {
  /** One image with every character, references in `characters` order. */
  generate(characters: SceneCharacter[], scenePrompt: string): Promise<GeneratedImage>;
  /** Judges one character in the candidate; `otherCharacterCount` is 0 for a single-character scene. */
  judge(character: SceneCharacter, candidate: ImageInput, otherCharacterCount: number): Promise<JudgeResult>;
  attempts: AttemptStore;
  /**
   * Stores a judged round's image and records it on the attempt row (S-08 Phase 5); returns a URL to show it, or
   * `null` when it is stored but cannot be shown. A throw is logged and leaves the round's outcome unchanged.
   * Absent: images are not stored (every `imageUrl` is `null`).
   */
  storeImage?(image: AttemptImage): Promise<string | null>;
  now(): Date;
}

export interface VerifiedGenerationInput {
  /** Groups the attempts of one request; becomes `scenes.id` when an image is accepted. */
  requestId: string;
  /** 1 to `MAX_SCENE_CHARACTERS` characters, in scene order. */
  characters: SceneCharacter[];
  scenePrompt: string;
  /** Model id recorded on each attempt row (`generator_model`). */
  generatorModel: string;
  /** Aborted when the client goes away: no new round starts, and an interrupted round ends as `failed`/`aborted`. */
  signal?: AbortSignal;
  /** Called synchronously at the start and at the end of every round (S-08); a throw is logged and ignored. */
  onRound?: (event: RoundEvent) => void;
}

/** Progress of one round, reported through `VerifiedGenerationInput.onRound`. */
export type RoundEvent =
  | { type: "round_started"; attempt: number }
  | {
      type: "round_result";
      attempt: number;
      /** The round's `scene_attempts` row; a rejected attempt is saved to the gallery through it. */
      attemptId: string;
      status: AttemptStatus;
      /** Every character's verdict; on a failed round only the judges that finished (possibly none). */
      characters: CharacterVerdict[];
      /** The stored image of a judged round; `null` for a failed round or when storing it failed. */
      imageUrl: string | null;
      errorKind?: string;
    };

export type VerifiedGenerationFailureKind = "no_matching_result" | "daily_limit" | "db_failed" | "unsupported_image";

export type VerifiedGenerationResult =
  | { ok: true; image: GeneratedImage; attempts: number; totalCostUsd: number | null }
  | {
      ok: false;
      kind: VerifiedGenerationFailureKind;
      attempts: number;
      totalCostUsd: number | null;
      /** Names rejected in the last rejected round; `[]` when no round was rejected. */
      failedCharacters: string[];
    };

/**
 * Whether the user's attempts in the rolling daily window have reached `DAILY_ATTEMPT_LIMIT`. Checked before every
 * round, and once before the route opens its progress stream (S-08) so an exhausted budget is still a plain 429.
 * Throws when the count fails.
 */
export async function dailyLimitReached(attempts: AttemptStore, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - DAILY_ATTEMPT_WINDOW_HOURS * 60 * 60 * 1000);
  return (await attempts.countSince(since)) >= DAILY_ATTEMPT_LIMIT;
}

/** Sum of the non-null costs, or `null` when every cost is null. */
function sumKnownCosts(costs: (number | null)[]): number | null {
  const known = costs.filter((cost): cost is number => cost !== null);
  return known.length === 0 ? null : known.reduce((total, cost) => total + cost, 0);
}

/**
 * The error a round with failed judge calls ends with: an abort first, then a fatal provider error, else the
 * first failure.
 */
function roundFailure(failures: unknown[]): unknown {
  const providerErrors = failures.filter((failure): failure is AiProviderError => failure instanceof AiProviderError);
  return (
    providerErrors.find((error) => error.kind === "aborted") ??
    providerErrors.find((error) => FATAL_PROVIDER_ERRORS.includes(error.kind)) ??
    failures.find((failure) => !(failure instanceof AiProviderError)) ??
    failures[0]
  );
}

/**
 * Runs up to `MAX_ATTEMPTS_PER_SCENE` generate+judge rounds and returns the first image every character is accepted in.
 * Per round: abort check -> daily-cap check -> `pending` row -> generate (all references) -> media-type check ->
 * judge every character in parallel -> `computeVerdict` per character -> `combineSceneVerdict` -> finish the row ->
 * store the judged image (`storeImage`, best effort).
 * `content_filtered`, `auth` and `rate_limit` errors abort the request (rethrown); so does an abort of `signal`
 * (rethrown as `aborted`, the interrupted round finished as `failed`). Other provider errors, from generate or any
 * judge, use up the attempt and the loop continues. When no round is accepted: `no_matching_result` if any round
 * was rejected (nothing is saved; the user may save a stored attempt), else the last failure (rethrown provider
 * error, or `unsupported_image`). `onRound` sees `round_started` once the round's row exists and `round_result` once
 * it is finished and its image stored.
 */
export async function runVerifiedGeneration(
  deps: VerifiedGenerationDeps,
  input: VerifiedGenerationInput,
): Promise<VerifiedGenerationResult> {
  const characterCount = input.characters.length;
  const costs: (number | null)[] = [];
  let attempts = 0;
  let lastRejectedCharacters: string[] | null = null;
  let lastFailure: AiProviderError | "unsupported_image" | null = null;

  const result = (kind: VerifiedGenerationFailureKind): VerifiedGenerationResult => ({
    ok: false,
    kind,
    attempts,
    totalCostUsd: sumKnownCosts(costs),
    failedCharacters: lastRejectedCharacters ?? [],
  });

  // A progress listener can never fail the loop.
  const report = (event: RoundEvent) => {
    if (!input.onRound) return;
    try {
      input.onRound(event);
    } catch (error) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[scenes] Round listener failed", {
        requestId: input.requestId,
        event: event.type,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  // A rethrown provider error carries the attempts used and their cost, so the route can log them.
  const withLoopStats = (error: AiProviderError): AiProviderError => {
    error.attempts = attempts;
    error.totalCostUsd = sumKnownCosts(costs);
    return error;
  };

  const abortedError = () => new AiProviderError("aborted", "Scene request was aborted by the client");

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

  // A failed upload is logged and only costs the attempt its picture; the round's outcome stays as judged.
  const storeImage = async (image: AttemptImage): Promise<string | null> => {
    if (!deps.storeImage) return null;
    try {
      return await deps.storeImage(image);
    } catch (error) {
      // eslint-disable-next-line no-console -- the plan logs errors via console.error (Workers observability)
      console.error("[scenes] Failed to store attempt image", {
        requestId: input.requestId,
        attemptId: image.attemptId,
        message: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  for (let attemptNumber = 1; attemptNumber <= MAX_ATTEMPTS_PER_SCENE; attemptNumber++) {
    // 0. A closed tab starts no new round (and no new row).
    if (input.signal?.aborted) {
      throw withLoopStats(abortedError());
    }

    // 1. Daily cap, then 2. the counted row; no paid call happens without both.
    let attemptId: string;
    try {
      if (await dailyLimitReached(deps.attempts, deps.now())) {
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
    report({ type: "round_started", attempt: attemptNumber });

    // This round's known costs: generate, then every judge that returned.
    const roundCosts: (number | null)[] = [];
    let judgeStarted = false;
    let characterResults: CharacterVerdict[] | undefined;
    try {
      // 3. Generate once with every reference.
      const image = await deps.generate(input.characters, input.scenePrompt);
      roundCosts.push(image.costUsd);

      // 4. Only types the bucket accepts; anything else uses up the attempt.
      if (extensionForMediaType(image.mediaType) === null) {
        const costUsd = sumKnownCosts(roundCosts);
        costs.push(costUsd);
        lastFailure = "unsupported_image";
        await finish(attemptId, { status: "failed", costUsd, errorKind: "unsupported_image" });
        report({
          type: "round_result",
          attempt: attemptNumber,
          attemptId,
          status: "failed",
          characters: [],
          imageUrl: null,
          errorKind: "unsupported_image",
        });
        continue;
      }

      // 5. Judge every character in parallel, 6. server-side verdict per character, then for the scene.
      judgeStarted = true;
      const candidate = { bytes: image.bytes, mediaType: image.mediaType };
      const settled = await Promise.allSettled(
        input.characters.map((character) => deps.judge(character, candidate, characterCount - 1)),
      );
      const results: CharacterVerdict[] = [];
      const failures: unknown[] = [];
      let judgeModel: string | undefined;
      input.characters.forEach((character, index) => {
        const outcome = settled[index];
        if (outcome.status === "rejected") {
          failures.push(outcome.reason);
          return;
        }
        const judged = outcome.value;
        roundCosts.push(judged.costUsd);
        judgeModel ??= judged.model;
        const verdict = computeVerdict(judged.checks, { multiCharacter: characterCount > 1 });
        results.push({ name: character.name, accepted: verdict.accepted, reasons: verdict.reasons });
      });
      characterResults = results;
      if (failures.length > 0) {
        throw roundFailure(failures);
      }

      const scene = combineSceneVerdict(results);
      const costUsd = sumKnownCosts(roundCosts);
      costs.push(costUsd);
      await finish(attemptId, {
        status: scene.accepted ? "accepted" : "rejected",
        judgeModel,
        costUsd,
        reasons: scene.reasons,
        characterResults: results,
      });
      const imageUrl = await storeImage({
        attemptId,
        requestId: input.requestId,
        attemptNumber,
        bytes: image.bytes,
        mediaType: image.mediaType,
      });
      report({
        type: "round_result",
        attempt: attemptNumber,
        attemptId,
        status: scene.accepted ? "accepted" : "rejected",
        characters: results,
        imageUrl,
      });
      if (scene.accepted) {
        return { ok: true, image, attempts, totalCostUsd: sumKnownCosts(costs) };
      }
      lastRejectedCharacters = scene.failedCharacters;
    } catch (error) {
      const costUsd = sumKnownCosts(roundCosts);
      costs.push(costUsd);
      const aborted = input.signal?.aborted === true || (error instanceof AiProviderError && error.kind === "aborted");
      const errorKind = aborted ? "aborted" : error instanceof AiProviderError ? error.kind : "internal";
      await finish(attemptId, {
        status: "failed",
        judgeModel: judgeStarted ? JUDGE_MODEL : undefined,
        costUsd,
        errorKind,
        characterResults,
      });
      report({
        type: "round_result",
        attempt: attemptNumber,
        attemptId,
        status: "failed",
        characters: characterResults ?? [],
        imageUrl: null,
        errorKind,
      });
      if (aborted) {
        throw withLoopStats(error instanceof AiProviderError && error.kind === "aborted" ? error : abortedError());
      }
      if (!(error instanceof AiProviderError)) {
        throw error;
      }
      if (FATAL_PROVIDER_ERRORS.includes(error.kind)) {
        throw withLoopStats(error);
      }
      lastFailure = error;
    }
  }

  if (lastRejectedCharacters !== null) {
    return result("no_matching_result");
  }
  if (lastFailure instanceof AiProviderError) {
    throw withLoopStats(lastFailure);
  }
  return result("unsupported_image");
}
