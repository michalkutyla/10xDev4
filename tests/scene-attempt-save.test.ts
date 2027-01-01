// Route-level integration tests for `POST /api/scenes/attempts/[id]/save` (S-08 Phase 5): the real route and
// services against LOCAL Supabase (see `tests/support/route-harness.ts`). The happy path first generates through
// the real `POST /api/scenes` (OpenRouter stubbed), so the saved attempt is exactly what the loop stored; the
// refusals use seeded attempt rows. Every test uses fresh accounts (attempt rows cannot be deleted).

import { afterEach, describe, expect, it, vi } from "vitest";

import { MAX_ATTEMPTS_PER_SCENE } from "../src/lib/scenes-constants";
import type { GeneratedSceneResult } from "../src/types";
import {
  type Account,
  callSaveAttemptRoute,
  callScenesRoute,
  countScenes,
  createAccount,
  createCharacter,
  fileExists,
  listAttempts,
  listSceneFiles,
  seedStoredAttempt,
  stubOpenRouter,
} from "./support/route-harness";

const SCENE_PROMPT = "Ala and Bob fly a kite on the beach";
const REJECTED_RESULTS = [{ name: "Ala", accepted: false, reasons: ["outfit: different outfit"] }];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A fresh account with one character named `Ala`, and a stored rejected attempt that judged Ala. */
async function accountWithRejectedAttempt(label: string) {
  const account = await createAccount(label);
  const ala = await createCharacter(account, "Ala");
  const attempt = await seedStoredAttempt(account, { characterResults: REJECTED_RESULTS });
  return { account, ala, attempt };
}

function saveBody(characterIds: string[]) {
  return { characterIds, scenePrompt: SCENE_PROMPT };
}

function errorKind(body: Record<string, unknown>): unknown {
  return (body.error as { kind?: unknown } | undefined)?.kind;
}

async function sceneIds(account: Account): Promise<string[]> {
  const { data, error } = await account.client.from("scenes").select("id");
  if (error) throw error;
  return data.map((row: { id: string }) => row.id);
}

describe("POST /api/scenes/attempts/[id]/save", () => {
  it("saves a rejected attempt of an exhausted request as a Not verified scene (positive control)", async () => {
    const account = await createAccount("save-happy");
    const ala = await createCharacter(account, "Ala");
    const bob = await createCharacter(account, "Bob");
    stubOpenRouter({ generate: "image", judge: (_call, name) => (name === "Bob" ? "reject" : "accept") });
    const generated = await callScenesRoute(account, saveBody([bob.id, ala.id]));
    expect(generated.done).toMatchObject({ ok: false, error: { kind: "no_matching_result" } });
    expect(await countScenes(account)).toBe(0);
    const attempts = await listAttempts(account);
    expect(attempts).toHaveLength(MAX_ATTEMPTS_PER_SCENE);
    const second = attempts[1];
    if (!second.image_path) throw new Error("attempt 2 has no stored image");

    const { status, body } = await callSaveAttemptRoute(account, second.id, saveBody([bob.id, ala.id]));

    expect(status).toBe(201);
    const scene = body.scene as GeneratedSceneResult;
    expect(scene).toEqual({
      id: second.id,
      characterNames: ["Ala", "Bob"],
      prompt: SCENE_PROMPT,
      imageUrl: expect.any(String) as unknown,
      createdAt: expect.any(String) as unknown,
      verified: false,
      failedCharacters: ["Bob"],
    });
    const { data: links, error: linksError } = await account.client
      .from("scene_characters")
      .select("character_id, position, verified")
      .eq("scene_id", second.id)
      .order("position", { ascending: true });
    expect(linksError).toBeNull();
    expect(links).toEqual([
      { character_id: ala.id, position: 0, verified: true },
      { character_id: bob.id, position: 1, verified: false },
    ]);
    // The scene has its own copy under scenes/; the attempt file stays for the cleanup.
    expect(await listSceneFiles(account)).toEqual([`${second.id}.png`]);
    expect(await fileExists(account, second.image_path)).toBe(true);
    const { data: row, error: rowError } = await account.client
      .from("scenes")
      .select("image_path, cost_usd")
      .eq("id", second.id)
      .single<{ image_path: string; cost_usd: number | null }>();
    expect(rowError).toBeNull();
    expect(row?.image_path).toBe(`${account.id}/scenes/${second.id}.png`);
    // The request's total: MAX_ATTEMPTS_PER_SCENE rounds x (generate 0.01 + 2 judges x 0.004).
    expect(row?.cost_usd).toBeCloseTo(MAX_ATTEMPTS_PER_SCENE * 0.018);
  });

  it("returns 409 already_saved for a second save of the same attempt, keeping one scene", async () => {
    const { account, ala, attempt } = await accountWithRejectedAttempt("save-twice");
    expect((await callSaveAttemptRoute(account, attempt.id, saveBody([ala.id]))).status).toBe(201);

    const { status, body } = await callSaveAttemptRoute(account, attempt.id, saveBody([ala.id]));

    expect(status).toBe(409);
    expect(errorKind(body)).toBe("already_saved");
    expect(await sceneIds(account)).toEqual([attempt.id]);
    expect(await listSceneFiles(account)).toEqual([`${attempt.id}.png`]);
  });

  it("returns 409 already_saved for an accepted attempt", async () => {
    const account = await createAccount("save-accepted");
    const ala = await createCharacter(account, "Ala");
    const attempt = await seedStoredAttempt(account, {
      status: "accepted",
      characterResults: [{ name: "Ala", accepted: true, reasons: [] }],
    });

    const { status, body } = await callSaveAttemptRoute(account, attempt.id, saveBody([ala.id]));

    expect(status).toBe(409);
    expect(errorKind(body)).toBe("already_saved");
    expect(await countScenes(account)).toBe(0);
  });

  it("returns 404 attempt_not_found for an unknown id and for a non-uuid id", async () => {
    const { account, ala } = await accountWithRejectedAttempt("save-unknown");

    const unknown = await callSaveAttemptRoute(account, crypto.randomUUID(), saveBody([ala.id]));
    const malformed = await callSaveAttemptRoute(account, "not-a-uuid", saveBody([ala.id]));

    expect(unknown.status).toBe(404);
    expect(errorKind(unknown.body)).toBe("attempt_not_found");
    expect(malformed.status).toBe(404);
    expect(errorKind(malformed.body)).toBe("attempt_not_found");
    expect(await countScenes(account)).toBe(0);
  });

  it("returns 404 attempt_not_found for a failed attempt (no judged image)", async () => {
    const account = await createAccount("save-failed");
    const ala = await createCharacter(account, "Ala");
    const attempt = await seedStoredAttempt(account, { status: "failed", withFile: false });

    const { status, body } = await callSaveAttemptRoute(account, attempt.id, saveBody([ala.id]));

    expect(status).toBe(404);
    expect(errorKind(body)).toBe("attempt_not_found");
  });

  it("returns 410 attempt_expired when the attempt's image was cleaned up", async () => {
    const account = await createAccount("save-expired");
    const ala = await createCharacter(account, "Ala");
    const attempt = await seedStoredAttempt(account, { characterResults: REJECTED_RESULTS, withFile: false });

    const { status, body } = await callSaveAttemptRoute(account, attempt.id, saveBody([ala.id]));

    expect(status).toBe(410);
    expect(errorKind(body)).toBe("attempt_expired");
    expect(await countScenes(account)).toBe(0);
  });

  it("returns 410 attempt_expired when image_path is set but the file is gone", async () => {
    const { account, ala, attempt } = await accountWithRejectedAttempt("save-file-gone");
    const { error: removeError } = await account.client.storage.from("images").remove([attempt.imagePath]);
    expect(removeError).toBeNull();

    const { status, body } = await callSaveAttemptRoute(account, attempt.id, saveBody([ala.id]));

    expect(status).toBe(410);
    expect(errorKind(body)).toBe("attempt_expired");
    expect(await countScenes(account)).toBe(0);
    expect(await listSceneFiles(account)).toEqual([]);
  });

  it("returns 400 invalid_request when the characters' names differ from the attempt's", async () => {
    const { account, attempt } = await accountWithRejectedAttempt("save-mismatch");
    const zoe = await createCharacter(account, "Zoe");

    const { status, body } = await callSaveAttemptRoute(account, attempt.id, saveBody([zoe.id]));

    expect(status).toBe(400);
    expect(errorKind(body)).toBe("invalid_request");
    expect(await countScenes(account)).toBe(0);
    expect(await listSceneFiles(account)).toEqual([]);
  });

  it("returns 400 invalid_request for a malformed body", async () => {
    const { account, attempt } = await accountWithRejectedAttempt("save-bad-body");

    const { status, body } = await callSaveAttemptRoute(account, attempt.id, { characterIds: [] });

    expect(status).toBe(400);
    expect(errorKind(body)).toBe("invalid_request");
  });

  it("returns 401 for an anonymous request", async () => {
    const { attempt } = await accountWithRejectedAttempt("save-anon-owner");

    const { status, body } = await callSaveAttemptRoute(null, attempt.id, saveBody([crypto.randomUUID()]));

    expect(status).toBe(401);
    expect(errorKind(body)).toBe("unauthorized");
  });

  // Isolation (S-08 Phase 5): the attempt and the character resolve under RLS, so B can neither save A's attempt
  // nor use A's character to save B's own.
  it("B cannot save A's attempt: 404, and no scene appears for either account", async () => {
    const { account: a, attempt } = await accountWithRejectedAttempt("save-owner");
    const b = await createAccount("save-intruder");
    const bAla = await createCharacter(b, "Ala");

    const { status, body } = await callSaveAttemptRoute(b, attempt.id, saveBody([bAla.id]));

    expect(status).toBe(404);
    expect(errorKind(body)).toBe("attempt_not_found");
    expect(await countScenes(a)).toBe(0);
    expect(await countScenes(b)).toBe(0);
    expect(await listSceneFiles(b)).toEqual([]);
    // Positive control: A can save it.
    const aAla = (await a.client.from("characters").select("id").single<{ id: string }>()).data;
    expect((await callSaveAttemptRoute(a, attempt.id, saveBody([aAla?.id ?? ""]))).status).toBe(201);
  });

  it("B cannot save its own attempt with A's character: 400", async () => {
    const { ala: aAla } = await accountWithRejectedAttempt("save-char-owner");
    const { account: b, attempt } = await accountWithRejectedAttempt("save-char-intruder");

    const { status, body } = await callSaveAttemptRoute(b, attempt.id, saveBody([aAla.id]));

    expect(status).toBe(400);
    expect(errorKind(body)).toBe("invalid_request");
    expect(await countScenes(b)).toBe(0);
  });
});
