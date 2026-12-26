// Route-level integration tests for `POST /api/scenes`: the real route, services and attempt store against LOCAL
// Supabase, with OpenRouter stubbed at the `fetch` edge (see `tests/support/route-harness.ts`).
// The positive control runs first and proves the harness really writes a row, a file and attempt rows, so later
// "no row / no file / zero calls" assertions cannot pass vacuously.

import { afterEach, describe, expect, it, vi } from "vitest";

import { DAILY_ATTEMPT_LIMIT, DAILY_ATTEMPT_WINDOW_HOURS, MAX_ATTEMPTS_PER_SCENE } from "../src/lib/scenes-constants";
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

/** A fresh account that owns the test character. */
async function accountWithCharacter(label: string): Promise<Account> {
  const account = await createAccount(label);
  await createCharacter(account, CHARACTER_NAME);
  return account;
}

function generateSceneFor(account: Account) {
  return callScenesRoute(account, { characterName: CHARACTER_NAME, scenePrompt: SCENE_PROMPT });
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
    await createCharacter(account, CHARACTER_NAME);
    const calls = stubOpenRouter({ generate: "image", judge: "accept" });

    const { status, body } = await callScenesRoute(account, {
      characterName: CHARACTER_NAME,
      scenePrompt: SCENE_PROMPT,
    });

    expect(status).toBe(200);
    const scene = body.scene as { id?: string; imageUrl?: string | null; characterNames?: string[] };
    expect(scene.id).toEqual(expect.any(String));
    expect(scene.imageUrl).toEqual(expect.any(String));
    expect(scene.characterNames).toEqual([CHARACTER_NAME]);
    expect(await countScenes(account)).toBe(1);
    const { data: links, error: linksError } = await account.client
      .from("scene_characters")
      .select("scene_id, position, characters!scene_characters_character_id_owner_id_fkey(name)")
      .eq("scene_id", String(scene.id));
    expect(linksError).toBeNull();
    expect(links).toEqual([{ scene_id: scene.id, position: 0, characters: { name: CHARACTER_NAME } }]);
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

  // #1: the daily budget, enforced by the real RLS-scoped `scene_attempts` count before any paid call.
  // Assert `error.kind`, not the status: 429 is shared with the provider `rate_limit` mapping.
  describe("daily attempt limit", () => {
    it("blocks at the limit before any paid call", async () => {
      // Regression: the cap bypassed, or checked after the generate call.
      const account = await accountWithCharacter("daily-at-limit");
      await seedAttempts(account, DAILY_ATTEMPT_LIMIT);
      const calls = stubOpenRouter({ generate: "image", judge: "accept" });

      const { status, body } = await generateSceneFor(account);

      expect(status).toBe(429);
      expect(body.error).toMatchObject({ kind: "daily_limit" });
      expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
      expect(await listAttempts(account)).toHaveLength(DAILY_ATTEMPT_LIMIT);
    });

    it("stops mid-request when the limit is reached (boundary: limit - 2)", async () => {
      // Regression: an off-by-one in `>=` or in the window maths. Rounds 1-2 run, the round-3 check fires.
      const account = await accountWithCharacter("daily-boundary");
      await seedAttempts(account, DAILY_ATTEMPT_LIMIT - 2);
      const calls = stubOpenRouter({ generate: "image", judge: "reject" });

      const { status, body } = await generateSceneFor(account);

      expect(status).toBe(429);
      expect(body.error).toMatchObject({ kind: "daily_limit" });
      expect(calls).toEqual({ generateCalls: 2, judgeCalls: 2 });
      expect(await listAttempts(account)).toHaveLength(DAILY_ATTEMPT_LIMIT);
    });

    it("does not count another account's attempts", async () => {
      // Regression: the count losing RLS scoping (e.g. a service-role client) or filtering on the wrong owner.
      const other = await createAccount("daily-other");
      await seedAttempts(other, DAILY_ATTEMPT_LIMIT);
      const account = await accountWithCharacter("daily-own");
      const calls = stubOpenRouter({ generate: "image", judge: "accept" });

      const { status, body } = await generateSceneFor(account);

      expect(status).toBe(200);
      expect((body.scene as { id?: string }).id).toEqual(expect.any(String));
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
    });

    it("does not count attempts older than the daily window", async () => {
      // Regression: the window ignored, or the wrong column or direction in `.gte`.
      const account = await accountWithCharacter("daily-old");
      const outsideWindow = new Date(Date.now() - (DAILY_ATTEMPT_WINDOW_HOURS + 1) * 60 * 60 * 1000);
      await seedAttempts(account, DAILY_ATTEMPT_LIMIT, outsideWindow);
      const calls = stubOpenRouter({ generate: "image", judge: "accept" });

      const { status, body } = await generateSceneFor(account);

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
      const account = await accountWithCharacter("cap-rejects");
      const calls = stubOpenRouter({ generate: "image", judge: "reject" });

      const { status, body } = await generateSceneFor(account);

      expect(status).toBe(422);
      expect(body.error).toMatchObject({ kind: "no_matching_result" });
      expect(calls).toEqual({ generateCalls: MAX_ATTEMPTS_PER_SCENE, judgeCalls: MAX_ATTEMPTS_PER_SCENE });
    });

    it("stops after the cap when every generate call fails upstream (HTTP 500)", async () => {
      // Edge: a provider error uses up an attempt without reaching the judge.
      const account = await accountWithCharacter("cap-upstream");
      const calls = stubOpenRouter({ generate: { status: 500 } });

      const { status, body } = await generateSceneFor(account);

      expect(status).toBe(502);
      expect(body.error).toMatchObject({ kind: "generation_failed" });
      expect(calls).toEqual({ generateCalls: MAX_ATTEMPTS_PER_SCENE, judgeCalls: 0 });
      expect(await attemptStatuses(account)).toEqual(Array(MAX_ATTEMPTS_PER_SCENE).fill("failed"));
    });

    it("aborts after one generate call on a provider rate limit (HTTP 429)", async () => {
      // Edge: the provider's 429 is fatal and must surface as `rate_limit`, not as the daily limit.
      const account = await accountWithCharacter("cap-rate-limit");
      const calls = stubOpenRouter({ generate: { status: 429 } });

      const { status, body } = await generateSceneFor(account);

      expect(status).toBe(429);
      expect(body.error).toMatchObject({ kind: "rate_limit" });
      expect(body.error).not.toMatchObject({ kind: "daily_limit" });
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 0 });
      expect(await attemptStatuses(account)).toEqual(["failed"]);
    });
  });

  // #2: exhaustion leaks nothing. Regression: upload or insert moved before the verdict check, or a fallback that
  // saves the last candidate. The positive control proves these read-backs do see a saved row and file.
  describe("exhaustion (all candidates rejected)", () => {
    it("returns no scene and saves no row or file", async () => {
      const account = await accountWithCharacter("exhausted");
      stubOpenRouter({ generate: "image", judge: "reject" });

      const { status, body } = await generateSceneFor(account);

      expect(status).toBe(422);
      expect(body.error).toMatchObject({ kind: "no_matching_result" });
      expect(body).not.toHaveProperty("scene");
      expect(await countScenes(account)).toBe(0);
      expect(await listSceneFiles(account)).toEqual([]);
      expect(await attemptStatuses(account)).toEqual(Array(MAX_ATTEMPTS_PER_SCENE).fill("rejected"));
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
      const account = await accountWithCharacter("concurrent");
      await seedAttempts(account, seeded);
      // The generate delay keeps the requests in flight together, so their counts and inserts overlap.
      const calls = stubOpenRouter({ generate: "image", judge: "reject", generateDelayMs: 50 });

      const responses = await Promise.all(Array.from({ length: requests }, () => generateSceneFor(account)));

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
});
