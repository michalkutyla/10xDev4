// Unit tests for the judge-verified generation loop. In-memory fakes only: no Supabase and no OpenRouter.

import { afterEach, describe, expect, it, vi } from "vitest";

import { DAILY_ATTEMPT_LIMIT } from "../src/lib/scenes-constants";
import { JUDGE_FEATURES, JUDGE_MODEL } from "../src/lib/services/ai/judge";
import { AiProviderError, type AiErrorKind } from "../src/lib/services/ai/openrouter";
import {
  runVerifiedGeneration,
  type AttemptFinish,
  type AttemptStore,
  type VerifiedGenerationDeps,
} from "../src/lib/services/sceneAttempts";
import type { FeatureCheck, GeneratedImage, JudgeFeature, JudgeResult } from "../src/types";

const REFERENCE = { bytes: new Uint8Array([1, 2, 3]), mediaType: "image/png" };
const INPUT = {
  requestId: "11111111-1111-4111-8111-111111111111",
  reference: REFERENCE,
  scenePrompt: "at the beach",
  generatorModel: "test/generator",
};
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
type JudgeStep = { accept: boolean; costUsd?: number | null } | { error: AiErrorKind };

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

function judgeResult(accept: boolean, costUsd: number | null = 0.01): JudgeResult {
  const mismatch: JudgeFeature = "outfit";
  const checks: FeatureCheck[] = JUDGE_FEATURES.map((feature) => ({
    feature,
    result: !accept && feature === mismatch ? "mismatch" : "match",
    evidence: `${feature} evidence`,
  }));
  return { checks, summary: "summary", costUsd, model: "test/judge", durationMs: 5 };
}

/** Builds fakes that replay the given steps in order; the count starts at `initialCount` and grows with each insert. */
function setup({
  generate = [],
  judge = [],
  initialCount = 0,
  startFails = false,
  finishFails = false,
}: {
  generate?: GenerateStep[];
  judge?: JudgeStep[];
  initialCount?: number;
  startFails?: boolean;
  finishFails?: boolean;
}) {
  const rows: AttemptRow[] = [];
  const countCalls: Date[] = [];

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
    return Promise.resolve(judgeResult(step.accept, step.costUsd));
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

  const deps: VerifiedGenerationDeps = {
    generate: generateMock,
    judge: judgeMock,
    attempts: { countSince, start, finish },
    now: () => NOW,
  };
  return { deps, rows, countCalls, generateMock, judgeMock, countSince, start };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runVerifiedGeneration", () => {
  it("accepts on round 1 with one accepted row", async () => {
    const { deps, rows, countCalls } = setup({ generate: [{ image: {} }], judge: [{ accept: true }] });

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
    expect(rows[0]?.finish).toMatchObject({ judgeModel: "test/judge", reasons: [] });
    expect(rows[0]?.finish?.costUsd).toBeCloseTo(0.05);
    expect(countCalls[0]?.toISOString()).toBe("2026-10-10T12:00:00.000Z");
  });

  it("rejects twice, then accepts on round 3 and sums the cost", async () => {
    const { deps, rows } = setup({
      generate: [{ image: {} }, { image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: false }, { accept: true }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: true, attempts: 3 });
    expect(result.totalCostUsd).toBeCloseTo(0.15);
    expect(rows.map((row) => row.status)).toEqual(["rejected", "rejected", "accepted"]);
    expect(rows.map((row) => row.attemptNumber)).toEqual([1, 2, 3]);
    expect(rows[0]?.finish?.reasons).toEqual(["outfit: outfit evidence"]);
  });

  it("returns no_matching_result after 3 rejects", async () => {
    const { deps, rows } = setup({
      generate: [{ image: {} }, { image: {} }, { image: {} }],
      judge: [{ accept: false }, { accept: false }, { accept: false }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: false, kind: "no_matching_result", attempts: 3 });
    expect(result.totalCostUsd).toBeCloseTo(0.15);
    expect(rows.map((row) => row.status)).toEqual(["rejected", "rejected", "rejected"]);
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

  it("rethrows the timeout after 3 generator timeouts", async () => {
    const { deps, rows, generateMock } = setup({
      generate: [{ error: "timeout" }, { error: "timeout" }, { error: "timeout" }],
    });

    const error = await runVerifiedGeneration(deps, INPUT).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).kind).toBe("timeout");
    expect(error).toMatchObject({ attempts: 3, totalCostUsd: null });
    expect(rows.map((row) => row.status)).toEqual(["failed", "failed", "failed"]);
    expect(generateMock).toHaveBeenCalledTimes(3);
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
    const { deps, rows, judgeMock } = setup({ generate: [{ error: "upstream" }, gif, gif] });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: false, kind: "unsupported_image", attempts: 3 });
    expect(rows.map((row) => row.finish?.errorKind)).toEqual(["upstream", "unsupported_image", "unsupported_image"]);
    expect(judgeMock).not.toHaveBeenCalled();
  });

  it("prefers no_matching_result over later provider failures when any round was rejected", async () => {
    const { deps } = setup({
      generate: [{ image: {} }, { error: "timeout" }, { error: "upstream" }],
      judge: [{ accept: false }],
    });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toMatchObject({ ok: false, kind: "no_matching_result", attempts: 3 });
  });

  it("returns daily_limit with zero generate calls when the count is already at the limit", async () => {
    const { deps, rows, generateMock, start } = setup({ initialCount: DAILY_ATTEMPT_LIMIT });

    const result = await runVerifiedGeneration(deps, INPUT);

    expect(result).toEqual({ ok: false, kind: "daily_limit", attempts: 0, totalCostUsd: null });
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

    expect(result).toEqual({ ok: false, kind: "db_failed", attempts: 0, totalCostUsd: null });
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
