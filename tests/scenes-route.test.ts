// Route-level integration tests for `POST /api/scenes`: the real route, services and attempt store against LOCAL
// Supabase, with OpenRouter stubbed at the `fetch` edge (see `tests/support/route-harness.ts`).
// The positive control runs first and proves the harness really writes a row, a file and attempt rows, so later
// "no row / no file / zero calls" assertions cannot pass vacuously.

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  callScenesRoute,
  countScenes,
  createAccount,
  createCharacter,
  listAttempts,
  listSceneFiles,
  stubOpenRouter,
} from "./support/route-harness";

const CHARACTER_NAME = "Bartek";
const SCENE_PROMPT = "Bartek drinks coffee at the kitchen table";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/scenes (route integration)", () => {
  it("accepted on round 1 (positive control)", async () => {
    const account = await createAccount("accepted");
    await createCharacter(account, CHARACTER_NAME);
    const calls = stubOpenRouter({ generate: "image", judge: "accept" });

    const { status, body } = await callScenesRoute(account, {
      characterName: CHARACTER_NAME,
      scenePrompt: SCENE_PROMPT,
    });

    expect(status).toBe(200);
    const scene = body.scene as { id?: string; imageUrl?: string | null };
    expect(scene.id).toEqual(expect.any(String));
    expect(scene.imageUrl).toEqual(expect.any(String));
    expect(await countScenes(account)).toBe(1);
    expect(await listSceneFiles(account)).toEqual([`${String(scene.id)}.png`]);
    expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
    expect((await listAttempts(account)).map((attempt) => attempt.status)).toEqual(["accepted"]);
  });

  it("rejects an anonymous request with 401 and makes no provider call", async () => {
    const calls = stubOpenRouter();

    const { status, body } = await callScenesRoute(null, {
      characterName: CHARACTER_NAME,
      scenePrompt: SCENE_PROMPT,
    });

    expect(status).toBe(401);
    expect(body.error).toMatchObject({ kind: "unauthorized" });
    expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
  });
});
