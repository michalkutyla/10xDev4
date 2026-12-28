// Route-level integration tests for `POST /api/scenes`: the real route, services and attempt store against LOCAL
// Supabase, with OpenRouter stubbed at the `fetch` edge (see `tests/support/route-harness.ts`).
// The positive control runs first and proves the harness really writes a row, a file and attempt rows, so later
// "no row / no file / zero calls" assertions cannot pass vacuously.

import type { User } from "@supabase/supabase-js";
import type { APIContext } from "astro";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DAILY_ATTEMPT_LIMIT, DAILY_ATTEMPT_WINDOW_HOURS, MAX_ATTEMPTS_PER_SCENE } from "../src/lib/scenes-constants";
import { MAX_SCENE_CHARACTERS } from "../src/lib/services/ai/imageGenerator";
import {
  type Account,
  callScenesRoute,
  countScenes,
  createAccount,
  createCharacter,
  listAttempts,
  listSceneFiles,
  seedAttempts,
  stubOpenRouter,
} from "./support/route-harness";

const CHARACTER_NAME = "Bartek";
const SCENE_PROMPT = "Bartek drinks coffee at the kitchen table";
const EXHAUSTED_ONE = `We couldn't get an image that keeps your character's look after ${MAX_ATTEMPTS_PER_SCENE} tries. Try describing the scene differently.`;
const EXHAUSTED_SEVERAL = `We couldn't get an image that keeps your characters' look after ${MAX_ATTEMPTS_PER_SCENE} tries. Try describing the scene differently.`;

interface SceneBody {
  id?: string;
  imageUrl?: string | null;
  characterNames?: string[];
  verified?: boolean;
  failedCharacters?: string[];
}

/** A fresh account that owns the test character. */
async function accountWithCharacter(label: string): Promise<{ account: Account; characterId: string }> {
  const account = await createAccount(label);
  const character = await createCharacter(account, CHARACTER_NAME);
  return { account, characterId: character.id };
}

function generateSceneFor(account: Account, characterId: string) {
  return callScenesRoute(account, { characterIds: [characterId], scenePrompt: SCENE_PROMPT });
}

async function attemptStatuses(account: Account): Promise<string[]> {
  return (await listAttempts(account)).map((attempt) => attempt.status);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/scenes (route integration)", () => {
  it("accepted on round 1 (positive control)", async () => {
    const account = await createAccount("accepted");
    const character = await createCharacter(account, CHARACTER_NAME);
    const calls = stubOpenRouter({ generate: "image", judge: "accept" });

    const { status, body } = await callScenesRoute(account, {
      characterIds: [character.id],
      scenePrompt: SCENE_PROMPT,
    });

    expect(status).toBe(200);
    const scene = body.scene as SceneBody;
    expect(scene.id).toEqual(expect.any(String));
    expect(scene.imageUrl).toEqual(expect.any(String));
    expect(scene.characterNames).toEqual([CHARACTER_NAME]);
    expect(scene).toMatchObject({ verified: true, failedCharacters: [] });
    expect(body).not.toHaveProperty("notice");
    expect(await countScenes(account)).toBe(1);
    const { data: links, error: linksError } = await account.client
      .from("scene_characters")
      .select("scene_id, position, verified, characters!scene_characters_character_id_owner_id_fkey(name)")
      .eq("scene_id", String(scene.id));
    expect(linksError).toBeNull();
    expect(links).toEqual([{ scene_id: scene.id, position: 0, verified: true, characters: { name: CHARACTER_NAME } }]);
    expect(await listSceneFiles(account)).toEqual([`${String(scene.id)}.png`]);
    expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
    expect((await listAttempts(account)).map((attempt) => attempt.status)).toEqual(["accepted"]);
    expect((await listAttempts(account))[0]?.character_results).toEqual([
      { name: CHARACTER_NAME, accepted: true, reasons: [] },
    ]);
  });

  it("rejects an anonymous request with 401 and makes no provider call", async () => {
    const calls = stubOpenRouter();

    const { status, body } = await callScenesRoute(null, {
      characterIds: [crypto.randomUUID()],
      scenePrompt: SCENE_PROMPT,
    });

    expect(status).toBe(401);
    expect(body.error).toMatchObject({ kind: "unauthorized" });
    expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
  });

  // #1: the daily budget, enforced by the real RLS-scoped `scene_attempts` count before any paid call.
  // Assert `error.kind`, not the status: 429 is shared with the provider `rate_limit` mapping.
  describe("daily attempt limit", () => {
    it("blocks at the limit before any paid call", async () => {
      // Regression: the cap bypassed, or checked after the generate call.
      const { account, characterId } = await accountWithCharacter("daily-at-limit");
      await seedAttempts(account, DAILY_ATTEMPT_LIMIT);
      const calls = stubOpenRouter({ generate: "image", judge: "accept" });

      const { status, body } = await generateSceneFor(account, characterId);

      expect(status).toBe(429);
      expect(body.error).toMatchObject({ kind: "daily_limit" });
      expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
      expect(await listAttempts(account)).toHaveLength(DAILY_ATTEMPT_LIMIT);
    });

    it("stops mid-request when the limit is reached (boundary: limit - 2)", async () => {
      // Regression: an off-by-one in `>=` or in the window maths. Rounds 1-2 run, the round-3 check fires.
      const { account, characterId } = await accountWithCharacter("daily-boundary");
      await seedAttempts(account, DAILY_ATTEMPT_LIMIT - 2);
      const calls = stubOpenRouter({ generate: "image", judge: "reject" });

      const { status, body } = await generateSceneFor(account, characterId);

      expect(status).toBe(429);
      expect(body.error).toMatchObject({ kind: "daily_limit" });
      expect(calls).toEqual({ generateCalls: 2, judgeCalls: 2 });
      expect(await listAttempts(account)).toHaveLength(DAILY_ATTEMPT_LIMIT);
    });

    it("does not count another account's attempts", async () => {
      // Regression: the count losing RLS scoping (e.g. a service-role client) or filtering on the wrong owner.
      const other = await createAccount("daily-other");
      await seedAttempts(other, DAILY_ATTEMPT_LIMIT);
      const { account, characterId } = await accountWithCharacter("daily-own");
      const calls = stubOpenRouter({ generate: "image", judge: "accept" });

      const { status, body } = await generateSceneFor(account, characterId);

      expect(status).toBe(200);
      expect((body.scene as { id?: string }).id).toEqual(expect.any(String));
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
    });

    it("does not count attempts older than the daily window", async () => {
      // Regression: the window ignored, or the wrong column or direction in `.gte`.
      const { account, characterId } = await accountWithCharacter("daily-old");
      const outsideWindow = new Date(Date.now() - (DAILY_ATTEMPT_WINDOW_HOURS + 1) * 60 * 60 * 1000);
      await seedAttempts(account, DAILY_ATTEMPT_LIMIT, outsideWindow);
      const calls = stubOpenRouter({ generate: "image", judge: "accept" });

      const { status, body } = await generateSceneFor(account, characterId);

      expect(status).toBe(200);
      expect((body.scene as { id?: string }).id).toEqual(expect.any(String));
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
    });
  });

  // #1: one request never makes more than MAX_ATTEMPTS_PER_SCENE generate calls, whatever the provider returns.
  // Regression for all three: the loop bound or the fatal-error abort changing. Calls are counted per endpoint
  // (`POST /images`), not per fetch.
  describe("per-request attempt cap", () => {
    it("stops after the cap when every candidate is rejected", async () => {
      const { account, characterId } = await accountWithCharacter("cap-rejects");
      const calls = stubOpenRouter({ generate: "image", judge: "reject" });

      const { status, body } = await generateSceneFor(account, characterId);

      // S-08 changes the outcome deliberately (context/changes/failed-characters-message/plan.md, Phase 1): the
      // last rejected image is saved as an unverified scene. The cap itself is what this test guards.
      expect(status).toBe(201);
      expect(body.scene).toMatchObject({ verified: false });
      expect(calls).toEqual({ generateCalls: MAX_ATTEMPTS_PER_SCENE, judgeCalls: MAX_ATTEMPTS_PER_SCENE });
    });

    it("stops after the cap when every generate call fails upstream (HTTP 500)", async () => {
      // Edge: a provider error uses up an attempt without reaching the judge.
      const { account, characterId } = await accountWithCharacter("cap-upstream");
      const calls = stubOpenRouter({ generate: { status: 500 } });

      const { status, body } = await generateSceneFor(account, characterId);

      expect(status).toBe(502);
      expect(body.error).toMatchObject({ kind: "generation_failed" });
      expect(calls).toEqual({ generateCalls: MAX_ATTEMPTS_PER_SCENE, judgeCalls: 0 });
      expect(await attemptStatuses(account)).toEqual(Array(MAX_ATTEMPTS_PER_SCENE).fill("failed"));
    });

    it("aborts after one generate call on a provider rate limit (HTTP 429)", async () => {
      // Edge: the provider's 429 is fatal and must surface as `rate_limit`, not as the daily limit.
      const { account, characterId } = await accountWithCharacter("cap-rate-limit");
      const calls = stubOpenRouter({ generate: { status: 429 } });

      const { status, body } = await generateSceneFor(account, characterId);

      expect(status).toBe(429);
      expect(body.error).toMatchObject({ kind: "rate_limit" });
      expect(body.error).not.toMatchObject({ kind: "daily_limit" });
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 0 });
      expect(await attemptStatuses(account)).toEqual(["failed"]);
    });
  });

  // #2, reworked by S-08 (context/changes/failed-characters-message/plan.md, Phase 1): exhaustion used to leak
  // nothing; now the last rejected image is saved as a scene marked unverified, so the user sees it labelled.
  // What must still hold: it is never presented as verified, and exactly one row, one file and its links are saved.
  describe("exhaustion (all candidates rejected)", () => {
    it("saves the last rejected image as an unverified scene with the exhaustion notice", async () => {
      const { account, characterId } = await accountWithCharacter("exhausted");
      stubOpenRouter({ generate: "image", judge: "reject" });

      const { status, body } = await generateSceneFor(account, characterId);

      expect(status).toBe(201);
      expect(body).not.toHaveProperty("error");
      expect(body.notice).toBe(EXHAUSTED_ONE);
      const scene = body.scene as SceneBody;
      expect(scene).toMatchObject({
        characterNames: [CHARACTER_NAME],
        verified: false,
        failedCharacters: [CHARACTER_NAME],
        imageUrl: expect.any(String) as unknown,
      });
      expect(await countScenes(account)).toBe(1);
      expect(await listSceneFiles(account)).toEqual([`${String(scene.id)}.png`]);
      const { data: links, error: linksError } = await account.client
        .from("scene_characters")
        .select("character_id, position, verified")
        .eq("scene_id", String(scene.id));
      expect(linksError).toBeNull();
      expect(links).toEqual([{ character_id: characterId, position: 0, verified: false }]);
      expect(await attemptStatuses(account)).toEqual(Array(MAX_ATTEMPTS_PER_SCENE).fill("rejected"));
    });

    it("keeps the 422 no_matching_result message word for word when no round produced an image", async () => {
      // The real loop reaches no_matching_result only after a rejected round (which now always carries an image),
      // so the service outcome is replaced here to pin the route's mapping of the no-image case.
      vi.resetModules();
      vi.doMock("../src/lib/services/scenes", async (importOriginal) => ({
        ...(await importOriginal<typeof import("../src/lib/services/scenes")>()),
        generateSceneForCharacter: () =>
          Promise.resolve({
            ok: false,
            kind: "no_matching_result",
            message: "Verified generation ended with no_matching_result",
            attempts: MAX_ATTEMPTS_PER_SCENE,
            totalCostUsd: null,
            failedCharacters: [],
          }),
      }));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const { POST } = await import("../src/pages/api/scenes/index");
        const context = {
          request: new Request("http://localhost/api/scenes", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ characterIds: [crypto.randomUUID()], scenePrompt: SCENE_PROMPT }),
          }),
          locals: { user: { id: crypto.randomUUID() } as User },
          cookies: { set: () => undefined },
        } as unknown as APIContext;

        const response = await POST(context);
        const body = (await response.json()) as Record<string, unknown>;

        expect(response.status).toBe(422);
        expect(body).toEqual({ error: { kind: "no_matching_result", message: EXHAUSTED_ONE } });
      } finally {
        vi.doUnmock("../src/lib/services/scenes");
        vi.resetModules();
      }
    });
  });

  // #4: count-then-insert is not atomic, so parallel requests CAN overshoot the daily cap. That race is an accepted
  // product decision: "No concurrency lock. Parallel tabs can overshoot the daily cap by up to the number of
  // in-flight attempts. This is accepted." (context/archive/2026-10-10-judge-verified-scene/plan.md:44).
  // Do not tighten this to "rows <= limit" without a product change that makes the cap atomic.
  // Bound (research.md #4): every round-1 count is >= limit - 1, so each request inserts at most one row; a request
  // that inserted counts its own row in round 2 and stops. Hence limit <= rows <= limit - 1 + N in every
  // interleaving (the first committed insert followed a count that saw limit - 1).
  describe("concurrent requests (accepted overshoot bound)", () => {
    it("concurrent requests at limit - 1 overshoot by at most N - 1, never 3N", async () => {
      // Regression: each request using up to MAX_ATTEMPTS_PER_SCENE attempts past the limit, or the per-round
      // re-check removed (only checked on round 1).
      const requests = 5;
      const seeded = DAILY_ATTEMPT_LIMIT - 1;
      const { account, characterId } = await accountWithCharacter("concurrent");
      await seedAttempts(account, seeded);
      // The generate delay keeps the requests in flight together, so their counts and inserts overlap.
      const calls = stubOpenRouter({ generate: "image", judge: "reject", generateDelayMs: 50 });

      const responses = await Promise.all(
        Array.from({ length: requests }, () => generateSceneFor(account, characterId)),
      );

      const rows = (await listAttempts(account)).length;
      expect(rows).toBeGreaterThanOrEqual(DAILY_ATTEMPT_LIMIT);
      expect(rows).toBeLessThanOrEqual(seeded + requests);
      // Every new row is followed by exactly one generate call; the stub always returns a valid image, so every
      // generate is also judged (rejected). Both relations hold in every interleaving.
      expect(calls.generateCalls).toBe(rows - seeded);
      expect(calls.judgeCalls).toBe(calls.generateCalls);
      for (const { status, body } of responses) {
        expect(status).toBe(429);
        expect(body.error).toMatchObject({ kind: "daily_limit" });
      }
      expect(await countScenes(account)).toBe(0);
    });
  });

  // S-06: several characters per scene, one generate call and one judge call per character in every round.
  describe("several characters", () => {
    it("saves a scene with both characters when both are accepted, linked in name order", async () => {
      const account = await createAccount("multi-accepted");
      // Created out of name order (and in mixed case) to prove the scene order is by name, case-insensitive.
      const zosia = await createCharacter(account, "zosia");
      const adam = await createCharacter(account, "Adam");
      const judged: (string | null)[] = [];
      const calls = stubOpenRouter({
        generate: "image",
        judge: (_call, characterName) => {
          judged.push(characterName);
          return "accept";
        },
      });

      const { status, body } = await callScenesRoute(account, {
        characterIds: [zosia.id, adam.id],
        scenePrompt: SCENE_PROMPT,
      });

      expect(status).toBe(200);
      const scene = body.scene as SceneBody;
      expect(scene.characterNames).toEqual(["Adam", "zosia"]);
      expect(scene).toMatchObject({ verified: true, failedCharacters: [] });
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 2 });
      // The multi-character judge names each character.
      expect([...judged].sort()).toEqual(["Adam", "zosia"]);
      const { data: links, error: linksError } = await account.client
        .from("scene_characters")
        .select("character_id, position")
        .eq("scene_id", String(scene.id))
        .order("position", { ascending: true });
      expect(linksError).toBeNull();
      expect(links).toEqual([
        { character_id: adam.id, position: 0 },
        { character_id: zosia.id, position: 1 },
      ]);
      const attempts = await listAttempts(account);
      expect(attempts.map((attempt) => attempt.status)).toEqual(["accepted"]);
      expect(attempts[0]?.character_results).toEqual([
        { name: "Adam", accepted: true, reasons: [] },
        { name: "zosia", accepted: true, reasons: [] },
      ]);
    });

    // S-08 (context/changes/failed-characters-message/plan.md, Phase 1): this used to end in 422 with no scene;
    // the last rejected image is now saved, and only the rejected character's link is unverified.
    it("saves an unverified scene after the cap when one character is rejected every round", async () => {
      const account = await createAccount("multi-one-rejected");
      const ala = await createCharacter(account, "Ala");
      const bob = await createCharacter(account, "Bob");
      const calls = stubOpenRouter({
        generate: "image",
        judge: (_call, characterName) => (characterName === "Bob" ? "reject" : "accept"),
      });

      const { status, body } = await callScenesRoute(account, {
        characterIds: [ala.id, bob.id],
        scenePrompt: SCENE_PROMPT,
      });

      expect(status).toBe(201);
      expect(body.notice).toBe(EXHAUSTED_SEVERAL);
      const scene = body.scene as SceneBody;
      expect(scene).toMatchObject({ characterNames: ["Ala", "Bob"], verified: false, failedCharacters: ["Bob"] });
      expect(calls).toEqual({ generateCalls: MAX_ATTEMPTS_PER_SCENE, judgeCalls: 2 * MAX_ATTEMPTS_PER_SCENE });
      expect(await countScenes(account)).toBe(1);
      expect(await listSceneFiles(account)).toEqual([`${String(scene.id)}.png`]);
      const { data: links, error: linksError } = await account.client
        .from("scene_characters")
        .select("character_id, position, verified")
        .eq("scene_id", String(scene.id))
        .order("position", { ascending: true });
      expect(linksError).toBeNull();
      expect(links).toEqual([
        { character_id: ala.id, position: 0, verified: true },
        { character_id: bob.id, position: 1, verified: false },
      ]);
      const attempts = await listAttempts(account);
      expect(attempts.map((attempt) => attempt.status)).toEqual(Array(MAX_ATTEMPTS_PER_SCENE).fill("rejected"));
      for (const attempt of attempts) {
        expect(attempt.character_results).toEqual([
          { name: "Ala", accepted: true, reasons: [] },
          { name: "Bob", accepted: false, reasons: ["outfit: different outfit"] },
        ]);
      }
    });
  });

  // S-06: `characterIds` validation and lookup; nothing is paid for before every id resolves.
  describe("character ids", () => {
    it("returns 404 character_not_found for an unknown id, with no provider call", async () => {
      const { account, characterId } = await accountWithCharacter("ids-unknown");
      const calls = stubOpenRouter();

      const { status, body } = await callScenesRoute(account, {
        characterIds: [characterId, crypto.randomUUID()],
        scenePrompt: SCENE_PROMPT,
      });

      expect(status).toBe(404);
      expect(body.error).toMatchObject({ kind: "character_not_found" });
      expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
      expect(await listAttempts(account)).toEqual([]);
    });

    it("returns 404 character_not_found for another account's character id", async () => {
      // Regression: the lookup losing RLS scoping, letting B generate (and link) with A's character.
      const { characterId: othersCharacterId } = await accountWithCharacter("ids-owner");
      const { account, characterId } = await accountWithCharacter("ids-intruder");
      const calls = stubOpenRouter();

      const { status, body } = await callScenesRoute(account, {
        characterIds: [characterId, othersCharacterId],
        scenePrompt: SCENE_PROMPT,
      });

      expect(status).toBe(404);
      expect(body.error).toMatchObject({ kind: "character_not_found" });
      expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
      expect(await countScenes(account)).toBe(0);
    });

    it.each([
      ["no ids", () => []],
      ["more than the limit", () => Array.from({ length: MAX_SCENE_CHARACTERS + 1 }, () => crypto.randomUUID())],
      [
        "a duplicate id",
        () => {
          const id = crypto.randomUUID();
          return [id, id];
        },
      ],
      ["a non-uuid id", () => ["not-a-uuid"]],
    ])("returns 400 invalid_request for %s, with no provider call", async (_label, ids) => {
      const account = await createAccount("ids-invalid");
      const calls = stubOpenRouter();

      const { status, body } = await callScenesRoute(account, { characterIds: ids(), scenePrompt: SCENE_PROMPT });

      expect(status).toBe(400);
      expect(body.error).toMatchObject({ kind: "invalid_request" });
      expect((body.error as { fields?: Record<string, unknown> }).fields?.characterIds).toEqual(expect.any(Array));
      expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
    });

    it("returns 400 for the old characterName body", async () => {
      const account = await createAccount("ids-legacy");
      await createCharacter(account, CHARACTER_NAME);
      const calls = stubOpenRouter();

      const { status, body } = await callScenesRoute(account, {
        characterName: CHARACTER_NAME,
        scenePrompt: SCENE_PROMPT,
      });

      expect(status).toBe(400);
      expect(body.error).toMatchObject({ kind: "invalid_request" });
      expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
    });
  });

  // S-06: a closed tab (aborted `request.signal`) starts no further round.
  describe("aborted request", () => {
    it("makes no further generate call once the request signal is aborted before round 2", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { account, characterId } = await accountWithCharacter("aborted");
      const controller = new AbortController();
      const calls = stubOpenRouter({
        generate: "image",
        judge: () => {
          // The client goes away while round 1 is being judged.
          controller.abort();
          return "reject";
        },
      });

      const { status, body } = await callScenesRoute(
        account,
        { characterIds: [characterId], scenePrompt: SCENE_PROMPT },
        controller.signal,
      );

      expect(status).toBe(499);
      expect(body.error).toMatchObject({ kind: "aborted" });
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
      expect(await countScenes(account)).toBe(0);
      expect((await listAttempts(account)).map((attempt) => attempt.status)).toEqual(["rejected"]);
    });
  });
});
