// Unit tests for the judge-verified generation loop. In-memory fakes only: no Supabase and no OpenRouter.

import { afterEach, describe, expect, it, vi } from "vitest";

import { DAILY_ATTEMPT_LIMIT } from "../src/lib/scenes-constants";
import { JUDGE_FEATURES, JUDGE_MODEL } from "../src/lib/services/ai/judge";
import { AiProviderError, type AiErrorKind } from "../src/lib/services/ai/openrouter";
import {
  runVerifiedGeneration,
  type AttemptFinish,
  type AttemptImage,
  type AttemptStore,
  type RoundEvent,
  type VerifiedGenerationDeps,
} from "../src/lib/services/sceneAttempts";
import type { FeatureCheck, GeneratedImage, JudgeFeature, JudgeResult } from "../src/types";

const REFERENCE = { bytes: new Uint8Array([1, 2, 3]), mediaType: "image/png" };
const ALA = { name: "Ala", reference: REFERENCE };
const BOB = { name: "Bob", reference: { bytes: new Uint8Array([4, 5, 6]), mediaType: "image/png" } };
const INPUT = {
  requestId: "11111111-1111-4111-8111-111111111111",
  characters: [ALA],
  scenePrompt: "at the beach",
  generatorModel: "test/generator",
};
const TWO = { ...INPUT, characters: [ALA, BOB] };
const NOW = new Date("2026-10-11T12:00:00.000Z");

interface AttemptRow {
  id: string;
  requestId: string;
  attemptNumber: number;
  generatorModel: string;
  status: "pending" | AttemptFinish["status"];
  finish?: AttemptFinish;
}

type GenerateStep = { image: Partial<GeneratedImage> } | { error: AiErrorKind };
type JudgeStep = { accept: boolean; costUsd?: number | null; mismatch?: JudgeFeature } | { error: AiErrorKind };

function image(overrides: Partial<GeneratedImage> = {}): GeneratedImage {
  return {
    mediaType: "image/png",
    base64: "AQID",
    bytes: new Uint8Array([1, 2, 3]),
    costUsd: 0.04,
    model: "test/generator",
    durationMs: 10,
    ...overrides,
  };
}

function judgeResult(accept: boolean, costUsd: number | null = 0.01, mismatch: JudgeFeature = "outfit"): JudgeResult {
  const checks: FeatureCheck[] = JUDGE_FEATURES.map((feature) => ({
    feature,
    result: !accept && feature === mismatch ? "mismatch" : "match",
    evidence: `${feature} evidence`,
  }));
  return { checks, summary: "summary", costUsd, model: "test/judge", durationMs: 5 };
}

/**
 * Builds fakes that replay the given steps in order (judge steps are taken in call order, i.e. character order
 * within a round); the count starts at `initialCount` and grows with each insert.
 */
function setup({
  generate = [],
  judge = [],
  initialCount = 0,
  startFails = false,
  finishFails = false,
  storeFails = false,
}: {
  generate?: GenerateStep[];
  judge?: JudgeStep[];
  initialCount?: number;
  startFails?: boolean;
  finishFails?: boolean;
  /** `storeImage` rejects for every round. */
  storeFails?: boolean;
}) {
  const rows: AttemptRow[] = [];
  const countCalls: Date[] = [];
  const stored: AttemptImage[] = [];

  const generateMock = vi.fn<VerifiedGenerationDeps["generate"]>(() => {
    const step = generate.shift();
    if (!step) throw new Error("unexpected generate call");
    if ("error" in step) return Promise.reject(new AiProviderError(step.error, `generator ${step.error}`));
    return Promise.resolve(image(step.image));
  });
  const judgeMock = vi.fn<VerifiedGenerationDeps["judge"]>(() => {
    const step = judge.shift();
    if (!step) throw new Error("unexpected judge call");
    if ("error" in step) return Promise.reject(new AiProviderError(step.error, `judge ${step.error}`));
    return Promise.resolve(judgeResult(step.accept, step.costUsd, step.mismatch));
  });
  const countSince = vi.fn<AttemptStore["countSince"]>((since) => {
    countCalls.push(since);
    return Promise.resolve(initialCount + rows.length);
  });
  const start = vi.fn<AttemptStore["start"]>(({ requestId, attemptNumber, generatorModel }) => {
    if (startFails) return Promise.reject(new Error("insert failed"));
    const id = `attempt-${attemptNumber}`;
    rows.push({ id, requestId, attemptNumber, generatorModel, status: "pending" });
    return Promise.resolve(id);
  });
  const finish = vi.fn<AttemptStore["finish"]>((attemptId, outcome) => {
    if (finishFails) return Promise.reject(new Error("update failed"));
    const row = rows.find((candidate) => candidate.id === attemptId);
    if (!row) throw new Error(`unknown attempt ${attemptId}`);
    row.status = outcome.status;
    row.finish = outcome;
    return Promise.resolve();
  });

  // The stored image's URL names the attempt, so a test can tell which round's image it got.
  const storeImage = vi.fn<NonNullable<VerifiedGenerationDeps["storeImage"]>>((attemptImage) => {
    if (storeFails) return Promise.reject(new Error("upload failed"));
    stored.push(attemptImage);
    return Promise.resolve(`https://images.test/${attemptImage.attemptId}`);
  });

  const deps: VerifiedGenerationDeps = {
    generate: generateMock,
    judge: judgeMock,
    attempts: { countSince, start, finish },
    storeImage,
    now: () => NOW,
  };
  return { deps, rows, countCalls, generateMock, judgeMock, countSince, start, storeImage, stored };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runVerifiedGeneration", () => {
  it("accepts on round 1 with one accepted row", async () => {
    const { deps, rows, countCalls, generateMock, judgeMock } = setup({
      generate: [{ image: {} }],
      judge: [{ accept: true }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(result.ok && result.image.mediaType).toBe("image/png");
    expect(result.totalCostUsd).toBeCloseTo(0.05);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      requestId: INPUT.requestId,
      attemptNumber: 1,
      generatorModel: "test/generator",
      status: "accepted",
    });
    expect(rows[0]?.finish).toMatchObject({
      judgeModel: "test/judge",
      reasons: [],
      characterResults: [{ name: "Ala", accepted: true, reasons: [] }],
    });
    expect(rows[0]?.finish?.costUsd).toBeCloseTo(0.05);
    expect(countCalls[0]?.toISOString()).toBe("2026-10-10T12:00:00.000Z");
    expect(generateMock).toHaveBeenCalledWith([ALA], INPUT.scenePrompt);
    // One character: no other characters, so the single-character judge request.
    expect(judgeMock).toHaveBeenCalledWith(ALA, expect.objectContaining({ mediaType: "image/png" }), 0);
  });

  it("keeps proportions minor for one character: a proportions mismatch alone is accepted", async () => {
    const { deps, rows } = setup({
      generate: [{ image: {} }],
      judge: [{ accept: false, mismatch: "proportions" }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(rows[0]?.finish?.characterResults).toEqual([
      { name: "Ala", accepted: true, reasons: ["proportions: proportions evidence"] },
    ]);
  });

  it("rejects once, then accepts on round 2 and sums the cost", async () => {
    const { deps, rows } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(result.totalCostUsd).toBeCloseTo(0.1);
    expect(rows.map((row) => row.status)).toEqual(["rejected", "accepted"]);
    expect(rows.map((row) => row.attemptNumber)).toEqual([1, 2]);
    expect(rows[0]?.finish?.reasons).toEqual(["outfit: outfit evidence"]);
  });

  it("returns no_matching_result after 2 rejects, without a round 3", async () => {
    const { deps, rows, generateMock } = setup({
      generate: [{ image: {} }, { image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: false }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: false, kind: "no_matching_result", attempts: 2, failedCharacters: ["Ala"] });
    expect(result.totalCostUsd).toBeCloseTo(0.1);
    expect(rows.map((row) => row.status)).toEqual(["rejected", "rejected"]);
    expect(generateMock).toHaveBeenCalledTimes(2);
  });

  // S-08 Phase 5: every judged round's image is stored; exhaustion carries no image (nothing is auto-saved).
  it("stores the image of every judged round, rejected or accepted, with its attempt", async () => {
    const { deps, stored } = setup({
      generate: [
        { image: { bytes: new Uint8Array([1]) } },
        { image: { bytes: new Uint8Array([2]), mediaType: "image/webp" } },
      ],
      judge: [{ accept: false }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(result.ok && result.image.bytes).toEqual(new Uint8Array([2]));
    expect(stored).toEqual([
      {
        attemptId: "attempt-1",
        requestId: INPUT.requestId,
        attemptNumber: 1,
        bytes: new Uint8Array([1]),
        mediaType: "image/png",
      },
      {
        attemptId: "attempt-2",
        requestId: INPUT.requestId,
        attemptNumber: 2,
        bytes: new Uint8Array([2]),
        mediaType: "image/webp",
      },
    ]);
  });

  it("returns no_matching_result without any image after 2 rejects, each round's image stored", async () => {
    const { deps, stored } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: false }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toEqual({
      ok: false,
      kind: "no_matching_result",
      attempts: 2,
      totalCostUsd: expect.any(Number) as unknown,
      failedCharacters: ["Ala"],
    });
    expect(stored.map((image) => image.attemptNumber)).toEqual([1, 2]);
  });

  it.each<{ failure: string; generate: GenerateStep[]; judge: JudgeStep[] }>([
    {
      failure: "unsupported type",
      generate: [{ image: { mediaType: "image/gif" } }, { image: {} }],
      judge: [{ accept: true }],
    },
    {
      failure: "judge error",
      generate: [{ image: {} }, { image: {} }],
      judge: [{ error: "bad_response" }, { accept: true }],
    },
  ])("does not store the image of a round that failed ($failure)", async ({ generate, judge }) => {
    const { deps, storeImage } = setup({ generate, judge });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(storeImage).toHaveBeenCalledTimes(1);
    expect(storeImage).toHaveBeenCalledWith(expect.objectContaining({ attemptNumber: 2 }));
  });

  it("keeps the round's outcome when storing its image fails, and logs it", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const events: RoundEvent[] = [];
    const { deps, rows } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: true }],
      storeFails: true,
    });

    const result = await runVerifiedGeneration(deps, { ...INPUT, onRound: (event) => events.push(event) });

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(rows.map((row) => row.status)).toEqual(["rejected", "accepted"]);
    expect(
      events.filter((event) => event.type === "round_result").map((event) => [event.status, event.imageUrl]),
    ).toEqual([
      ["rejected", null],
      ["accepted", null],
    ]);
    expect(consoleError).toHaveBeenCalledWith(
      "[scenes] Failed to store attempt image",
      expect.objectContaining({ attemptId: "attempt-1", message: "upload failed" }),
    );
  });

  it("uses attempt 1 for a generator timeout, then accepts on round 2", async () => {
    const { deps, rows, judgeMock } = setup({
      generate: [{ error: "timeout" }, { image: {} }],
      judge: [{ accept: true }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(rows.map((row) => row.status)).toEqual(["failed", "accepted"]);
    expect(rows[0]?.finish).toMatchObject({ status: "failed", errorKind: "timeout", costUsd: null });
    expect(rows[0]?.finish?.judgeModel).toBeUndefined();
    expect(judgeMock).toHaveBeenCalledTimes(1);
  });

  it("rethrows the timeout after 2 generator timeouts", async () => {
    const { deps, rows, generateMock } = setup({
      generate: [{ error: "timeout" }, { error: "timeout" }, { error: "timeout" }],
    });

    const error = await runVerifiedGeneration(deps, INPUT).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).kind).toBe("timeout");
    expect(error).toMatchObject({ attempts: 2, totalCostUsd: null });
    expect(rows.map((row) => row.status)).toEqual(["failed", "failed"]);
    expect(generateMock).toHaveBeenCalledTimes(2);
  });

  it("rethrows content_filtered on round 1 after one failed row, without a round 2", async () => {
    const { deps, rows, generateMock } = setup({ generate: [{ error: "content_filtered" }, { image: {} }] });

    const error = await runVerifiedGeneration(deps, INPUT).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).kind).toBe("content_filtered");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.finish).toMatchObject({ status: "failed", errorKind: "content_filtered" });
    expect(generateMock).toHaveBeenCalledTimes(1);
  });

  it.each<AiErrorKind>(["auth", "rate_limit", "content_filtered"])(
    "aborts on a judge %s error after one failed row",
    async (kind) => {
      const { deps, rows } = setup({ generate: [{ image: {} }, { image: {} }], judge: [{ error: kind }] });

      const error = await runVerifiedGeneration(deps, INPUT).catch((caught: unknown) => caught);

      expect((error as AiProviderError).kind).toBe(kind);
      expect((error as AiProviderError).attempts).toBe(1);
      expect((error as AiProviderError).totalCostUsd).toBeCloseTo(0.04);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.finish).toMatchObject({ status: "failed", errorKind: kind, judgeModel: JUDGE_MODEL });
      expect(rows[0]?.finish?.costUsd).toBeCloseTo(0.04);
    },
  );

  it("uses an attempt for a judge bad_response and continues", async () => {
    const { deps, rows } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ error: "bad_response" }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(result.totalCostUsd).toBeCloseTo(0.09);
    expect(rows.map((row) => row.status)).toEqual(["failed", "accepted"]);
    expect(rows[0]?.finish).toMatchObject({ errorKind: "bad_response" });
    expect(rows[0]?.finish?.costUsd).toBeCloseTo(0.04);
  });

  it("uses an attempt for an unsupported media type and returns unsupported_image when that was the last failure", async () => {
    const gif = { image: { mediaType: "image/gif" } };
    const { deps, rows, judgeMock } = setup({ generate: [{ error: "upstream" }, gif] });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: false, kind: "unsupported_image", attempts: 2 });
    expect(rows.map((row) => row.finish?.errorKind)).toEqual(["upstream", "unsupported_image"]);
    expect(judgeMock).not.toHaveBeenCalled();
  });

  it("prefers no_matching_result over later provider failures when any round was rejected", async () => {
    const { deps, stored } = setup({
      generate: [{ image: { bytes: new Uint8Array([7]) } }, { error: "timeout" }],
      judge: [{ accept: false }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: false, kind: "no_matching_result", attempts: 2, failedCharacters: ["Ala"] });
    // The rejected round-1 image stays stored (and savable) although round 2 failed.
    expect(stored.map((image) => image.bytes)).toEqual([new Uint8Array([7])]);
  });

  it("returns daily_limit with zero generate calls when the count is already at the limit", async () => {
    const { deps, rows, generateMock, start } = setup({ initialCount: DAILY_ATTEMPT_LIMIT });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toEqual({ ok: false, kind: "daily_limit", attempts: 0, totalCostUsd: null, failedCharacters: [] });
    expect(rows).toHaveLength(0);
    expect(generateMock).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("returns daily_limit with exactly one generate call when the count reaches the limit after round 1", async () => {
    const { deps, rows, generateMock } = setup({
      initialCount: DAILY_ATTEMPT_LIMIT - 1,
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: false, kind: "daily_limit", attempts: 1 });
    expect(result.totalCostUsd).toBeCloseTo(0.05);
    expect(rows.map((row) => row.status)).toEqual(["rejected"]);
    expect(generateMock).toHaveBeenCalledTimes(1);
  });

  it("returns db_failed with zero generate calls when start fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, generateMock } = setup({ startFails: true, generate: [{ image: {} }] });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toEqual({ ok: false, kind: "db_failed", attempts: 0, totalCostUsd: null, failedCharacters: [] });
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("returns db_failed with zero generate calls when the count fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, generateMock, countSince } = setup({ generate: [{ image: {} }] });
    countSince.mockRejectedValueOnce(new Error("count failed"));

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: false, kind: "db_failed" });
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("does not change the outcome when finish fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, rows } = setup({
      finishFails: true,
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(result.totalCostUsd).toBeCloseTo(0.1);
    expect(rows.map((row) => row.status)).toEqual(["pending", "pending"]);
    expect(consoleError).toHaveBeenCalledTimes(2);
  });

  it("returns a null total cost when every cost is null", async () => {
    const { deps, rows } = setup({
      generate: [{ image: { costUsd: null } }, { image: { costUsd: null } }],
      judge: [
        { accept: false, costUsd: null },
        { accept: true, costUsd: null },
      ],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 2, totalCostUsd: null });
    expect(rows.map((row) => row.finish?.costUsd)).toEqual([null, null]);
  });

  it("sums only the known costs when some are null", async () => {
    const { deps } = setup({
      generate: [{ image: { costUsd: null } }, { image: { costUsd: 0.04 } }],
      judge: [
        { accept: false, costUsd: 0.01 },
        { accept: true, costUsd: null },
      ],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result.totalCostUsd).toBeCloseTo(0.05);
  });
});

describe("runVerifiedGeneration with several characters", () => {
  it("generates once with every reference, judges each character and accepts when all are accepted", async () => {
    const { deps, rows, generateMock, judgeMock } = setup({
      generate: [{ image: {} }],
      judge: [{ accept: true }, { accept: true, costUsd: 0.02 }],
    });

    const result = await runVerifiedGeneration(deps, TWO);

    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(result.totalCostUsd).toBeCloseTo(0.07);
    expect(generateMock).toHaveBeenCalledTimes(1);
    expect(generateMock).toHaveBeenCalledWith([ALA, BOB], TWO.scenePrompt);
    expect(judgeMock).toHaveBeenCalledTimes(2);
    expect(judgeMock).toHaveBeenNthCalledWith(1, ALA, expect.objectContaining({ mediaType: "image/png" }), 1);
    expect(judgeMock).toHaveBeenNthCalledWith(2, BOB, expect.objectContaining({ mediaType: "image/png" }), 1);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.finish).toMatchObject({
      status: "accepted",
      judgeModel: "test/judge",
      reasons: [],
      characterResults: [
        { name: "Ala", accepted: true, reasons: [] },
        { name: "Bob", accepted: true, reasons: [] },
      ],
    });
    expect(rows[0]?.finish?.costUsd).toBeCloseTo(0.07);
  });

  it("returns no_matching_result with failedCharacters when one character is rejected in every round", async () => {
    const { deps, rows, generateMock, judgeMock } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: true }, { accept: false }, { accept: true }, { accept: false }],
    });

    const result = await runVerifiedGeneration(deps, TWO);

    expect(result).toMatchObject({ ok: false, kind: "no_matching_result", attempts: 2, failedCharacters: ["Bob"] });
    expect(result.totalCostUsd).toBeCloseTo(0.12);
    expect(generateMock).toHaveBeenCalledTimes(2);
    expect(judgeMock).toHaveBeenCalledTimes(4);
    expect(rows.map((row) => row.status)).toEqual(["rejected", "rejected"]);
    for (const row of rows) {
      expect(row.finish?.characterResults).toEqual([
        { name: "Ala", accepted: true, reasons: [] },
        { name: "Bob", accepted: false, reasons: ["outfit: outfit evidence"] },
      ]);
      expect(row.finish?.reasons).toEqual(["Bob: outfit: outfit evidence"]);
    }
  });

  it("reports the characters rejected in the last rejected round", async () => {
    const { deps } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: true }, { accept: true }, { accept: false }],
    });

    const result = await runVerifiedGeneration(deps, TWO);

    expect(result).toMatchObject({ ok: false, kind: "no_matching_result", attempts: 2, failedCharacters: ["Bob"] });
  });

  it("makes proportions critical: a proportions mismatch alone rejects that character", async () => {
    const { deps, rows } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: false, mismatch: "proportions" }, { accept: true }, { accept: true }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, TWO);

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(rows[0]?.finish).toMatchObject({
      status: "rejected",
      characterResults: [
        { name: "Ala", accepted: false, reasons: ["proportions: proportions evidence"] },
        { name: "Bob", accepted: true, reasons: [] },
      ],
    });
  });

  it("fails the round when one judge times out, counting the judge that returned", async () => {
    const { deps, rows } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: true, costUsd: 0.02 }, { error: "timeout" }, { accept: true }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, TWO);

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(rows.map((row) => row.status)).toEqual(["failed", "accepted"]);
    expect(rows[0]?.finish).toMatchObject({
      status: "failed",
      errorKind: "timeout",
      judgeModel: JUDGE_MODEL,
      characterResults: [{ name: "Ala", accepted: true, reasons: [] }],
    });
    expect(rows[0]?.finish?.costUsd).toBeCloseTo(0.06);
    expect(result.totalCostUsd).toBeCloseTo(0.06 + 0.06);
  });

  it("aborts the request when one judge hits a fatal error while the other succeeds", async () => {
    const { deps, rows, generateMock } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: true }, { error: "rate_limit" }],
    });

    const error = await runVerifiedGeneration(deps, TWO).catch((caught: unknown) => caught);

    expect((error as AiProviderError).kind).toBe("rate_limit");
    expect((error as AiProviderError).totalCostUsd).toBeCloseTo(0.05);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.finish).toMatchObject({ status: "failed", errorKind: "rate_limit" });
    expect(generateMock).toHaveBeenCalledTimes(1);
  });
});

describe("runVerifiedGeneration onRound", () => {
  it("reports a start and a result per round, in order", async () => {
    const events: RoundEvent[] = [];
    const { deps } = setup({
      generate: [{ image: {} }, { error: "timeout" }],
      judge: [{ accept: true }, { accept: false }],
    });

    const result = await runVerifiedGeneration(deps, { ...TWO, onRound: (event) => events.push(event) });

    expect(result).toMatchObject({ ok: false, kind: "no_matching_result", attempts: 2 });
    expect(events).toEqual([
      { type: "round_started", attempt: 1 },
      {
        type: "round_result",
        attempt: 1,
        attemptId: "attempt-1",
        status: "rejected",
        characters: [
          { name: "Ala", accepted: true, reasons: [] },
          { name: "Bob", accepted: false, reasons: ["outfit: outfit evidence"] },
        ],
        imageUrl: "https://images.test/attempt-1",
      },
      { type: "round_started", attempt: 2 },
      {
        type: "round_result",
        attempt: 2,
        attemptId: "attempt-2",
        status: "failed",
        characters: [],
        imageUrl: null,
        errorKind: "timeout",
      },
    ]);
  });

  it("reports an accepted round with every character and its image", async () => {
    const events: RoundEvent[] = [];
    const { deps } = setup({ generate: [{ image: {} }], judge: [{ accept: true }, { accept: true }] });

    await runVerifiedGeneration(deps, { ...TWO, onRound: (event) => events.push(event) });

    expect(events).toEqual([
      { type: "round_started", attempt: 1 },
      {
        type: "round_result",
        attempt: 1,
        attemptId: "attempt-1",
        status: "accepted",
        characters: [
          { name: "Ala", accepted: true, reasons: [] },
          { name: "Bob", accepted: true, reasons: [] },
        ],
        imageUrl: "https://images.test/attempt-1",
      },
    ]);
  });

  it("reports an unsupported image as a failed round", async () => {
    const events: RoundEvent[] = [];
    const { deps } = setup({
      generate: [{ image: { mediaType: "image/gif" } }, { image: {} }],
      judge: [{ accept: true }],
    });

    await runVerifiedGeneration(deps, { ...INPUT, onRound: (event) => events.push(event) });

    expect(events.slice(0, 2)).toEqual([
      { type: "round_started", attempt: 1 },
      {
        type: "round_result",
        attempt: 1,
        attemptId: "attempt-1",
        status: "failed",
        characters: [],
        imageUrl: null,
        errorKind: "unsupported_image",
      },
    ]);
  });

  it("does not let a throwing callback break the loop", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onRound = vi.fn<(event: RoundEvent) => void>(() => {
      throw new Error("listener failed");
    });
    const { deps, rows } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, { ...INPUT, onRound });

    expect(result).toMatchObject({ ok: true, attempts: 2 });
    expect(rows.map((row) => row.status)).toEqual(["rejected", "accepted"]);
    expect(onRound).toHaveBeenCalledTimes(4);
    expect(consoleError).toHaveBeenCalledWith(
      "[scenes] Round listener failed",
      expect.objectContaining({ message: "listener failed" }),
    );
  });
});

describe("runVerifiedGeneration abort", () => {
  it("starts no round when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { deps, rows, generateMock, countSince } = setup({ generate: [{ image: {} }] });

    const error = await runVerifiedGeneration(deps, { ...INPUT, signal: controller.signal }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AiProviderError);
    expect(error).toMatchObject({ kind: "aborted", attempts: 0, totalCostUsd: null });
    expect(rows).toHaveLength(0);
    expect(countSince).not.toHaveBeenCalled();
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("starts no round 2 when the signal is aborted during round 1", async () => {
    const controller = new AbortController();
    const { deps, rows, generateMock, judgeMock } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: true }],
    });
    judgeMock.mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve(judgeResult(false));
    });

    const error = await runVerifiedGeneration(deps, { ...INPUT, signal: controller.signal }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ kind: "aborted", attempts: 1 });
    expect((error as AiProviderError).totalCostUsd).toBeCloseTo(0.05);
    expect(generateMock).toHaveBeenCalledTimes(1);
    expect(rows.map((row) => row.status)).toEqual(["rejected"]);
  });

  it("finishes an interrupted round as failed/aborted and starts no further round", async () => {
    const controller = new AbortController();
    const { deps, rows, generateMock } = setup({ generate: [{ image: {} }, { image: {} }] });
    generateMock.mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new AiProviderError("aborted", "OpenRouter request was aborted by the caller"));
    });

    const error = await runVerifiedGeneration(deps, { ...TWO, signal: controller.signal }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ kind: "aborted", attempts: 1, totalCostUsd: null });
    expect(generateMock).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.finish).toMatchObject({ status: "failed", errorKind: "aborted" });
  });

  it("records aborted (not the judge's error) when a judge fails because of the abort", async () => {
    const controller = new AbortController();
    const { deps, rows, judgeMock } = setup({
      generate: [{ image: {} }, { image: {} }],
      judge: [{ accept: true }],
    });
    judgeMock.mockImplementationOnce(() => Promise.resolve(judgeResult(true)));
    judgeMock.mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new AiProviderError("timeout", "judge timeout"));
    });

    const error = await runVerifiedGeneration(deps, { ...TWO, signal: controller.signal }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ kind: "aborted", attempts: 1 });
    expect(rows[0]?.finish).toMatchObject({
      status: "failed",
      errorKind: "aborted",
      characterResults: [{ name: "Ala", accepted: true, reasons: [] }],
    });
  });
});
