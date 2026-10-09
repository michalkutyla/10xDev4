// Unit tests for the pure scene helpers. No Supabase and no OpenRouter.

import { describe, expect, it } from "vitest";

import { escapeLikePattern, extensionForMediaType } from "../src/lib/services/scenes";

describe("escapeLikePattern", () => {
  it("escapes %, _ and backslash", () => {
    expect(escapeLikePattern("100%")).toBe("100\\%");
    expect(escapeLikePattern("B_rt")).toBe("B\\_rt");
    expect(escapeLikePattern("a\\b")).toBe("a\\\\b");
    expect(escapeLikePattern("%_\\")).toBe("\\%\\_\\\\");
  });

  it("leaves other characters untouched, including non-ASCII", () => {
    expect(escapeLikePattern("Bartek")).toBe("Bartek");
    expect(escapeLikePattern("Zażółć gęślą jaźń")).toBe("Zażółć gęślą jaźń");
    expect(escapeLikePattern("Mr. O'Neil (2) 🐱")).toBe("Mr. O'Neil (2) 🐱");
    expect(escapeLikePattern("")).toBe("");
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
