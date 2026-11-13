// Unit tests for the OpenRouter-backed AI services. No network and no `.env` keys: `fetch` is stubbed.

import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { generateScene, MAX_SCENE_CHARACTERS } from "../src/lib/services/ai/imageGenerator";
import {
  computeSceneVerdict,
  computeVerdict,
  JUDGE_FEATURES,
  judgeScene,
  judgeSceneCombined,
  judgeScenePerCharacter,
} from "../src/lib/services/ai/judge";
import { AiProviderError, openRouterRequest } from "../src/lib/services/ai/openrouter";
import type { CharacterJudgement, FeatureCheck, JudgeFeature, NamedReference } from "../src/types";

const API_KEY = "test-key";
const REFERENCE = { bytes: new Uint8Array([1, 2, 3, 4]), mediaType: "image/png" };
const REFERENCE_DATA_URL = "data:image/png;base64,AQIDBA==";
const CANDIDATE = { bytes: new Uint8Array([5, 6, 7]), mediaType: "image/webp" };
const CANDIDATE_DATA_URL = "data:image/webp;base64,BQYH";
const REFERENCES = [{ name: "Leon", image: REFERENCE }];

// Bodies captured from the single-reference services before the multi-reference change; see the file's _comment.
const SINGLE_REFERENCE_BODIES = JSON.parse(
  readFileSync(new URL("./support/single-reference-bodies.json", import.meta.url), "utf8"),
) as Record<"generateGptImage" | "generateGemini" | "judge", unknown>;

/** `count` references with distinct names and bytes; reference k has bytes [k] (base64 of a single byte). */
function namedReferences(count: number): NamedReference[] {
  return Array.from({ length: count }, (_, index) => ({
    name: `Char${index + 1}`,
    image: { bytes: new Uint8Array([index + 1]), mediaType: "image/png" },
  }));
}

function dataUrlOf(reference: NamedReference): string {
  return `data:${reference.image.mediaType};base64,${Buffer.from(reference.image.bytes).toString("base64")}`;
}

function rawBody(fetchMock: ReturnType<typeof stubFetch>, call = 0): string {
  return fetchMock.mock.calls[call]?.[1]?.body as string;
}

interface ChatBody {
  model: string;
  messages: { content: { type: string; image_url?: { url: string }; text?: string }[] }[];
  response_format: { json_schema: { schema: { properties: { characters: { required: string[] } } } } };
}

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
      references: REFERENCES,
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
      references: REFERENCES,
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
      references: REFERENCES,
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

    const image = await generateScene({ references: REFERENCES, scenePrompt: "x", apiKey: API_KEY });

    expect(image.costUsd).toBe(0.05);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://openrouter.ai/api/v1/generation?id=gen-123");
  });

  it("reports a null cost when neither usage.cost nor a generation lookup is available", async () => {
    stubFetch(jsonResponse({ id: "gen-123", data: [{ b64_json: "AQID" }] }), jsonResponse({ error: {} }, 404));

    const image = await generateScene({ references: REFERENCES, scenePrompt: "x", apiKey: API_KEY });

    expect(image.costUsd).toBeNull();
  });

  it.each([
    ["openai/gpt-image-2.5-flare", "generateGptImage"],
    ["google/gemini-3.1-flash-image", "generateGemini"],
  ] as const)("sends a byte-identical single-reference body for %s", async (model, snapshot) => {
    const fetchMock = stubFetch(jsonResponse({ data: [{ b64_json: "AQID" }], usage: { cost: 0.01 } }));

    await generateScene({ references: REFERENCES, scenePrompt: "at the beach", model, apiKey: API_KEY });

    expect(rawBody(fetchMock)).toBe(JSON.stringify(SINGLE_REFERENCE_BODIES[snapshot]));
  });

  it("sends one input_reference per character, in order, and names every image in the prompt", async () => {
    const fetchMock = stubFetch(jsonResponse({ data: [{ b64_json: "AQID" }], usage: { cost: 0.01 } }));
    const references = namedReferences(3);

    await generateScene({ references, scenePrompt: "at the beach", apiKey: API_KEY });

    const body = requestBody(fetchMock) as { prompt: string; input_references: unknown[] };
    expect(body.input_references).toEqual(
      references.map((reference) => ({ type: "image_url", image_url: { url: dataUrlOf(reference) } })),
    );
    expect(body.prompt).toContain("Image 1 is Char1, Image 2 is Char2, Image 3 is Char3");
    expect(body.prompt).toContain("all 3 characters");
    expect(body.prompt).toMatch(/Scene: at the beach$/);
  });

  it.each([0, MAX_SCENE_CHARACTERS + 1])(
    "throws a RangeError for %i references without calling fetch",
    async (count) => {
      const fetchMock = stubFetch();

      await expect(
        generateScene({ references: namedReferences(count), scenePrompt: "x", apiKey: API_KEY }),
      ).rejects.toBeInstanceOf(RangeError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("rejects a response without image data as bad_response", async () => {
    stubFetch(jsonResponse({ data: [], usage: { cost: 0 } }));

    await expect(generateScene({ references: REFERENCES, scenePrompt: "x", apiKey: API_KEY })).rejects.toMatchObject({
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

  it.each([
    ["no target", undefined],
    ["a one-character target", { name: "Leon", characterCount: 1 }],
  ])("sends a byte-identical body with %s", async (_label, target) => {
    const fetchMock = stubFetch(jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)));

    await judgeScene({ reference: REFERENCE, candidate: CANDIDATE, apiKey: API_KEY, target });

    expect(rawBody(fetchMock)).toBe(JSON.stringify(SINGLE_REFERENCE_BODIES.judge));
  });

  it("targets one named character of a multi-character scene, with the candidate as the last image", async () => {
    const fetchMock = stubFetch(jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)));

    await judgeScene({
      reference: REFERENCE,
      candidate: CANDIDATE,
      apiKey: API_KEY,
      target: { name: "Mia", characterCount: 3 },
    });

    const content = (requestBody(fetchMock) as unknown as ChatBody).messages[0]?.content ?? [];
    expect(content.map((part) => part.type)).toEqual(["image_url", "image_url", "text"]);
    expect(content[0]?.image_url?.url).toBe(REFERENCE_DATA_URL);
    expect(content[1]?.image_url?.url).toBe(CANDIDATE_DATA_URL);
    const text = content[2]?.text ?? "";
    expect(text).toContain('"Mia"');
    expect(text).toContain("up to 3 different characters");
    expect(text).toContain("second and last image above is Image 2 (CANDIDATE)");
    expect(text).toContain("judge only that character");
  });

  it("sends an explicit model and reports it", async () => {
    const fetchMock = stubFetch(jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)));

    const result = await judgeScene({
      reference: REFERENCE,
      candidate: CANDIDATE,
      apiKey: API_KEY,
      model: "anthropic/claude-sonnet-5.5",
    });

    expect((requestBody(fetchMock) as unknown as ChatBody).model).toBe("anthropic/claude-sonnet-5.5");
    expect(result.model).toBe("anthropic/claude-sonnet-5.5");
  });
});

function combinedContent(
  count: number,
  overrides: Partial<Record<number, Partial<Record<JudgeFeature, string>>>> = {},
) {
  return {
    characters: Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `character_${index + 1}`,
        Object.fromEntries(
          JUDGE_FEATURES.map((feature) => [
            feature,
            { result: overrides[index + 1]?.[feature] ?? "match", evidence: `c${index + 1} ${feature}` },
          ]),
        ),
      ]),
    ),
    summary: "All characters present.",
  };
}

describe("judgeSceneCombined", () => {
  it("sends every reference in order, the candidate last, and a character_1..N schema", async () => {
    const fetchMock = stubFetch(jsonResponse(judgeCompletion(combinedContent(3))));
    const references = namedReferences(3);

    await judgeSceneCombined({ references, candidate: CANDIDATE, apiKey: API_KEY });

    const body = requestBody(fetchMock) as unknown as ChatBody;
    expect(body.model).toBe("anthropic/claude-haiku-4.5");
    const content = body.messages[0]?.content ?? [];
    expect(content.map((part) => part.type)).toEqual(["image_url", "image_url", "image_url", "image_url", "text"]);
    expect(content.slice(0, 3).map((part) => part.image_url?.url)).toEqual(references.map(dataUrlOf));
    expect(content[3]?.image_url?.url).toBe(CANDIDATE_DATA_URL);
    const text = content[4]?.text ?? "";
    expect(text).toContain('Image 1 (REFERENCE) shows "Char1"; report it as character_1');
    expect(text).toContain('Image 3 (REFERENCE) shows "Char3"; report it as character_3');
    expect(text).toContain("The last image above is Image 4 (CANDIDATE)");
    expect(body.response_format.json_schema.schema.properties.characters.required).toEqual([
      "character_1",
      "character_2",
      "character_3",
    ]);
  });

  it("maps character_k back to the k-th name with its verdict", async () => {
    stubFetch(jsonResponse(judgeCompletion(combinedContent(2, { 2: { hair: "mismatch" } }))));

    const result = await judgeSceneCombined({ references: namedReferences(2), candidate: CANDIDATE, apiKey: API_KEY });

    expect(result).toMatchObject({ design: "combined", costUsd: 0.0041, summary: "All characters present." });
    expect(result.characters.map((character) => character.name)).toEqual(["Char1", "Char2"]);
    expect(result.characters[0]?.checks.map((check) => check.feature)).toEqual([...JUDGE_FEATURES]);
    expect(result.characters[0]?.checks[0]).toEqual({ feature: "hair", result: "match", evidence: "c1 hair" });
    expect(result.characters[0]?.verdict.accepted).toBe(true);
    expect(result.characters[1]?.verdict).toEqual({ accepted: false, reasons: ["hair: c2 hair"] });
  });

  it("rejects a response with a missing character key as bad_response", async () => {
    const content = combinedContent(3);
    const { character_3: _missing, ...characters } = content.characters;
    stubFetch(jsonResponse(judgeCompletion({ ...content, characters })));

    await expect(
      judgeSceneCombined({ references: namedReferences(3), candidate: CANDIDATE, apiKey: API_KEY }),
    ).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("sends an explicit model", async () => {
    const fetchMock = stubFetch(jsonResponse(judgeCompletion(combinedContent(2))));

    const result = await judgeSceneCombined({
      references: namedReferences(2),
      candidate: CANDIDATE,
      apiKey: API_KEY,
      model: "anthropic/claude-sonnet-5.5",
    });

    expect((requestBody(fetchMock) as unknown as ChatBody).model).toBe("anthropic/claude-sonnet-5.5");
    expect(result.model).toBe("anthropic/claude-sonnet-5.5");
  });
});

describe("judgeScenePerCharacter", () => {
  it("runs one targeted call per character in parallel and sums the costs", async () => {
    const references = namedReferences(3);
    const pending: ((response: Response) => void)[] = [];
    const fetchMock = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          pending.push(resolve);
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const judged = judgeScenePerCharacter({
      references,
      candidate: CANDIDATE,
      apiKey: API_KEY,
      model: "anthropic/claude-sonnet-5.5",
    });
    // All N requests are in flight before any of them has answered.
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
    for (const resolve of pending) resolve(jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)));
    const result = await judged;

    references.forEach((reference, call) => {
      const body = requestBody(fetchMock, call) as unknown as ChatBody;
      expect(body.model).toBe("anthropic/claude-sonnet-5.5");
      const content = body.messages[0]?.content ?? [];
      expect(content[0]?.image_url?.url).toBe(dataUrlOf(reference));
      expect(content[1]?.image_url?.url).toBe(CANDIDATE_DATA_URL);
      expect(content[2]?.text).toContain(`"${reference.name}"`);
      expect(content[2]?.text).toContain("up to 3 different characters");
    });
    expect(result.design).toBe("per_character");
    expect(result.model).toBe("anthropic/claude-sonnet-5.5");
    expect(result.characters.map((character) => character.name)).toEqual(["Char1", "Char2", "Char3"]);
    expect(result.costUsd).toBeCloseTo(3 * 0.0041);
  });

  it("reports a null total when any call has no cost", async () => {
    const noCost = { ...judgeCompletion(VALID_JUDGE_CONTENT), id: undefined, usage: {} };
    stubFetch(
      jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)),
      jsonResponse(noCost),
      jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)),
    );

    const result = await judgeScenePerCharacter({
      references: namedReferences(3),
      candidate: CANDIDATE,
      apiKey: API_KEY,
    });

    expect(result.costUsd).toBeNull();
  });

  it("sends the single-reference body unchanged for one character", async () => {
    const fetchMock = stubFetch(jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)));

    await judgeScenePerCharacter({ references: REFERENCES, candidate: CANDIDATE, apiKey: API_KEY });

    expect(rawBody(fetchMock)).toBe(JSON.stringify(SINGLE_REFERENCE_BODIES.judge));
  });
});

describe("computeSceneVerdict", () => {
  function judgement(name: string, overrides: Partial<Record<JudgeFeature, FeatureCheck["result"]>> = {}) {
    const featureChecks = checks(overrides);
    return { name, checks: featureChecks, verdict: computeVerdict(featureChecks) } satisfies CharacterJudgement;
  }

  it("accepts when every character is accepted", () => {
    expect(computeSceneVerdict([judgement("Leon"), judgement("Mia")])).toEqual({
      accepted: true,
      failedCharacters: [],
    });
  });

  it("rejects when one character fails and lists only that name", () => {
    expect(computeSceneVerdict([judgement("Leon"), judgement("Mia", { outfit: "mismatch" }), judgement("Bo")])).toEqual(
      { accepted: false, failedCharacters: ["Mia"] },
    );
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
