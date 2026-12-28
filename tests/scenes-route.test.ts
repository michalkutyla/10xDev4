// Route-level integration tests for `POST /api/scenes`: the real route, services and attempt store against LOCAL
// Supabase, with OpenRouter stubbed at the `fetch` edge (see `tests/support/route-harness.ts`).
// The positive control runs first and proves the harness really writes a row, a file and attempt rows, so later
// "no row / no file / zero calls" assertions cannot pass vacuously.
// S-08 (context/changes/failed-characters-message/plan.md, Phase 2): refusals before any paid call stay JSON with
// their status; everything after them is a 200 NDJSON stream whose single, last `done` event is the result. The
// assertions below keep their meaning; only the envelope moved from the JSON body to `done`.
// S-08 Phase 5: every judged round's image is stored under `<uid>/attempts/` and reported in `round_result`;
// exhaustion saves nothing again (`no_matching_result`, word for word). Saving an attempt: scene-attempt-save.test.ts.

import { afterEach, describe, expect, it, vi } from "vitest";

import { DAILY_ATTEMPT_LIMIT, DAILY_ATTEMPT_WINDOW_HOURS, MAX_ATTEMPTS_PER_SCENE } from "../src/lib/scenes-constants";
import { MAX_SCENE_CHARACTERS } from "../src/lib/services/ai/imageGenerator";
import { ATTEMPT_IMAGE_CLEANUP_BATCH, ATTEMPT_IMAGE_RETENTION_HOURS } from "../src/lib/services/scenes";
import type { GeneratedSceneResult, SceneStreamEvent } from "../src/types";
import {
  type Account,
  callScenesRoute,
  countScenes,
  createAccount,
  createCharacter,
  type DoneEvent,
  fileExists,
  listAttempts,
  listSceneFiles,
  type RouteResult,
  seedAttempts,
  seedStoredAttempt,
  stubOpenRouter,
} from "./support/route-harness";

const CHARACTER_NAME = "Bartek";
const SCENE_PROMPT = "Bartek drinks coffee at the kitchen table";
const EXHAUSTED_ONE = `We couldn't get an image that keeps your character's look after ${MAX_ATTEMPTS_PER_SCENE} tries. Try describing the scene differently.`;
const EXHAUSTED_SEVERAL = `We couldn't get an image that keeps your characters' look after ${MAX_ATTEMPTS_PER_SCENE} tries. Try describing the scene differently.`;

/** The stream envelope holds: 200, no JSON body, exactly one `done`, and it is the last line. */
function expectDone(result: RouteResult): DoneEvent {
  expect(result.status).toBe(200);
  expect(result.body).toBeNull();
  expect(result.events.filter((event) => event.type === "done")).toHaveLength(1);
  expect(result.events.at(-1)?.type).toBe("done");
  if (!result.done) throw new Error("The stream ended without a done event");
  return result.done;
}

/** A successful `done`: the saved (accepted) scene. */
function expectScene(result: RouteResult): { scene: GeneratedSceneResult; done: DoneEvent & { ok: true } } {
  const done = expectDone(result);
  if (!done.ok) throw new Error(`Expected a scene, got ${JSON.stringify(done.error)}`);
  return { scene: done.scene, done };
}

/** A failed `done`'s error. */
function expectStreamError(result: RouteResult): { kind: string; message: string } {
  const done = expectDone(result);
  if (done.ok) throw new Error("Expected an error, got a scene");
  return done.error;
}

/** The event sequence in short form, e.g. `["started 1/3", "result 1 rejected", "done"]`. */
function eventTrail(events: SceneStreamEvent[]): string[] {
  return events.map((event) => {
    if (event.type === "round_started") return `started ${event.attempt}/${event.maxAttempts}`;
    if (event.type === "round_result") return `result ${event.attempt} ${event.status}`;
    return "done";
  });
}

/** `MAX_ATTEMPTS_PER_SCENE` rounds that all end with `status`, then `done`. */
function everyRound(status: string, rounds = MAX_ATTEMPTS_PER_SCENE): string[] {
  return [
    ...Array.from({ length: rounds }, (_, index) => [
      `started ${index + 1}/${MAX_ATTEMPTS_PER_SCENE}`,
      `result ${index + 1} ${status}`,
    ]).flat(),
    "done",
  ];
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

    const result = await callScenesRoute(account, {
      characterIds: [character.id],
      scenePrompt: SCENE_PROMPT,
    });

    const { scene, done } = expectScene(result);
    const attemptRows = await listAttempts(account);
    expect(result.events).toEqual([
      { type: "round_started", attempt: 1, maxAttempts: MAX_ATTEMPTS_PER_SCENE },
      {
        type: "round_result",
        attempt: 1,
        attemptId: attemptRows[0]?.id,
        status: "accepted",
        characters: [{ name: CHARACTER_NAME, accepted: true, reasons: [] }],
        imageUrl: expect.any(String) as unknown,
      },
      done,
    ]);
    expect(scene.id).toEqual(expect.any(String));
    expect(scene.imageUrl).toEqual(expect.any(String));
    expect(scene.characterNames).toEqual([CHARACTER_NAME]);
    expect(scene).toMatchObject({ verified: true, failedCharacters: [] });
    expect(await countScenes(account)).toBe(1);
    const { data: links, error: linksError } = await account.client
      .from("scene_characters")
      .select("scene_id, position, verified, characters!scene_characters_character_id_owner_id_fkey(name)")
      .eq("scene_id", scene.id);
    expect(linksError).toBeNull();
    expect(links).toEqual([{ scene_id: scene.id, position: 0, verified: true, characters: { name: CHARACTER_NAME } }]);
    expect(await listSceneFiles(account)).toEqual([`${scene.id}.png`]);
    expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
    expect((await listAttempts(account)).map((attempt) => attempt.status)).toEqual(["accepted"]);
    expect((await listAttempts(account))[0]?.character_results).toEqual([
      { name: CHARACTER_NAME, accepted: true, reasons: [] },
    ]);
    // S-08 Phase 5: the accepted round's image is also stored as an attempt; the scene has its own file.
    expect(attemptRows[0]?.image_path).toBe(`${account.id}/attempts/${scene.id}/1.png`);
    expect(await fileExists(account, `${account.id}/attempts/${scene.id}/1.png`)).toBe(true);
  });

  it("rejects an anonymous request with 401 and makes no provider call", async () => {
    const calls = stubOpenRouter();

    const { status, body, events } = await callScenesRoute(null, {
      characterIds: [crypto.randomUUID()],
      scenePrompt: SCENE_PROMPT,
    });

    expect(status).toBe(401);
    expect(body?.error).toMatchObject({ kind: "unauthorized" });
    expect(events).toEqual([]);
    expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
  });

  // #1: the daily budget, enforced by the real RLS-scoped `scene_attempts` count before any paid call.
  // Assert `error.kind`, not the status: 429 is shared with the provider `rate_limit` mapping.
  describe("daily attempt limit", () => {
    it("blocks at the limit before any paid call", async () => {
      // Regression: the cap bypassed, or checked after the generate call. Checked before the stream (S-08): JSON 429.
      const { account, characterId } = await accountWithCharacter("daily-at-limit");
      await seedAttempts(account, DAILY_ATTEMPT_LIMIT);
      const calls = stubOpenRouter({ generate: "image", judge: "accept" });

      const { status, body, events } = await generateSceneFor(account, characterId);

      expect(status).toBe(429);
      expect(body?.error).toMatchObject({ kind: "daily_limit" });
      expect(events).toEqual([]);
      expect(calls).toEqual({ generateCalls: 0, judgeCalls: 0 });
      expect(await listAttempts(account)).toHaveLength(DAILY_ATTEMPT_LIMIT);
    });

    it("stops mid-request when the limit is reached (boundary: limit - 2)", async () => {
      // Regression: an off-by-one in `>=` or in the window maths. Rounds 1-2 run, the round-3 check fires.
      // The stream is already open by then, so the limit arrives in `done` (S-08).
      const { account, characterId } = await accountWithCharacter("daily-boundary");
      await seedAttempts(account, DAILY_ATTEMPT_LIMIT - 2);
      const calls = stubOpenRouter({ generate: "image", judge: "reject" });

      const result = await generateSceneFor(account, characterId);

      expect(expectStreamError(result)).toMatchObject({ kind: "daily_limit" });
      expect(eventTrail(result.events)).toEqual(everyRound("rejected", 2));
      expect(calls).toEqual({ generateCalls: 2, judgeCalls: 2 });
      expect(await listAttempts(account)).toHaveLength(DAILY_ATTEMPT_LIMIT);
    });

    it("does not count another account's attempts", async () => {
      // Regression: the count losing RLS scoping (e.g. a service-role client) or filtering on the wrong owner.
      const other = await createAccount("daily-other");
      await seedAttempts(other, DAILY_ATTEMPT_LIMIT);
      const { account, characterId } = await accountWithCharacter("daily-own");
      const calls = stubOpenRouter({ generate: "image", judge: "accept" });

      const { scene } = expectScene(await generateSceneFor(account, characterId));

      expect(scene.id).toEqual(expect.any(String));
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
    });

    it("does not count attempts older than the daily window", async () => {
      // Regression: the window ignored, or the wrong column or direction in `.gte`.
      const { account, characterId } = await accountWithCharacter("daily-old");
      const outsideWindow = new Date(Date.now() - (DAILY_ATTEMPT_WINDOW_HOURS + 1) * 60 * 60 * 1000);
      await seedAttempts(account, DAILY_ATTEMPT_LIMIT, outsideWindow);
      const calls = stubOpenRouter({ generate: "image", judge: "accept" });

      const { scene } = expectScene(await generateSceneFor(account, characterId));

      expect(scene.id).toEqual(expect.any(String));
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

      const result = await generateSceneFor(account, characterId);

      expect(expectStreamError(result)).toMatchObject({ kind: "no_matching_result" });
      expect(eventTrail(result.events)).toEqual(everyRound("rejected"));
      expect(calls).toEqual({ generateCalls: MAX_ATTEMPTS_PER_SCENE, judgeCalls: MAX_ATTEMPTS_PER_SCENE });
    });

    it("stops after the cap when every generate call fails upstream (HTTP 500)", async () => {
      // Edge: a provider error uses up an attempt without reaching the judge.
      const { account, characterId } = await accountWithCharacter("cap-upstream");
      const calls = stubOpenRouter({ generate: { status: 500 } });

      const result = await generateSceneFor(account, characterId);

      expect(expectStreamError(result)).toMatchObject({ kind: "generation_failed" });
      expect(eventTrail(result.events)).toEqual(everyRound("failed"));
      expect(result.events.filter((event) => event.type === "round_result")).toEqual(
        Array.from({ length: MAX_ATTEMPTS_PER_SCENE }, (_, index) => ({
          type: "round_result",
          attempt: index + 1,
          attemptId: expect.any(String) as unknown,
          status: "failed",
          characters: [],
          imageUrl: null,
          errorKind: "upstream",
        })),
      );
      expect(calls).toEqual({ generateCalls: MAX_ATTEMPTS_PER_SCENE, judgeCalls: 0 });
      expect(await attemptStatuses(account)).toEqual(Array(MAX_ATTEMPTS_PER_SCENE).fill("failed"));
    });

    it("aborts after one generate call on a provider rate limit (HTTP 429)", async () => {
      // Edge: the provider's 429 is fatal and must surface as `rate_limit`, not as the daily limit.
      const { account, characterId } = await accountWithCharacter("cap-rate-limit");
      const calls = stubOpenRouter({ generate: { status: 429 } });

      const result = await generateSceneFor(account, characterId);

      const error = expectStreamError(result);
      expect(error).toMatchObject({ kind: "rate_limit" });
      expect(error).not.toMatchObject({ kind: "daily_limit" });
      expect(eventTrail(result.events)).toEqual(everyRound("failed", 1));
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 0 });
      expect(await attemptStatuses(account)).toEqual(["failed"]);
    });
  });

  // #2, reworked twice by S-08 (context/changes/failed-characters-message/plan.md): Phase 1 auto-saved the last
  // rejected image; Phase 5 reverts that. Exhaustion saves no scene and ends with the word-for-word message, while
  // every judged round's image is stored (and reported) so the user can choose to save one.
  describe("exhaustion (all candidates rejected)", () => {
    it("saves no scene, keeps the message word for word and stores every round's image", async () => {
      const { account, characterId } = await accountWithCharacter("exhausted");
      stubOpenRouter({ generate: "image", judge: "reject" });

      const result = await generateSceneFor(account, characterId);

      expect(expectDone(result)).toEqual({
        type: "done",
        ok: false,
        error: { kind: "no_matching_result", message: EXHAUSTED_ONE },
      });
      expect(eventTrail(result.events)).toEqual(everyRound("rejected"));
      const attempts = await listAttempts(account);
      const roundResults = result.events.filter((line) => line.type === "round_result");
      expect(roundResults).toEqual(
        attempts.map((attempt, index) => ({
          type: "round_result",
          attempt: index + 1,
          attemptId: attempt.id,
          status: "rejected",
          characters: [{ name: CHARACTER_NAME, accepted: false, reasons: ["outfit: different outfit"] }],
          imageUrl: expect.any(String) as unknown,
        })),
      );
      expect(await countScenes(account)).toBe(0);
      expect(await listSceneFiles(account)).toEqual([]);
      expect(attempts.map((attempt) => attempt.status)).toEqual(Array(MAX_ATTEMPTS_PER_SCENE).fill("rejected"));
      for (const attempt of attempts) {
        expect(attempt.image_path).toBe(`${account.id}/attempts/${attempt.request_id}/${attempt.attempt_number}.png`);
        expect(await fileExists(account, attempt.image_path ?? "")).toBe(true);
      }
    });

    it("keeps the round's outcome when its image upload fails, with a null image", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { account, characterId } = await accountWithCharacter("upload-fails");
      stubOpenRouter({
        generate: "image",
        judge: (call) => (call === 1 ? "reject" : "accept"),
        failAttemptUploads: true,
      });

      const result = await generateSceneFor(account, characterId);

      // The accepted round-2 scene is still saved (its scenes/ upload is not an attempt upload).
      const { scene } = expectScene(result);
      expect(eventTrail(result.events)).toEqual([
        `started 1/${MAX_ATTEMPTS_PER_SCENE}`,
        "result 1 rejected",
        `started 2/${MAX_ATTEMPTS_PER_SCENE}`,
        "result 2 accepted",
        "done",
      ]);
      for (const event of result.events) {
        if (event.type === "round_result") expect(event.imageUrl).toBeNull();
      }
      const attempts = await listAttempts(account);
      expect(attempts.map((attempt) => [attempt.status, attempt.image_path])).toEqual([
        ["rejected", null],
        ["accepted", null],
      ]);
      expect(await listSceneFiles(account)).toEqual([`${scene.id}.png`]);
    });
  });

  // S-08 Phase 5: unsaved attempt files older than the retention are removed when the same user generates again.
  describe("attempt image cleanup", () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

    it("removes only the user's own attempt files older than the retention and clears their image_path", async () => {
      const { account, characterId } = await accountWithCharacter("cleanup");
      const expired = await seedStoredAttempt(account, { createdAt: hoursAgo(ATTEMPT_IMAGE_RETENTION_HOURS + 1) });
      const fresh = await seedStoredAttempt(account, { createdAt: hoursAgo(ATTEMPT_IMAGE_RETENTION_HOURS - 1) });
      const other = await createAccount("cleanup-other");
      const othersExpired = await seedStoredAttempt(other, {
        createdAt: hoursAgo(ATTEMPT_IMAGE_RETENTION_HOURS + 1),
      });
      // A saved scene from the expired attempt has its own copy under scenes/, which the cleanup never touches.
      const scenePath = `${account.id}/scenes/${expired.id}.png`;
      const { error: copyError } = await account.client.storage.from("images").copy(expired.imagePath, scenePath);
      expect(copyError).toBeNull();
      stubOpenRouter({ generate: "image", judge: "accept" });

      expectScene(await generateSceneFor(account, characterId));

      const byId = new Map((await listAttempts(account)).map((attempt) => [attempt.id, attempt]));
      expect(byId.get(expired.id)?.image_path).toBeNull();
      expect(await fileExists(account, expired.imagePath)).toBe(false);
      expect(byId.get(fresh.id)?.image_path).toBe(fresh.imagePath);
      expect(await fileExists(account, fresh.imagePath)).toBe(true);
      expect(await fileExists(account, scenePath)).toBe(true);
      // Another account's expired file and row are untouched.
      expect(await fileExists(other, othersExpired.imagePath)).toBe(true);
      const { data: othersRow } = await other.client
        .from("scene_attempts")
        .select("image_path")
        .eq("id", othersExpired.id)
        .single<{ image_path: string | null }>();
      expect(othersRow?.image_path).toBe(othersExpired.imagePath);
    });

    it("never removes a path outside the user's attempts folder, even when image_path points at it", async () => {
      // The owner may update `image_path` (column grant); a path into scenes/ must not turn cleanup into a delete.
      const { account, characterId } = await accountWithCharacter("cleanup-guard");
      const scenePath = `${account.id}/scenes/${crypto.randomUUID()}.png`;
      const { error: uploadError } = await account.client.storage
        .from("images")
        .upload(scenePath, new Uint8Array([137, 80, 78, 71]), { contentType: "image/png" });
      expect(uploadError).toBeNull();
      const forged = await seedStoredAttempt(account, {
        createdAt: hoursAgo(ATTEMPT_IMAGE_RETENTION_HOURS + 1),
        withFile: false,
      });
      const { error: updateError } = await account.client
        .from("scene_attempts")
        .update({ image_path: scenePath })
        .eq("id", forged.id);
      expect(updateError).toBeNull();
      stubOpenRouter({ generate: "image", judge: "accept" });

      expectScene(await generateSceneFor(account, characterId));

      expect(await fileExists(account, scenePath)).toBe(true);
      const row = (await listAttempts(account)).find((attempt) => attempt.id === forged.id);
      expect(row?.image_path).toBeNull();
    });

    it("removes at most one batch per generation", async () => {
      const { account, characterId } = await accountWithCharacter("cleanup-batch");
      const requestId = crypto.randomUUID();
      const old = hoursAgo(ATTEMPT_IMAGE_RETENTION_HOURS + 2);
      for (let attemptNumber = 1; attemptNumber <= ATTEMPT_IMAGE_CLEANUP_BATCH + 1; attemptNumber++) {
        await seedStoredAttempt(account, { createdAt: old, requestId, attemptNumber, withFile: attemptNumber <= 2 });
      }
      // Rows without a file still need their image_path cleared; give them one that points nowhere.
      const { error: updateError } = await account.client
        .from("scene_attempts")
        .update({ image_path: `${account.id}/attempts/${requestId}/missing.png` })
        .eq("request_id", requestId)
        .is("image_path", null);
      expect(updateError).toBeNull();
      stubOpenRouter({ generate: "image", judge: "accept" });

      expectScene(await generateSceneFor(account, characterId));

      const seeded = (await listAttempts(account)).filter((attempt) => attempt.request_id === requestId);
      expect(seeded.filter((attempt) => attempt.image_path === null)).toHaveLength(ATTEMPT_IMAGE_CLEANUP_BATCH);
      expect(seeded.filter((attempt) => attempt.image_path !== null)).toHaveLength(1);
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
      // A request whose pre-stream check already saw the limit gets a JSON 429; one that passed it ends its stream
      // with `daily_limit` in `done` (S-08). Either way the outcome is the daily limit.
      for (const result of responses) {
        if (result.body) {
          expect(result.status).toBe(429);
          expect(result.body.error).toMatchObject({ kind: "daily_limit" });
        } else {
          expect(expectStreamError(result)).toMatchObject({ kind: "daily_limit" });
        }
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

      const result = await callScenesRoute(account, {
        characterIds: [zosia.id, adam.id],
        scenePrompt: SCENE_PROMPT,
      });

      const { scene } = expectScene(result);
      expect(eventTrail(result.events)).toEqual(everyRound("accepted", 1));
      expect(scene.characterNames).toEqual(["Adam", "zosia"]);
      expect(scene).toMatchObject({ verified: true, failedCharacters: [] });
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 2 });
      // The multi-character judge names each character.
      expect([...judged].sort()).toEqual(["Adam", "zosia"]);
      const { data: links, error: linksError } = await account.client
        .from("scene_characters")
        .select("character_id, position")
        .eq("scene_id", scene.id)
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

    // S-08 (context/changes/failed-characters-message/plan.md): Phase 1 auto-saved this as an unverified scene; since
    // Phase 5 it saves nothing again, and each round still reports every character's verdict.
    it("saves no scene after the cap when one character is rejected every round", async () => {
      const account = await createAccount("multi-one-rejected");
      const ala = await createCharacter(account, "Ala");
      const bob = await createCharacter(account, "Bob");
      const calls = stubOpenRouter({
        generate: "image",
        judge: (_call, characterName) => (characterName === "Bob" ? "reject" : "accept"),
      });

      const result = await callScenesRoute(account, {
        characterIds: [ala.id, bob.id],
        scenePrompt: SCENE_PROMPT,
      });

      expect(expectStreamError(result)).toEqual({ kind: "no_matching_result", message: EXHAUSTED_SEVERAL });
      expect(eventTrail(result.events)).toEqual(everyRound("rejected"));
      // Each round reports every character's verdict, with the failed feature and its evidence.
      for (const event of result.events.filter((line) => line.type === "round_result")) {
        expect(event.characters).toEqual([
          { name: "Ala", accepted: true, reasons: [] },
          { name: "Bob", accepted: false, reasons: ["outfit: different outfit"] },
        ]);
      }
      expect(calls).toEqual({ generateCalls: MAX_ATTEMPTS_PER_SCENE, judgeCalls: 2 * MAX_ATTEMPTS_PER_SCENE });
      expect(await countScenes(account)).toBe(0);
      expect(await listSceneFiles(account)).toEqual([]);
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
      expect(body?.error).toMatchObject({ kind: "character_not_found" });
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
      expect(body?.error).toMatchObject({ kind: "character_not_found" });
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
      expect(body?.error).toMatchObject({ kind: "invalid_request" });
      expect((body?.error as { fields?: Record<string, unknown> }).fields?.characterIds).toEqual(expect.any(Array));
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
      expect(body?.error).toMatchObject({ kind: "invalid_request" });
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

      const result = await callScenesRoute(
        account,
        { characterIds: [characterId], scenePrompt: SCENE_PROMPT },
        { signal: controller.signal },
      );

      expect(expectStreamError(result)).toMatchObject({ kind: "aborted" });
      expect(eventTrail(result.events)).toEqual(everyRound("rejected", 1));
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
      expect(await countScenes(account)).toBe(0);
      expect((await listAttempts(account)).map((attempt) => attempt.status)).toEqual(["rejected"]);
    });

    it("makes no further generate call once the client cancels the stream during round 1", async () => {
      // S-08: closing the tab now cancels the response stream; that must abort the loop's signal just as a closed
      // request does. Regression: the stream's cancel not wired to the signal, so all rounds keep running unread.
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { account, characterId } = await accountWithCharacter("cancelled");
      // The delay keeps round 1 in flight while the cancel lands.
      const calls = stubOpenRouter({ generate: "image", judge: "reject", generateDelayMs: 50 });

      const result = await callScenesRoute(
        account,
        { characterIds: [characterId], scenePrompt: SCENE_PROMPT },
        { cancelOn: (event) => event.type === "round_started" },
      );

      expect(result.status).toBe(200);
      expect(eventTrail(result.events)).toEqual([`started 1/${MAX_ATTEMPTS_PER_SCENE}`]);
      // The loop runs on after the reader left; it ends (and logs) once the next round's abort check fires.
      await vi.waitFor(() => {
        expect(errorSpy).toHaveBeenCalledWith(
          "[api/scenes] Scene generation failed",
          expect.objectContaining({ kind: "aborted", attempts: 1 }),
        );
      });
      expect(calls).toEqual({ generateCalls: 1, judgeCalls: 1 });
      expect(await countScenes(account)).toBe(0);
      expect(await listAttempts(account)).toHaveLength(1);
    });
  });
});
