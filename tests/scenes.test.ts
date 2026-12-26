// Unit tests for the pure scene helpers. No Supabase and no OpenRouter.

import { describe, expect, it } from "vitest";

import { extensionForMediaType, generateSceneSchema, MAX_SCENE_CHARACTERS } from "../src/lib/services/scenes";

describe("generateSceneSchema", () => {
  const id = () => crypto.randomUUID();
  const parse = (characterIds: unknown) => generateSceneSchema.safeParse({ characterIds, scenePrompt: "at the beach" });

  it(`accepts 1 to ${MAX_SCENE_CHARACTERS} distinct uuids`, () => {
    expect(parse([id()]).success).toBe(true);
    expect(parse(Array.from({ length: MAX_SCENE_CHARACTERS }, id)).success).toBe(true);
  });

  it("rejects no ids, too many ids, duplicates and non-uuids on characterIds", () => {
    const duplicate = id();
    for (const characterIds of [
      [],
      Array.from({ length: MAX_SCENE_CHARACTERS + 1 }, id),
      [duplicate, duplicate],
      [duplicate, duplicate.toUpperCase()],
      ["not-a-uuid"],
      undefined,
      "not-an-array",
    ]) {
      const result = parse(characterIds);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path[0]).toBe("characterIds");
    }
  });
});

describe("extensionForMediaType", () => {
  it("maps the bucket's image types", () => {
    expect(extensionForMediaType("image/png")).toBe("png");
    expect(extensionForMediaType("image/jpeg")).toBe("jpg");
    expect(extensionForMediaType("image/webp")).toBe("webp");
  });

  it("ignores case and parameters", () => {
    expect(extensionForMediaType("IMAGE/PNG")).toBe("png");
    expect(extensionForMediaType("image/jpeg; charset=binary")).toBe("jpg");
  });

  it("rejects anything else", () => {
    expect(extensionForMediaType("image/gif")).toBeNull();
    expect(extensionForMediaType("image/svg+xml")).toBeNull();
    expect(extensionForMediaType("application/octet-stream")).toBeNull();
    expect(extensionForMediaType("")).toBeNull();
  });
});
