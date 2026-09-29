// Cross-account isolation test: proves that RLS on user-owned tables and the storage policies on the
// `images` bucket keep one account's data invisible and immutable to another account and to anonymous users.
// Runs against LOCAL Supabase only (see guard below). Every negative case has a positive control in the same run,
// so a broken setup cannot make the negative checks pass vacuously.
//
// Note: RLS denies silently on select/update/delete (empty result, no error), and storage `remove` of a foreign
// object "succeeds" with empty data - so those cases are asserted on returned rows and on a re-read as the owner.
// Only an insert that violates a `with check` policy returns an error (Postgres code 42501).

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
  });
});
