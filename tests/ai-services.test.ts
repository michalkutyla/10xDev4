// Unit tests for the OpenRouter-backed AI services. No network and no `.env` keys: `fetch` is stubbed.

import { afterEach, describe, expect, it, vi } from "vitest";

import { generateScene } from "../src/lib/services/ai/imageGenerator";
import { computeVerdict, JUDGE_FEATURES, judgeScene } from "../src/lib/services/ai/judge";
import { AiProviderError, openRouterRequest } from "../src/lib/services/ai/openrouter";
import type { FeatureCheck, JudgeFeature } from "../src/types";

const API_KEY = "test-key";
const REFERENCE = { bytes: new Uint8Array([1, 2, 3, 4]), mediaType: "image/png" };
const REFERENCE_DATA_URL = "data:image/png;base64,AQIDBA==";
const CANDIDATE = { bytes: new Uint8Array([5, 6, 7]), mediaType: "image/webp" };
const CANDIDATE_DATA_URL = "data:image/webp;base64,BQYH";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function requestBody(fetchMock: ReturnType<typeof stubFetch>, call = 0): Record<string, unknown> {
  const init = fetchMock.mock.calls[call]?.[1];
  return JSON.parse(init?.body as string) as Record<string, unknown>;
}

function checks(overrides: Partial<Record<JudgeFeature, FeatureCheck["result"]>> = {}): FeatureCheck[] {
  return JUDGE_FEATURES.map((feature) => ({
    feature,
    result: overrides[feature] ?? "match",
    evidence: `${feature} evidence`,
  }));
}

function judgeCompletion(content: unknown, finishReason = "stop") {
  return {
    id: "gen-judge",
    choices: [
      {
        finish_reason: finishReason,
        message: { role: "assistant", content: typeof content === "string" ? content : JSON.stringify(content) },
      },
    ],
    usage: { cost: 0.0041 },
  };
}

const VALID_JUDGE_CONTENT = {
  checks: Object.fromEntries(JUDGE_FEATURES.map((feature) => [feature, { result: "match", evidence: "same" }])),
  summary: "Same character.",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("computeVerdict", () => {
  it("accepts when every feature matches", () => {
    expect(computeVerdict(checks())).toEqual({ accepted: true, reasons: [] });
  });

  it("rejects on a single critical mismatch and gives its evidence", () => {
    const verdict = computeVerdict(checks({ outfit: "mismatch" }));
    expect(verdict.accepted).toBe(false);
    expect(verdict.reasons).toEqual(["outfit: outfit evidence"]);
  });

  it("accepts a single minor mismatch", () => {
    const verdict = computeVerdict(checks({ eyes: "mismatch" }));
    expect(verdict.accepted).toBe(true);
    expect(verdict.reasons).toEqual(["eyes: eyes evidence"]);
  });

  it("rejects on two minor mismatches", () => {
    const verdict = computeVerdict(checks({ eyes: "mismatch", proportions: "mismatch" }));
    expect(verdict.accepted).toBe(false);
    expect(verdict.reasons).toEqual(["eyes: eyes evidence", "proportions: proportions evidence"]);
  });

  it("rejects when every critical feature is not visible", () => {
    const verdict = computeVerdict(
      checks({ hair: "not_visible", face: "not_visible", outfit: "not_visible", accessories: "not_visible" }),
    );
    expect(verdict.accepted).toBe(false);
    expect(verdict.reasons).toHaveLength(1);
  });

  it("accepts when only some critical features are not visible", () => {
    expect(computeVerdict(checks({ hair: "not_visible", accessories: "not_visible" })).accepted).toBe(true);
  });
});

describe("generateScene", () => {
  it("sends the reference as a data URL with Gemini's resolution option", async () => {
    const fetchMock = stubFetch(
      jsonResponse({ data: [{ b64_json: "AQID", media_type: "image/png" }], usage: { cost: 0.067 } }),
    );

    await generateScene({
      reference: REFERENCE,
      scenePrompt: "at the beach",
      model: "google/gemini-3.1-flash-image",
      apiKey: API_KEY,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://openrouter.ai/api/v1/images");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${API_KEY}`);
    const body = requestBody(fetchMock);
    expect(body).toMatchObject({
      model: "google/gemini-3.1-flash-image",
      input_references: [{ type: "image_url", image_url: { url: REFERENCE_DATA_URL } }],
      aspect_ratio: "1:1",
      resolution: "1K",
    });
    expect(body).not.toHaveProperty("quality");
    expect(body.prompt).toEqual(expect.stringContaining("at the beach"));
  });

  it("sends gpt-image's quality option", async () => {
    const fetchMock = stubFetch(jsonResponse({ data: [{ b64_json: "AQID" }], usage: { cost: 0.013 } }));

    await generateScene({
      reference: REFERENCE,
      scenePrompt: "in the kitchen",
      model: "openai/gpt-image-2.5-flare",
      apiKey: API_KEY,
    });

    const body = requestBody(fetchMock);
    expect(body).toMatchObject({
      model: "openai/gpt-image-2.5-flare",
      input_references: [{ type: "image_url", image_url: { url: REFERENCE_DATA_URL } }],
      quality: "medium",
    });
    expect(body).not.toHaveProperty("resolution");
  });

  it("parses b64_json, media_type and usage.cost", async () => {
    stubFetch(jsonResponse({ data: [{ b64_json: "AQIDBAU=", media_type: "image/jpeg" }], usage: { cost: 0.0672 } }));

    const image = await generateScene({
      reference: REFERENCE,
      scenePrompt: "x",
      model: "google/gemini-3.1-flash-image",
      apiKey: API_KEY,
    });

    expect(image).toMatchObject({
      mediaType: "image/jpeg",
      base64: "AQIDBAU=",
      costUsd: 0.0672,
      model: "google/gemini-3.1-flash-image",
    });
    expect(Array.from(image.bytes)).toEqual([1, 2, 3, 4, 5]);
    expect(image.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("falls back to the generation lookup when the response has no usage.cost", async () => {
    const fetchMock = stubFetch(
      jsonResponse({ id: "gen-123", data: [{ b64_json: "AQID", media_type: "image/png" }] }),
      jsonResponse({ data: { id: "gen-123", total_cost: 0.05 } }),
    );

    const image = await generateScene({ reference: REFERENCE, scenePrompt: "x", apiKey: API_KEY });

    expect(image.costUsd).toBe(0.05);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://openrouter.ai/api/v1/generation?id=gen-123");
  });

  it("reports a null cost when neither usage.cost nor a generation lookup is available", async () => {
    stubFetch(jsonResponse({ id: "gen-123", data: [{ b64_json: "AQID" }] }), jsonResponse({ error: {} }, 404));

    const image = await generateScene({ reference: REFERENCE, scenePrompt: "x", apiKey: API_KEY });

    expect(image.costUsd).toBeNull();
  });

  it("rejects a response without image data as bad_response", async () => {
    stubFetch(jsonResponse({ data: [], usage: { cost: 0 } }));

    await expect(generateScene({ reference: REFERENCE, scenePrompt: "x", apiKey: API_KEY })).rejects.toMatchObject({
      kind: "bad_response",
    });
  });
});

describe("judgeScene", () => {
  it("sends both images before the text and a strict json_schema response_format", async () => {
    const fetchMock = stubFetch(jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)));

    await judgeScene({ reference: REFERENCE, candidate: CANDIDATE, apiKey: API_KEY });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://openrouter.ai/api/v1/chat/completions");
    const body = requestBody(fetchMock) as {
      model: string;
      temperature: number;
      messages: { content: { type: string; image_url?: { url: string }; text?: string }[] }[];
      response_format: {
        type: string;
        json_schema: {
          strict: boolean;
          schema: { additionalProperties: boolean; properties: { checks: { required: string[] } } };
        };
      };
    };
    expect(body.model).toBe("anthropic/claude-haiku-4.5");
    expect(body.temperature).toBe(0);

    const content = body.messages[0]?.content ?? [];
    expect(content.map((part) => part.type)).toEqual(["image_url", "image_url", "text"]);
    expect(content[0]?.image_url?.url).toBe(REFERENCE_DATA_URL);
    expect(content[1]?.image_url?.url).toBe(CANDIDATE_DATA_URL);
    expect(content[2]?.text).toContain("Image 1 (REFERENCE)");
    expect(content[2]?.text).toContain("Image 2 (CANDIDATE)");
    // Held objects are scene props, not accessories (S-03: a held duck toy caused false rejects).
    expect(content[2]?.text).toMatch(/accessories: signature accessories WORN/);
    expect(content[2]?.text).toContain("ignore objects the character holds");

    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.additionalProperties).toBe(false);
    expect(body.response_format.json_schema.schema.properties.checks.required).toEqual([...JUDGE_FEATURES]);
  });

  it("returns one check per feature in a fixed order, with summary and cost", async () => {
    stubFetch(jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)));

    const result = await judgeScene({ reference: REFERENCE, candidate: CANDIDATE, apiKey: API_KEY });

    expect(result.checks.map((check) => check.feature)).toEqual([...JUDGE_FEATURES]);
    expect(result.checks[0]).toEqual({ feature: "hair", result: "match", evidence: "same" });
    expect(result).toMatchObject({ summary: "Same character.", costUsd: 0.0041, model: "anthropic/claude-haiku-4.5" });
  });

  it("rejects malformed JSON content as bad_response", async () => {
    stubFetch(jsonResponse(judgeCompletion("not json {")));

    await expect(judgeScene({ reference: REFERENCE, candidate: CANDIDATE, apiKey: API_KEY })).rejects.toMatchObject({
      kind: "bad_response",
    });
  });

  it("rejects a response with a missing feature as bad_response", async () => {
    const { hair: _hair, ...withoutHair } = VALID_JUDGE_CONTENT.checks;
    stubFetch(jsonResponse(judgeCompletion({ ...VALID_JUDGE_CONTENT, checks: withoutHair })));

    await expect(judgeScene({ reference: REFERENCE, candidate: CANDIDATE, apiKey: API_KEY })).rejects.toMatchObject({
      kind: "bad_response",
    });
  });

  it("maps a content_filter finish reason to content_filtered", async () => {
    stubFetch(jsonResponse(judgeCompletion("", "content_filter")));

    await expect(judgeScene({ reference: REFERENCE, candidate: CANDIDATE, apiKey: API_KEY })).rejects.toMatchObject({
      kind: "content_filtered",
    });
  });
});

describe("openRouterRequest error mapping", () => {
  it.each([
    [401, "auth"],
    [429, "rate_limit"],
    [500, "upstream"],
    [502, "upstream"],
    [503, "upstream"],
  ])("maps HTTP %i to %s", async (status, kind) => {
    stubFetch(jsonResponse({ error: { code: status, message: "nope" } }, status));

    const error: unknown = await openRouterRequest("/images", {}, { apiKey: API_KEY, timeoutMs: 1000 }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AiProviderError);
    expect(error).toMatchObject({ kind, status, message: "nope" });
  });

  it("maps an aborted (timed-out) request to timeout", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(openRouterRequest("/images", {}, { apiKey: API_KEY, timeoutMs: 10 })).rejects.toMatchObject({
      kind: "timeout",
    });
  });

  it("maps a non-JSON 200 body to bad_response", async () => {
    stubFetch(new Response("<html>oops</html>", { status: 200 }));

    await expect(openRouterRequest("/images", {}, { apiKey: API_KEY, timeoutMs: 1000 })).rejects.toMatchObject({
      kind: "bad_response",
    });
  });
});
