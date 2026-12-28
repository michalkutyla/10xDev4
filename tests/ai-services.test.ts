// Unit tests for the OpenRouter-backed AI services. No network and no `.env` keys: `fetch` is stubbed.

import { afterEach, describe, expect, it, vi } from "vitest";

import { generateScene, MAX_SCENE_CHARACTERS } from "../src/lib/services/ai/imageGenerator";
import { combineSceneVerdict, computeVerdict, JUDGE_FEATURES, judgeScene } from "../src/lib/services/ai/judge";
import { AiProviderError, openRouterRequest } from "../src/lib/services/ai/openrouter";
import type { FeatureCheck, JudgeFeature } from "../src/types";

const API_KEY = "test-key";
const REFERENCE = { bytes: new Uint8Array([1, 2, 3, 4]), mediaType: "image/png" };
const REFERENCE_DATA_URL = "data:image/png;base64,AQIDBA==";
const CANDIDATE = { bytes: new Uint8Array([5, 6, 7]), mediaType: "image/webp" };
const CANDIDATE_DATA_URL = "data:image/webp;base64,BQYH";
const SINGLE = [{ name: "Ala", image: REFERENCE }];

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

  it("still accepts a lone proportions mismatch without the multi-character option", () => {
    expect(computeVerdict(checks({ proportions: "mismatch" })).accepted).toBe(true);
    expect(computeVerdict(checks({ proportions: "mismatch" }), {}).accepted).toBe(true);
  });

  it("rejects a lone proportions mismatch in multi-character mode", () => {
    const verdict = computeVerdict(checks({ proportions: "mismatch" }), { multiCharacter: true });
    expect(verdict.accepted).toBe(false);
    expect(verdict.reasons).toEqual(["proportions: proportions evidence"]);
  });

  it("keeps the other rules in multi-character mode", () => {
    expect(computeVerdict(checks(), { multiCharacter: true })).toEqual({ accepted: true, reasons: [] });
    expect(computeVerdict(checks({ eyes: "mismatch" }), { multiCharacter: true }).accepted).toBe(true);
    expect(computeVerdict(checks({ eyes: "mismatch", skin: "mismatch" }), { multiCharacter: true }).accepted).toBe(
      false,
    );
    expect(computeVerdict(checks({ outfit: "mismatch" }), { multiCharacter: true }).accepted).toBe(false);
  });
});

describe("generateScene", () => {
  it("sends the reference as a data URL with Gemini's resolution option", async () => {
    const fetchMock = stubFetch(
      jsonResponse({ data: [{ b64_json: "AQID", media_type: "image/png" }], usage: { cost: 0.067 } }),
    );

    await generateScene({
      references: SINGLE,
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
      references: SINGLE,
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
      references: SINGLE,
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

    const image = await generateScene({ references: SINGLE, scenePrompt: "x", apiKey: API_KEY });

    expect(image.costUsd).toBe(0.05);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("https://openrouter.ai/api/v1/generation?id=gen-123");
  });

  it("reports a null cost when neither usage.cost nor a generation lookup is available", async () => {
    stubFetch(jsonResponse({ id: "gen-123", data: [{ b64_json: "AQID" }] }), jsonResponse({ error: {} }, 404));

    const image = await generateScene({ references: SINGLE, scenePrompt: "x", apiKey: API_KEY });

    expect(image.costUsd).toBeNull();
  });

  it("rejects a response without image data as bad_response", async () => {
    stubFetch(jsonResponse({ data: [], usage: { cost: 0 } }));

    await expect(generateScene({ references: SINGLE, scenePrompt: "x", apiKey: API_KEY })).rejects.toMatchObject({
      kind: "bad_response",
    });
  });
  it("keeps the single-reference prompt exactly as before", async () => {
    const fetchMock = stubFetch(jsonResponse({ data: [{ b64_json: "AQID" }], usage: { cost: 0.013 } }));

    await generateScene({ references: SINGLE, scenePrompt: "in the kitchen", apiKey: API_KEY });

    expect(requestBody(fetchMock)).toEqual({
      model: "openai/gpt-image-2.5-flare",
      prompt:
        "Draw the exact character shown in the reference image in the scene described below. " +
        "Keep the character's appearance identical to the reference: same hair, face, eyes, skin, outfit, " +
        "accessories and body proportions. Use a simple hand-drawn diary-comic doodle style: black ink lines on " +
        "white paper, no colour fills and no shading. " +
        "Scene: in the kitchen",
      input_references: [{ type: "image_url", image_url: { url: REFERENCE_DATA_URL } }],
      aspect_ratio: "1:1",
      quality: "medium",
    });
  });

  it("sends several references in order and names them in the prompt", async () => {
    const fetchMock = stubFetch(jsonResponse({ data: [{ b64_json: "AQID" }], usage: { cost: 0.03 } }));

    await generateScene({
      references: [
        { name: "A", image: REFERENCE },
        { name: "B", image: CANDIDATE },
        { name: "C", image: { bytes: new Uint8Array([9]), mediaType: "image/jpeg" } },
      ],
      scenePrompt: "at the zoo",
      apiKey: API_KEY,
    });

    const body = requestBody(fetchMock);
    expect(body.input_references).toEqual([
      { type: "image_url", image_url: { url: REFERENCE_DATA_URL } },
      { type: "image_url", image_url: { url: CANDIDATE_DATA_URL } },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,CQ==" } },
    ]);
    const prompt = body.prompt as string;
    expect(prompt).toContain("Image 1 is A, Image 2 is B, Image 3 is C");
    expect(prompt).toContain("identical");
    expect(prompt).toContain("doodle style");
    expect(prompt.indexOf("Image 3 is C")).toBeLessThan(prompt.indexOf("Scene: at the zoo"));
    expect(prompt.endsWith("Scene: at the zoo")).toBe(true);
    // S-06: each character keeps their own reference's apparent age, size and footwear relative to the others.
    expect(prompt).toContain(
      "Each character keeps the apparent age, size and footwear of their own reference relative to the others",
    );
  });

  it("keeps the relative age/size sentence out of the single-reference prompt", async () => {
    const fetchMock = stubFetch(jsonResponse({ data: [{ b64_json: "AQID" }], usage: { cost: 0.013 } }));

    await generateScene({ references: SINGLE, scenePrompt: "x", apiKey: API_KEY });

    const prompt = requestBody(fetchMock).prompt as string;
    expect(prompt).not.toContain("apparent age");
    expect(prompt).not.toContain("footwear");
  });

  it.each([0, MAX_SCENE_CHARACTERS + 1])(
    "rejects %i references as invalid_request without a request",
    async (count) => {
      const fetchMock = stubFetch();
      const references = Array.from({ length: count }, (_, index) => ({ name: `C${index}`, image: REFERENCE }));

      const error: unknown = await generateScene({ references, scenePrompt: "x", apiKey: API_KEY }).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(AiProviderError);
      expect(error).toMatchObject({ kind: "invalid_request" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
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
    expect(body.model).toBe("anthropic/claude-sonnet-5.5");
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

  it("uses the multi-character instruction only when asked, keeping image order and schema", async () => {
    const fetchMock = stubFetch(
      jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)),
      jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)),
    );

    await judgeScene({ reference: REFERENCE, candidate: CANDIDATE, apiKey: API_KEY });
    await judgeScene({
      reference: REFERENCE,
      candidate: CANDIDATE,
      multiCharacter: { characterName: "Bob", otherCharacterCount: 2 },
      apiKey: API_KEY,
    });

    interface Body {
      messages: { content: { type: string; image_url?: { url: string }; text?: string }[] }[];
    }
    const single = requestBody(fetchMock, 0) as Body & Record<string, unknown>;
    const multi = requestBody(fetchMock, 1) as Body & Record<string, unknown>;

    const content = multi.messages[0]?.content ?? [];
    expect(content.map((part) => part.type)).toEqual(["image_url", "image_url", "text"]);
    expect(content[0]?.image_url?.url).toBe(REFERENCE_DATA_URL);
    expect(content[1]?.image_url?.url).toBe(CANDIDATE_DATA_URL);
    const text = content[2]?.text ?? "";
    expect(text).toContain("Bob");
    expect(text).toContain("may show several characters");
    expect(text).toContain("2 other characters");
    expect(text).toContain("Evaluate ONLY that figure");
    expect(text).toMatch(/If no figure .* matches Bob, do not answer `match`/);
    expect(text).toMatch(/accessories: signature accessories WORN/);
    // S-06: the F-03 failure modes (child drawn adult-sized, features borrowed from another character, wrong shoes).
    expect(text).toContain("must keep the apparent age and build of Bob");
    expect(text).toContain("a child stays clearly child-sized next to the adults");
    expect(text).toContain("an adult stays adult-sized");
    expect(text).toMatch(/matches a different character in the scene but not Bob .* is a `mismatch`/);
    expect(text).toMatch(/Footwear is part of outfit/);
    expect(text).toMatch(/footwear that is hidden or cropped is not evidence/);
    // Occlusion: a character on or behind another must not be read as missing, mismatched or resized.
    expect(text).toContain("A figure that is partly hidden is still present");
    expect(text).toMatch(
      /hidden behind another character, or cropped out of the image, is `not_visible`, never a `mismatch`/,
    );
    expect(text).toContain("Never judge the figure by another character's body or clothes");
    expect(text).toMatch(/a child on an adult's shoulders, back or lap is higher up but no bigger/);

    // Only the instruction text differs; model, schema and everything else are shared.
    const { messages: _singleMessages, ...singleRest } = single;
    const { messages: _multiMessages, ...multiRest } = multi;
    expect(multiRest).toEqual(singleRest);
    expect(single.messages[0]?.content[2]?.text).not.toContain("several characters");
    expect(single.messages[0]?.content[2]?.text).not.toContain("apparent age");
    expect(single.messages[0]?.content[2]?.text).not.toContain("Footwear");
  });

  it("returns one check per feature in a fixed order, with summary and cost", async () => {
    stubFetch(jsonResponse(judgeCompletion(VALID_JUDGE_CONTENT)));

    const result = await judgeScene({ reference: REFERENCE, candidate: CANDIDATE, apiKey: API_KEY });

    expect(result.checks.map((check) => check.feature)).toEqual([...JUDGE_FEATURES]);
    expect(result.checks[0]).toEqual({ feature: "hair", result: "match", evidence: "same" });
    expect(result).toMatchObject({ summary: "Same character.", costUsd: 0.0041, model: "anthropic/claude-sonnet-5.5" });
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

  it("maps an abort of the caller's signal to aborted, not timeout", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();

    const pending = openRouterRequest("/images", {}, { apiKey: API_KEY, timeoutMs: 10_000, signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ kind: "aborted" });
  });

  it("still maps the timeout to timeout when a caller signal is passed", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason as Error);
          });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      openRouterRequest("/images", {}, { apiKey: API_KEY, timeoutMs: 10, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ kind: "timeout" });
  });

  it("maps a non-JSON 200 body to bad_response", async () => {
    stubFetch(new Response("<html>oops</html>", { status: 200 }));

    await expect(openRouterRequest("/images", {}, { apiKey: API_KEY, timeoutMs: 1000 })).rejects.toMatchObject({
      kind: "bad_response",
    });
  });
});

describe("combineSceneVerdict", () => {
  it("accepts only when every character is accepted", () => {
    expect(
      combineSceneVerdict([
        { name: "Ala", accepted: true, reasons: [] },
        { name: "Bob", accepted: true, reasons: [] },
      ]),
    ).toEqual({ accepted: true, failedCharacters: [], reasons: [] });
  });

  it("rejects when any character is rejected, naming it and prefixing its reasons", () => {
    expect(
      combineSceneVerdict([
        { name: "Ala", accepted: true, reasons: ["eyes: differ"] },
        { name: "Bob", accepted: false, reasons: ["outfit: differs"] },
        { name: "Cyd", accepted: false, reasons: ["hair: differs", "face: differs"] },
      ]),
    ).toEqual({
      accepted: false,
      failedCharacters: ["Bob", "Cyd"],
      reasons: ["Bob: outfit: differs", "Cyd: hair: differs", "Cyd: face: differs"],
    });
  });

  it("keeps a single character's reasons unprefixed", () => {
    expect(combineSceneVerdict([{ name: "Ala", accepted: false, reasons: ["outfit: differs"] }])).toEqual({
      accepted: false,
      failedCharacters: ["Ala"],
      reasons: ["outfit: differs"],
    });
  });

  it("never accepts an empty scene", () => {
    expect(combineSceneVerdict([]).accepted).toBe(false);
  });
});
