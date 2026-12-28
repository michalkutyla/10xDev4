// Integration test for `listScenes` (scene gallery): ordering, the limit/`hasMore` cut, the embedded character
// name, batched URL signing (incl. a missing file) and cross-account isolation; and for `deleteScene`: row and
// file gone, the character becomes deletable, attempt rows kept, cross-account delete refused.
// Runs against LOCAL Supabase only (see guard below), through each account's own session (anon key + RLS).
// Rows are seeded directly as the owner with explicit `created_at`; a real PNG is uploaded only where a signed
// URL is expected. Each scenario uses its own fresh account so shared state cannot make assertions fragile.

import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deleteCharacter } from "../src/lib/services/characters";
import { deleteScene, listScenes } from "../src/lib/services/scenes";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error("SUPABASE_URL and SUPABASE_KEY must be set (e.g. in .env) to run the scene gallery test.");
}
const { hostname } = new URL(SUPABASE_URL);
if (hostname !== "127.0.0.1" && hostname !== "localhost") {
  throw new Error(`Scene gallery test only runs against local Supabase, refusing host "${hostname}".`);
}
const supabaseUrl = SUPABASE_URL;
const supabaseKey = SUPABASE_KEY;

const BUCKET = "images";
const PASSWORD = "Gallery-Test-Passw0rd!";

// A valid 1x1 transparent PNG (the bucket only accepts image MIME types).
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PNG_BYTES = Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));

type Client = ReturnType<typeof newClient>;

interface Account {
  client: Client;
  id: string;
}

interface SeedScene {
  characterId: string;
  createdAt: string;
  /** Upload a real PNG at the scene's `image_path` (default: no file). */
  withFile?: boolean;
  id?: string;
}

const accounts: Account[] = [];

function newClient() {
  return createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function signUp(label: string): Promise<Account> {
  const client = newClient();
  const email = `gallery-${label}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: PASSWORD });
  if (error) throw error;
  if (!data.user || !data.session) {
    throw new Error("signUp returned no session - disable email confirmation in local Supabase.");
  }
  const account = { client, id: data.user.id };
  accounts.push(account);
  return account;
}

/** Inserts a character row as the owner; the reference file is not needed for listing scenes. */
async function seedCharacter(account: Account, name: string): Promise<string> {
  const id = crypto.randomUUID();
  const { error } = await account.client
    .from("characters")
    .insert({ id, name, image_path: `${account.id}/references/${id}.png` });
  if (error) throw error;
  return id;
}

/**
 * Inserts a scene row as the owner, then its `scene_characters` link at position 0 (and uploads its PNG when
 * `withFile`); returns the scene id.
 */
async function seedScene(account: Account, scene: SeedScene): Promise<string> {
  const id = scene.id ?? crypto.randomUUID();
  const imagePath = `${account.id}/scenes/${id}.png`;
  if (scene.withFile) {
    const { error: uploadError } = await account.client.storage
      .from(BUCKET)
      .upload(imagePath, PNG_BYTES, { contentType: "image/png" });
    if (uploadError) throw uploadError;
  }
  const { error } = await account.client.from("scenes").insert({
    id,
    prompt: `scene ${id}`,
    image_path: imagePath,
    model: "test-model",
    created_at: scene.createdAt,
  });
  if (error) throw error;
  const { error: linkError } = await account.client
    .from("scene_characters")
    .insert({ scene_id: id, character_id: scene.characterId, position: 0 });
  if (linkError) throw linkError;
  return id;
}

/** Deletes the account's scene files and rows (links cascade), then its characters (scenes first: composite FK). */
async function cleanUp(account: Account) {
  const { data: files } = await account.client.storage.from(BUCKET).list(`${account.id}/scenes`);
  if (files && files.length > 0) {
    await account.client.storage.from(BUCKET).remove(files.map((file) => `${account.id}/scenes/${file.name}`));
  }
  await account.client.from("scenes").delete().eq("owner_id", account.id);
  await account.client.from("characters").delete().eq("owner_id", account.id);
}

afterAll(async () => {
  for (const account of accounts) {
    await cleanUp(account);
  }
});

describe("listScenes", () => {
  describe("ordering", () => {
    let account: Account;
    let olderId: string;
    let newerId: string;
    let tiedIds: string[];

    beforeAll(async () => {
      account = await signUp("order");
      const characterId = await seedCharacter(account, "Ola");
      // Not inserted in time order, so the result order must come from `created_at`, not insert order.
      newerId = await seedScene(account, { characterId, createdAt: "2026-01-03T10:00:00Z" });
      olderId = await seedScene(account, { characterId, createdAt: "2026-01-01T10:00:00Z" });
      const tiedAt = "2026-01-02T10:00:00Z";
      tiedIds = [
        await seedScene(account, { characterId, createdAt: tiedAt }),
        await seedScene(account, { characterId, createdAt: tiedAt }),
        await seedScene(account, { characterId, createdAt: tiedAt }),
      ];
    });

    it("orders by created_at desc, breaking ties by id desc", async () => {
      const page = await listScenes(account.client);
      const tiedDesc = [...tiedIds].sort().reverse();
      expect(page.scenes.map((scene) => scene.id)).toEqual([newerId, ...tiedDesc, olderId]);
      expect(page.hasMore).toBe(false);
      expect(Date.parse(page.scenes[0]?.createdAt ?? "")).toBe(Date.parse("2026-01-03T10:00:00Z"));
    });
  });

  describe("limit and hasMore", () => {
    let account: Account;
    let idsNewestFirst: string[];

    beforeAll(async () => {
      account = await signUp("limit");
      const characterId = await seedCharacter(account, "Lena");
      const ids: string[] = [];
      for (let day = 1; day <= 4; day++) {
        ids.push(await seedScene(account, { characterId, createdAt: `2026-02-0${day}T10:00:00Z` }));
      }
      idsNewestFirst = ids.reverse();
    });

    it("with limit + 1 scenes returns the limit newest and hasMore: true", async () => {
      const page = await listScenes(account.client, 3);
      expect(page.scenes.map((scene) => scene.id)).toEqual(idsNewestFirst.slice(0, 3));
      expect(page.hasMore).toBe(true);
    });

    it("with exactly limit scenes returns all of them and hasMore: false", async () => {
      const page = await listScenes(account.client, 4);
      expect(page.scenes.map((scene) => scene.id)).toEqual(idsNewestFirst);
      expect(page.hasMore).toBe(false);
    });
  });

  describe("character names and signed URLs", () => {
    let account: Account;
    let withFileId: string;
    let otherWithFileId: string;
    let missingFileId: string;

    beforeAll(async () => {
      account = await signUp("names");
      const bartek = await seedCharacter(account, "Bartek");
      const zosia = await seedCharacter(account, "Zosia");
      withFileId = await seedScene(account, { characterId: bartek, createdAt: "2026-03-03T10:00:00Z", withFile: true });
      missingFileId = await seedScene(account, { characterId: zosia, createdAt: "2026-03-02T10:00:00Z" });
      otherWithFileId = await seedScene(account, {
        characterId: zosia,
        createdAt: "2026-03-01T10:00:00Z",
        withFile: true,
      });
    });

    it("returns each scene's own character name", async () => {
      const page = await listScenes(account.client);
      expect(page.scenes.map((scene) => [scene.id, scene.characterNames])).toEqual([
        [withFileId, ["Bartek"]],
        [missingFileId, ["Zosia"]],
        [otherWithFileId, ["Zosia"]],
      ]);
      expect(page.scenes.every((scene) => scene.prompt === `scene ${scene.id}`)).toBe(true);
    });

    it("signs existing files (downloadable) and returns null for a missing file", async () => {
      const page = await listScenes(account.client);
      const byId = new Map(page.scenes.map((scene) => [scene.id, scene]));

      expect(byId.get(missingFileId)?.imageUrl).toBeNull();
      for (const id of [withFileId, otherWithFileId]) {
        const url = byId.get(id)?.imageUrl;
        if (typeof url !== "string") throw new Error(`expected a signed URL for scene ${id}`);
        const response = await fetch(url);
        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG_BYTES);
      }
    });
  });

  // S-08: an unverified scene (last rejected image saved on exhaustion) has `verified = false` links for the
  // characters the judge rejected; the gallery labels it and names them in link `position` order.
  describe("verified and failedCharacters", () => {
    let account: Account;
    let verifiedId: string;
    let unverifiedId: string;

    beforeAll(async () => {
      account = await signUp("verified");
      const ala = await seedCharacter(account, "Ala");
      const bob = await seedCharacter(account, "Bob");
      const cyl = await seedCharacter(account, "Cyl");
      verifiedId = await seedScene(account, { characterId: ala, createdAt: "2026-03-10T10:00:00Z" });
      unverifiedId = await seedScene(account, { characterId: ala, createdAt: "2026-03-11T10:00:00Z" });
      // Position 0 (Ala, from seedScene) stays verified; Bob and Cyl are inserted out of position order.
      const { error } = await account.client.from("scene_characters").insert([
        { scene_id: unverifiedId, character_id: cyl, position: 2, verified: false },
        { scene_id: unverifiedId, character_id: bob, position: 1, verified: false },
      ]);
      if (error) throw error;
    });

    it("maps the links' verified flags to verified and failedCharacters", async () => {
      const page = await listScenes(account.client);
      const byId = new Map(page.scenes.map((scene) => [scene.id, scene]));

      expect(byId.get(verifiedId)).toMatchObject({ characterNames: ["Ala"], verified: true, failedCharacters: [] });
      expect(byId.get(unverifiedId)).toMatchObject({
        characterNames: ["Ala", "Bob", "Cyl"],
        verified: false,
        failedCharacters: ["Bob", "Cyl"],
      });
    });
  });

  describe("empty account", () => {
    it("returns no scenes and hasMore: false", async () => {
      const account = await signUp("empty");
      expect(await listScenes(account.client)).toEqual({ scenes: [], hasMore: false });
    });
  });

  describe("cross-account isolation", () => {
    let a: Account;
    let b: Account;
    let aSceneIds: string[];
    let bSceneId: string;

    beforeAll(async () => {
      a = await signUp("iso-a");
      b = await signUp("iso-b");
      const aCharacter = await seedCharacter(a, "Ada");
      aSceneIds = [
        await seedScene(a, { characterId: aCharacter, createdAt: "2026-04-01T10:00:00Z" }),
        await seedScene(a, { characterId: aCharacter, createdAt: "2026-04-02T10:00:00Z" }),
      ];
      const bCharacter = await seedCharacter(b, "Bea");
      bSceneId = await seedScene(b, { characterId: bCharacter, createdAt: "2026-04-03T10:00:00Z" });
    });

    it("A sees its own scenes (positive control)", async () => {
      const page = await listScenes(a.client);
      expect(page.scenes.map((scene) => scene.id).sort()).toEqual([...aSceneIds].sort());
    });

    it("B sees only its own scene, none of A's", async () => {
      const page = await listScenes(b.client);
      expect(page.scenes.map((scene) => scene.id)).toEqual([bSceneId]);
      expect(page.scenes[0]?.characterNames).toEqual(["Bea"]);
      expect(page.hasMore).toBe(false);
    });
  });
});

/** Inserts `count` attempt rows for the scene request (`request_id` = scene id), as the owner. */
async function seedAttempts(account: Account, requestId: string, count: number) {
  const rows = Array.from({ length: count }, (_, index) => ({
    request_id: requestId,
    attempt_number: index + 1,
    generator_model: "test-model",
  }));
  const { error } = await account.client.from("scene_attempts").insert(rows);
  if (error) throw error;
}

async function countAttempts(account: Account, requestId: string): Promise<number> {
  const { count, error } = await account.client
    .from("scene_attempts")
    .select("id", { count: "exact", head: true })
    .eq("request_id", requestId);
  if (error) throw error;
  return count ?? 0;
}

async function sceneRowExists(account: Account, id: string): Promise<boolean> {
  const { data, error } = await account.client.from("scenes").select("id").eq("id", id);
  if (error) throw error;
  return data.length === 1;
}

describe("deleteScene", () => {
  describe("own scene", () => {
    let account: Account;
    let characterId: string;
    let deletedId: string;
    let keptId: string;

    beforeAll(async () => {
      account = await signUp("del-own");
      characterId = await seedCharacter(account, "Dora");
      keptId = await seedScene(account, { characterId, createdAt: "2026-05-01T10:00:00Z", withFile: true });
      deletedId = await seedScene(account, { characterId, createdAt: "2026-05-02T10:00:00Z", withFile: true });
      await seedAttempts(account, deletedId, 2);
    });

    it("removes the row and the file, and listScenes no longer returns it", async () => {
      expect(await countAttempts(account, deletedId)).toBe(2);
      // Positive control: the file is there before the delete, so the check below can't pass vacuously.
      const { error: beforeError } = await account.client.storage
        .from(BUCKET)
        .download(`${account.id}/scenes/${deletedId}.png`);
      expect(beforeError).toBeNull();

      expect(await deleteScene(account.client, deletedId)).toEqual({ ok: true });

      expect(await sceneRowExists(account, deletedId)).toBe(false);
      const { error: downloadError } = await account.client.storage
        .from(BUCKET)
        .download(`${account.id}/scenes/${deletedId}.png`);
      expect(downloadError).not.toBeNull();
      const page = await listScenes(account.client);
      expect(page.scenes.map((scene) => scene.id)).toEqual([keptId]);
    });

    it("keeps the scene_attempts rows of the deleted request", async () => {
      expect(await countAttempts(account, deletedId)).toBe(2);
    });

    it("returns not_found for an already deleted scene", async () => {
      expect(await deleteScene(account.client, deletedId)).toMatchObject({ ok: false, kind: "not_found" });
    });

    it("lets deleteCharacter succeed once the character's last scene is deleted", async () => {
      expect(await deleteCharacter(account.client, characterId)).toMatchObject({ ok: false, kind: "has_scenes" });
      expect(await deleteScene(account.client, keptId)).toEqual({ ok: true });
      expect(await deleteCharacter(account.client, characterId)).toEqual({ ok: true });
    });
  });

  describe("cross-account", () => {
    let a: Account;
    let b: Account;
    let aSceneId: string;

    beforeAll(async () => {
      a = await signUp("del-iso-a");
      b = await signUp("del-iso-b");
      const aCharacter = await seedCharacter(a, "Ala");
      aSceneId = await seedScene(a, { characterId: aCharacter, createdAt: "2026-06-01T10:00:00Z", withFile: true });
    });

    it("B deleting A's scene gets not_found, and A's row and file stay", async () => {
      expect(await deleteScene(b.client, aSceneId)).toMatchObject({ ok: false, kind: "not_found" });

      expect(await sceneRowExists(a, aSceneId)).toBe(true);
      const { data: blob, error } = await a.client.storage.from(BUCKET).download(`${a.id}/scenes/${aSceneId}.png`);
      expect(error).toBeNull();
      if (!blob) throw new Error("expected A's scene file to download");
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(PNG_BYTES);
    });
  });
});
