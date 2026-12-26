// Integration test for the single-character services (S-05): `getCharacter`, `replaceCharacterReference`,
// `renameCharacter` and `deleteCharacter`. Checks that rows and files stay consistent (one reference file per
// character, the old file gone after an extension change, the file removed after a delete, nothing removed when a
// delete is blocked by scenes) and that another account gets `not_found` everywhere while the owner's data stays.
// Runs against LOCAL Supabase only (see guard below), through each account's own session (anon key + RLS).
// RLS denies silently on select/update/delete, so the cross-account cases are asserted on a re-read as the owner.
// Each scenario uses its own fresh account so shared state cannot make assertions fragile.

import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteCharacter,
  getCharacter,
  renameCharacter,
  replaceCharacterReference,
} from "../src/lib/services/characters";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error("SUPABASE_URL and SUPABASE_KEY must be set (e.g. in .env) to run the character edit test.");
}
const { hostname } = new URL(SUPABASE_URL);
if (hostname !== "127.0.0.1" && hostname !== "localhost") {
  throw new Error(`Character edit test only runs against local Supabase, refusing host "${hostname}".`);
}
const supabaseUrl = SUPABASE_URL;
const supabaseKey = SUPABASE_KEY;

const BUCKET = "images";
const PASSWORD = "Character-Edit-Passw0rd!";

function decode(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

// A valid 1x1 transparent PNG (the bucket only accepts image MIME types).
const PNG_BYTES = decode(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
);
// A different valid 1x1 PNG (opaque red), so a same-extension replace is observable in the downloaded bytes.
const RED_PNG_BYTES = decode(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
);
// A valid 1x1 baseline JPEG.
const JPEG_BYTES = decode(
  "/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A7iiiiv8AQA+XP//Z",
);

type Client = ReturnType<typeof newClient>;

interface Account {
  client: Client;
  id: string;
}

const accounts: Account[] = [];

function newClient() {
  return createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function signUp(label: string): Promise<Account> {
  const client = newClient();
  const email = `character-edit-${label}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const { data, error } = await client.auth.signUp({ email, password: PASSWORD });
  if (error) throw error;
  if (!data.user || !data.session) {
    throw new Error("signUp returned no session - disable email confirmation in local Supabase.");
  }
  const account = { client, id: data.user.id };
  accounts.push(account);
  return account;
}

/** Uploads a real PNG reference and inserts the character row as the owner; returns the id and image path. */
async function seedCharacter(account: Account, name: string): Promise<{ id: string; imagePath: string }> {
  const id = crypto.randomUUID();
  const imagePath = `${account.id}/references/${id}.png`;
  const { error: uploadError } = await account.client.storage
    .from(BUCKET)
    .upload(imagePath, PNG_BYTES, { contentType: "image/png" });
  if (uploadError) throw uploadError;
  const { error } = await account.client.from("characters").insert({ id, name, image_path: imagePath });
  if (error) throw error;
  return { id, imagePath };
}

/**
 * Inserts a scene row as the owner, then one `scene_characters` link per character in position order (no file:
 * only the rows matter here).
 */
async function seedScene(account: Account, ...characterIds: string[]): Promise<void> {
  const id = crypto.randomUUID();
  const { error } = await account.client.from("scenes").insert({
    id,
    prompt: `scene ${id}`,
    image_path: `${account.id}/scenes/${id}.png`,
    model: "test-model",
  });
  if (error) throw error;
  const { error: linkError } = await account.client
    .from("scene_characters")
    .insert(characterIds.map((characterId, position) => ({ scene_id: id, character_id: characterId, position })));
  if (linkError) throw linkError;
}

async function readRow(account: Account, id: string) {
  const { data, error } = await account.client.from("characters").select("id, name, image_path").eq("id", id);
  expect(error).toBeNull();
  return data ?? [];
}

async function download(account: Account, path: string) {
  return account.client.storage.from(BUCKET).download(path);
}

async function expectDownloads(account: Account, path: string, bytes: Uint8Array<ArrayBuffer>) {
  const { data, error } = await download(account, path);
  expect(error).toBeNull();
  if (!data) throw new Error(`expected ${path} to download`);
  expect(new Uint8Array(await data.arrayBuffer())).toEqual(bytes);
}

async function expectMissing(account: Account, path: string) {
  const { data, error } = await download(account, path);
  expect(data).toBeNull();
  expect(error).not.toBeNull();
}

/** Names of the files under `<uid>/references/` (optionally only those of one character id). */
async function listReferences(account: Account, characterId?: string): Promise<string[]> {
  const { data, error } = await account.client.storage.from(BUCKET).list(`${account.id}/references`);
  expect(error).toBeNull();
  const names = (data ?? []).map((file) => file.name);
  return characterId ? names.filter((name) => name.startsWith(`${characterId}.`)) : names;
}

function file(bytes: Uint8Array<ArrayBuffer>, name: string, type: string): File {
  return new File([bytes], name, { type });
}

/** Deletes the account's files, then its scenes, then its characters (scenes first: composite FK). */
async function cleanUp(account: Account) {
  for (const kind of ["references", "scenes"]) {
    const { data: files } = await account.client.storage.from(BUCKET).list(`${account.id}/${kind}`);
    if (files && files.length > 0) {
      await account.client.storage.from(BUCKET).remove(files.map((entry) => `${account.id}/${kind}/${entry.name}`));
    }
  }
  await account.client.from("scenes").delete().eq("owner_id", account.id);
  await account.client.from("characters").delete().eq("owner_id", account.id);
}

afterAll(async () => {
  for (const account of accounts) {
    await cleanUp(account);
  }
});

describe("replaceCharacterReference", () => {
  it("same extension: overwrites in place, keeping one file at the same path", async () => {
    const account = await signUp("replace-same");
    const { id, imagePath } = await seedCharacter(account, "Ola");

    const result = await replaceCharacterReference(
      account.client,
      account.id,
      id,
      file(RED_PNG_BYTES, "red.png", "image/png"),
    );

    expect(result).toEqual({ ok: true });
    expect((await readRow(account, id))[0]?.image_path).toBe(imagePath);
    await expectDownloads(account, imagePath, RED_PNG_BYTES);
    expect(await listReferences(account, id)).toEqual([`${id}.png`]);
  });

  it("different extension (png -> jpg): points the row at the new file and removes the old one", async () => {
    const account = await signUp("replace-ext");
    const { id, imagePath: oldPath } = await seedCharacter(account, "Lena");

    const result = await replaceCharacterReference(
      account.client,
      account.id,
      id,
      file(JPEG_BYTES, "new.jpg", "image/jpeg"),
    );

    expect(result).toEqual({ ok: true });
    expect((await readRow(account, id))[0]?.image_path).toBe(`${account.id}/references/${id}.jpg`);
    await expectMissing(account, oldPath);
    await expectDownloads(account, `${account.id}/references/${id}.jpg`, JPEG_BYTES);
    expect(await listReferences(account, id)).toEqual([`${id}.jpg`]);
  });
});

describe("renameCharacter", () => {
  let account: Account;
  let olaId: string;

  beforeAll(async () => {
    account = await signUp("rename");
    olaId = (await seedCharacter(account, "Ola")).id;
    await seedCharacter(account, "Lena");
  });

  it("renames the character", async () => {
    expect(await renameCharacter(account.client, olaId, "Olka")).toEqual({ ok: true });
    expect((await readRow(account, olaId))[0]?.name).toBe("Olka");
  });

  it("allows a case-only rename of its own name", async () => {
    expect(await renameCharacter(account.client, olaId, "OLKA")).toEqual({ ok: true });
    expect((await readRow(account, olaId))[0]?.name).toBe("OLKA");
  });

  it("rejects another character's name in a different case and leaves the row unchanged", async () => {
    const result = await renameCharacter(account.client, olaId, "lena");
    expect(result).toMatchObject({ ok: false, kind: "duplicate_name" });
    expect((await readRow(account, olaId))[0]?.name).toBe("OLKA");
  });
});

describe("getCharacter", () => {
  let account: Account;
  let id: string;

  beforeAll(async () => {
    account = await signUp("get");
    id = (await seedCharacter(account, "Zosia")).id;
  });

  it("returns the name, a working signed URL and sceneCount 0", async () => {
    const character = await getCharacter(account.client, id);
    expect(character).toMatchObject({ id, name: "Zosia", sceneCount: 0 });
    const url = character?.imageUrl;
    if (typeof url !== "string") throw new Error("expected a signed URL");
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG_BYTES);
  });

  it("counts the character's scenes", async () => {
    await seedScene(account, id);
    await seedScene(account, id);
    expect((await getCharacter(account.client, id))?.sceneCount).toBe(2);
  });

  it("counts a scene shared with another character once for each of them", async () => {
    const otherId = (await seedCharacter(account, "Ola")).id;
    await seedScene(account, otherId, id);
    expect((await getCharacter(account.client, id))?.sceneCount).toBe(3);
    expect((await getCharacter(account.client, otherId))?.sceneCount).toBe(1);
  });
});

describe("deleteCharacter", () => {
  it("with scenes: returns has_scenes and keeps the row and the file", async () => {
    const account = await signUp("delete-blocked");
    const { id, imagePath } = await seedCharacter(account, "Bartek");
    await seedScene(account, id);

    const result = await deleteCharacter(account.client, id);

    expect(result).toMatchObject({ ok: false, kind: "has_scenes" });
    expect(await readRow(account, id)).toHaveLength(1);
    await expectDownloads(account, imagePath, PNG_BYTES);
  });

  it("without scenes: deletes the row and the reference file", async () => {
    const account = await signUp("delete");
    const { id, imagePath } = await seedCharacter(account, "Kuba");

    expect(await deleteCharacter(account.client, id)).toEqual({ ok: true });
    expect(await readRow(account, id)).toEqual([]);
    await expectMissing(account, imagePath);
    expect(await getCharacter(account.client, id)).toBeNull();
  });
});

describe("cross-account isolation", () => {
  let a: Account;
  let b: Account;
  let aId: string;
  let aPath: string;

  beforeAll(async () => {
    a = await signUp("iso-a");
    b = await signUp("iso-b");
    ({ id: aId, imagePath: aPath } = await seedCharacter(a, "Ada"));
  });

  it("A reads its own character and downloads its file (positive control)", async () => {
    expect(await getCharacter(a.client, aId)).toMatchObject({ id: aId, name: "Ada" });
    await expectDownloads(a, aPath, PNG_BYTES);
  });

  it("B gets null from getCharacter for A's id", async () => {
    expect(await getCharacter(b.client, aId)).toBeNull();
  });

  it("B gets not_found from replace, rename and delete, and A's row and file are unchanged", async () => {
    expect(
      await replaceCharacterReference(b.client, b.id, aId, file(JPEG_BYTES, "new.jpg", "image/jpeg")),
    ).toMatchObject({ ok: false, kind: "not_found" });
    expect(await renameCharacter(b.client, aId, "Hacked")).toMatchObject({ ok: false, kind: "not_found" });
    expect(await deleteCharacter(b.client, aId)).toMatchObject({ ok: false, kind: "not_found" });

    expect(await readRow(a, aId)).toEqual([{ id: aId, name: "Ada", image_path: aPath }]);
    await expectDownloads(a, aPath, PNG_BYTES);
  });

  it("no file appears under B's or A's folder from B's replace attempt", async () => {
    expect(await listReferences(b)).toEqual([]);
    expect(await listReferences(a)).toEqual([`${aId}.png`]);
  });
});
