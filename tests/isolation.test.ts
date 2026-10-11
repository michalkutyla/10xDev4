// Cross-account isolation test: proves that RLS on user-owned tables and the storage policies on the
// `images` bucket keep one account's data invisible and immutable to another account and to anonymous users.
// Runs against LOCAL Supabase only (see guard below). Every negative case has a positive control in the same run,
// so a broken setup cannot make the negative checks pass vacuously.
//
// Note: RLS denies silently on select/update/delete (empty result, no error), and storage `remove` of a foreign
// object "succeeds" with empty data - so those cases are asserted on returned rows and on a re-read as the owner.
// Only an insert that violates a `with check` policy returns an error (Postgres code 42501).
// A unique-index violation (e.g. a duplicate character name for the same owner) returns Postgres code 23505.
// A foreign-key violation (e.g. a scene referencing another owner's character) returns 23503, and a check
// constraint violation (e.g. an empty scene prompt) returns 23514.

import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error("SUPABASE_URL and SUPABASE_KEY must be set (e.g. in .env) to run the isolation test.");
}
const { hostname } = new URL(SUPABASE_URL);
if (hostname !== "127.0.0.1" && hostname !== "localhost") {
  throw new Error(`Isolation test only runs against local Supabase, refusing host "${hostname}".`);
}
const supabaseUrl = SUPABASE_URL;
const supabaseKey = SUPABASE_KEY;

const BUCKET = "images";
const PASSWORD = "Isolation-Test-Passw0rd!";
const ORIGINAL_NOTE = "owned by A";
// `images` bucket file_size_limit (4 MB), set in the characters migration.
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

// A valid 1x1 transparent PNG (the bucket only accepts image MIME types).
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PNG_BYTES = Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));

type Client = ReturnType<typeof newClient>;

interface Account {
  client: Client;
  id: string;
}

function newClient() {
  return createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function signUp(label: string): Promise<Account> {
  const client = newClient();
  const email = `isolation-${label}-${Date.now()}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: PASSWORD });
  if (error) throw error;
  if (!data.user || !data.session) {
    throw new Error("signUp returned no session - disable email confirmation in local Supabase.");
  }
  return { client, id: data.user.id };
}

function uploadPng(client: Client, path: string, upsert = false) {
  return client.storage.from(BUCKET).upload(path, PNG_BYTES, { contentType: "image/png", upsert });
}

describe("cross-account isolation", () => {
  let a: Account;
  let b: Account;
  let anon: Client;
  let rowId: string;
  let aPath: string;

  async function readRowAsA() {
    const { data, error } = await a.client.from("isolation_probe").select("id, owner_id, note").eq("id", rowId);
    expect(error).toBeNull();
    return data;
  }

  async function expectADownloads(path: string) {
    const { data, error } = await a.client.storage.from(BUCKET).download(path);
    expect(error).toBeNull();
    expect(data?.size).toBe(PNG_BYTES.length);
  }

  beforeAll(async () => {
    a = await signUp("a");
    b = await signUp("b");
    anon = newClient();

    const { data: row, error: insertError } = await a.client
      .from("isolation_probe")
      .insert({ note: ORIGINAL_NOTE })
      .select("id")
      .single<{ id: string }>();
    if (insertError) throw insertError;
    rowId = row.id;

    aPath = `${a.id}/references/probe.png`;
    const { error: uploadError } = await uploadPng(a.client, aPath);
    if (uploadError) throw uploadError;
  });

  describe("table isolation_probe", () => {
    it("owner A can read its row (positive control)", async () => {
      expect(await readRowAsA()).toEqual([{ id: rowId, owner_id: a.id, note: ORIGINAL_NOTE }]);
    });

    it("B cannot select A's row", async () => {
      const { data, error } = await b.client.from("isolation_probe").select("id").eq("id", rowId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("B cannot update A's row", async () => {
      const { data, error } = await b.client
        .from("isolation_probe")
        .update({ note: "hijacked by B" })
        .eq("id", rowId)
        .select();
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readRowAsA()).toEqual([{ id: rowId, owner_id: a.id, note: ORIGINAL_NOTE }]);
    });

    it("B cannot delete A's row", async () => {
      const { data, error } = await b.client.from("isolation_probe").delete().eq("id", rowId).select();
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readRowAsA()).toHaveLength(1);
    });

    it("B cannot insert a row owned by A", async () => {
      const { error } = await b.client.from("isolation_probe").insert({ owner_id: a.id, note: "forged by B" });
      expect(error?.code).toBe("42501");
    });

    it("anonymous user cannot select A's row", async () => {
      const { data, error } = await anon.from("isolation_probe").select("id").eq("id", rowId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readRowAsA()).toHaveLength(1);
    });
  });

  describe("table characters", () => {
    const CHARACTER_NAME = "Bartek";
    let characterId: string;

    // The table cases need no real file; `image_path` only has to look like `<uid>/references/<uuid>.png`.
    function insertCharacter(account: Account, name: string) {
      return account.client
        .from("characters")
        .insert({ name, image_path: `${account.id}/references/${crypto.randomUUID()}.png` })
        .select("id")
        .single<{ id: string }>();
    }

    async function readCharacterAsA() {
      const { data, error } = await a.client.from("characters").select("id, owner_id, name").eq("id", characterId);
      expect(error).toBeNull();
      return data;
    }

    beforeAll(async () => {
      const { data, error } = await insertCharacter(a, CHARACTER_NAME);
      if (error) throw error;
      characterId = data.id;
    });

    it("owner A can read its row (positive control)", async () => {
      expect(await readCharacterAsA()).toEqual([{ id: characterId, owner_id: a.id, name: CHARACTER_NAME }]);
    });

    it("B cannot select A's row", async () => {
      const { data, error } = await b.client.from("characters").select("id").eq("id", characterId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("B cannot update A's row", async () => {
      const { data, error } = await b.client
        .from("characters")
        .update({ name: "Hijacked" })
        .eq("id", characterId)
        .select();
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readCharacterAsA()).toEqual([{ id: characterId, owner_id: a.id, name: CHARACTER_NAME }]);
    });

    it("B cannot delete A's row", async () => {
      const { data, error } = await b.client.from("characters").delete().eq("id", characterId).select();
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readCharacterAsA()).toHaveLength(1);
    });

    it("B cannot insert a row owned by A", async () => {
      const { error } = await b.client.from("characters").insert({
        owner_id: a.id,
        name: "Forged",
        image_path: `${a.id}/references/${crypto.randomUUID()}.png`,
      });
      expect(error?.code).toBe("42501");
    });

    it("anonymous user cannot select A's row", async () => {
      const { data, error } = await anon.from("characters").select("id").eq("id", characterId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readCharacterAsA()).toHaveLength(1);
    });

    it("A cannot have two characters whose names differ only by case", async () => {
      // A already owns "Bartek" (inserted in beforeAll).
      const { error } = await insertCharacter(a, CHARACTER_NAME.toLowerCase());
      expect(error?.code).toBe("23505");
    });

    it("B can use a name A already has (uniqueness is per owner)", async () => {
      const { error } = await insertCharacter(b, CHARACTER_NAME);
      expect(error).toBeNull();
    });
  });

  describe("table scenes", () => {
    const PROMPT = "Bartek rides a dragon over the city";
    const MODEL = "test-model";
    let aCharacterId: string;
    let sceneId: string;

    // The table cases need no real file; `image_path` only has to look like `<uid>/scenes/<uuid>.png`.
    function insertScene(account: Account, characterId: string, prompt: string) {
      return account.client
        .from("scenes")
        .insert({
          character_id: characterId,
          prompt,
          image_path: `${account.id}/scenes/${crypto.randomUUID()}.png`,
          model: MODEL,
        })
        .select("id")
        .single<{ id: string }>();
    }

    async function readSceneAsA() {
      const { data, error } = await a.client
        .from("scenes")
        .select("id, owner_id, character_id, prompt")
        .eq("id", sceneId);
      expect(error).toBeNull();
      return data;
    }

    beforeAll(async () => {
      const { data: character, error: characterError } = await a.client
        .from("characters")
        .insert({ name: "Scene Hero", image_path: `${a.id}/references/${crypto.randomUUID()}.png` })
        .select("id")
        .single<{ id: string }>();
      if (characterError) throw characterError;
      aCharacterId = character.id;

      const { data: scene, error: sceneError } = await insertScene(a, aCharacterId, PROMPT);
      if (sceneError) throw sceneError;
      sceneId = scene.id;
    });

    it("owner A can read its row (positive control)", async () => {
      expect(await readSceneAsA()).toEqual([
        { id: sceneId, owner_id: a.id, character_id: aCharacterId, prompt: PROMPT },
      ]);
    });

    it("B cannot select A's row", async () => {
      const { data, error } = await b.client.from("scenes").select("id").eq("id", sceneId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("B cannot update A's row", async () => {
      const { data, error } = await b.client
        .from("scenes")
        .update({ prompt: "hijacked by B" })
        .eq("id", sceneId)
        .select();
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readSceneAsA()).toEqual([
        { id: sceneId, owner_id: a.id, character_id: aCharacterId, prompt: PROMPT },
      ]);
    });

    it("B cannot delete A's row", async () => {
      const { data, error } = await b.client.from("scenes").delete().eq("id", sceneId).select();
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readSceneAsA()).toHaveLength(1);
    });

    it("B cannot insert a row owned by A", async () => {
      const { error } = await b.client.from("scenes").insert({
        owner_id: a.id,
        character_id: aCharacterId,
        prompt: "forged by B",
        image_path: `${a.id}/scenes/${crypto.randomUUID()}.png`,
        model: MODEL,
      });
      expect(error?.code).toBe("42501");
    });

    it("anonymous user cannot select A's row", async () => {
      const { data, error } = await anon.from("scenes").select("id").eq("id", sceneId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readSceneAsA()).toHaveLength(1);
    });

    it("B cannot insert a scene that references A's character", async () => {
      // owner_id defaults to B, so the composite FK (character_id, owner_id) finds no character owned by B.
      // FK checks bypass RLS - without the composite key this insert would succeed.
      const { error } = await insertScene(b, aCharacterId, "B borrows A's character");
      expect(error?.code).toBe("23503");
    });

    it("A cannot insert an empty prompt", async () => {
      const { error } = await insertScene(a, aCharacterId, "");
      expect(error?.code).toBe("23514");
    });

    it("A cannot insert a prompt longer than 1000 characters", async () => {
      const { error } = await insertScene(a, aCharacterId, "x".repeat(1001));
      expect(error?.code).toBe("23514");
    });
  });

  describe("table scene_attempts", () => {
    // Deviation from the owner_id template: no delete policy, update limited by column grants to the outcome
    // columns. Disallowed column updates and deletes fail with 42501 (privilege), not silently (RLS).
    const GENERATOR_MODEL = "test-generator";
    let attemptId: string;
    let attemptCreatedAt: string;

    async function readAttemptAsA() {
      const { data, error } = await a.client
        .from("scene_attempts")
        .select("id, owner_id, status, cost_usd, created_at")
        .eq("id", attemptId);
      expect(error).toBeNull();
      return data;
    }

    beforeAll(async () => {
      const { data, error } = await a.client
        .from("scene_attempts")
        .insert({ request_id: crypto.randomUUID(), attempt_number: 1, generator_model: GENERATOR_MODEL })
        .select("id, created_at")
        .single<{ id: string; created_at: string }>();
      if (error) throw error;
      attemptId = data.id;
      attemptCreatedAt = data.created_at;
    });

    it("owner A can read its row (positive control)", async () => {
      expect(await readAttemptAsA()).toEqual([
        { id: attemptId, owner_id: a.id, status: "pending", cost_usd: null, created_at: attemptCreatedAt },
      ]);
    });

    it("B cannot select A's row", async () => {
      const { data, error } = await b.client.from("scene_attempts").select("id").eq("id", attemptId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    });

    it("B cannot update A's row", async () => {
      // `status` is a granted column, so this reaches RLS and is denied silently.
      const { data, error } = await b.client
        .from("scene_attempts")
        .update({ status: "failed" })
        .eq("id", attemptId)
        .select();
      expect(error).toBeNull();
      expect(data).toEqual([]);
      const rows = await readAttemptAsA();
      expect(rows).toHaveLength(1);
      expect(rows?.[0].owner_id).toBe(a.id);
      expect(rows?.[0].status).not.toBe("failed");
    });

    it("B cannot insert a row owned by A", async () => {
      const { error } = await b.client.from("scene_attempts").insert({
        owner_id: a.id,
        request_id: crypto.randomUUID(),
        attempt_number: 1,
        generator_model: GENERATOR_MODEL,
      });
      expect(error?.code).toBe("42501");
    });

    it("anonymous user cannot select A's row", async () => {
      const { data, error } = await anon.from("scene_attempts").select("id").eq("id", attemptId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
      expect(await readAttemptAsA()).toHaveLength(1);
    });

    it("A can update status and cost_usd on its own row", async () => {
      const { data, error } = await a.client
        .from("scene_attempts")
        .update({ status: "rejected", cost_usd: 0.04 })
        .eq("id", attemptId)
        .select("id");
      expect(error).toBeNull();
      expect(data).toEqual([{ id: attemptId }]);
      expect(await readAttemptAsA()).toEqual([
        { id: attemptId, owner_id: a.id, status: "rejected", cost_usd: 0.04, created_at: attemptCreatedAt },
      ]);
    });

    it("A cannot rewrite created_at on its own row (would reset the daily cap)", async () => {
      const { error } = await a.client
        .from("scene_attempts")
        .update({ created_at: "2000-01-01T00:00:00Z" })
        .eq("id", attemptId);
      expect(error?.code).toBe("42501");
      const rows = await readAttemptAsA();
      expect(rows?.[0].created_at).toBe(attemptCreatedAt);
    });

    it("A cannot change owner_id on its own row", async () => {
      const { error } = await a.client.from("scene_attempts").update({ owner_id: b.id }).eq("id", attemptId);
      expect(error?.code).toBe("42501");
      const rows = await readAttemptAsA();
      expect(rows?.[0].owner_id).toBe(a.id);
    });

    it("A cannot delete its own row", async () => {
      const { error } = await a.client.from("scene_attempts").delete().eq("id", attemptId);
      expect(error?.code).toBe("42501");
      expect(await readAttemptAsA()).toHaveLength(1);
    });
  });

  describe("storage bucket images", () => {
    it("owner A can download its object (positive control)", async () => {
      await expectADownloads(aPath);
    });

    it("B cannot download A's object", async () => {
      const { data, error } = await b.client.storage.from(BUCKET).download(aPath);
      expect(error).not.toBeNull();
      expect(data).toBeNull();
    });

    it("B cannot list A's folder", async () => {
      const { data: bList, error: bError } = await b.client.storage.from(BUCKET).list(`${a.id}/references`);
      expect(bError).toBeNull();
      expect(bList).toEqual([]);

      const { data: aList, error: aError } = await a.client.storage.from(BUCKET).list(`${a.id}/references`);
      expect(aError).toBeNull();
      expect(aList?.map((object) => object.name)).toContain("probe.png");
    });

    it("B cannot overwrite A's object (upsert)", async () => {
      const { error } = await uploadPng(b.client, aPath, true);
      expect(error).not.toBeNull();
      await expectADownloads(aPath);
    });

    it("B cannot remove A's object", async () => {
      // A foreign remove "succeeds" with no rows affected; the proof is that A can still download it.
      await b.client.storage.from(BUCKET).remove([aPath]);
      await expectADownloads(aPath);
    });

    it("anonymous user cannot download A's object", async () => {
      const { data, error } = await anon.storage.from(BUCKET).download(aPath);
      expect(error).not.toBeNull();
      expect(data).toBeNull();
      await expectADownloads(aPath);
    });

    it("B can upload only into its own folder", async () => {
      const { error: foreignError } = await uploadPng(b.client, `${a.id}/references/from-b.png`);
      expect(foreignError).not.toBeNull();

      const bPath = `${b.id}/references/probe.png`;
      const { error: ownError } = await uploadPng(b.client, bPath);
      expect(ownError).toBeNull();
      const { data, error } = await b.client.storage.from(BUCKET).download(bPath);
      expect(error).toBeNull();
      expect(data?.size).toBe(PNG_BYTES.length);
    });

    it("A cannot move its own object into B's folder", async () => {
      const sourcePath = `${a.id}/references/move-source.png`;
      const { error: uploadError } = await uploadPng(a.client, sourcePath);
      expect(uploadError).toBeNull();

      const { error: moveError } = await a.client.storage.from(BUCKET).move(sourcePath, `${b.id}/references/moved.png`);
      expect(moveError).not.toBeNull();
      await expectADownloads(sourcePath);
    });

    it("A's scenes object is readable by A but not by B", async () => {
      const scenePath = `${a.id}/scenes/${crypto.randomUUID()}.png`;
      const { error: uploadError } = await uploadPng(a.client, scenePath);
      expect(uploadError).toBeNull();
      await expectADownloads(scenePath);

      const { data, error } = await b.client.storage.from(BUCKET).download(scenePath);
      expect(error).not.toBeNull();
      expect(data).toBeNull();
    });

    it("A cannot upload an object larger than the 4 MB bucket limit", async () => {
      // Only the size matters here: the bucket rejects it on file_size_limit before looking at the content.
      const oversized = new Uint8Array(MAX_UPLOAD_BYTES + 1);
      const path = `${a.id}/references/oversized.png`;
      const { error } = await a.client.storage.from(BUCKET).upload(path, oversized, { contentType: "image/png" });
      expect(error).not.toBeNull();

      const { data: aList, error: listError } = await a.client.storage.from(BUCKET).list(`${a.id}/references`);
      expect(listError).toBeNull();
      expect(aList?.map((object) => object.name)).not.toContain("oversized.png");
    });
  });
});
