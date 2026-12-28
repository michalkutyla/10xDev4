// Fresh-account fixtures for E2E specs whose flow writes scene attempts. Attempt rows can't be deleted (by design,
// see the scene_attempts migration) and count against a daily cap, so such a spec must not run as the shared
// E2E user. Everything goes through the app's own routes or the user's own session (anon key + RLS) - never a
// service_role key. What stays behind: the throwaway local auth user and its attempt rows (their stored images are
// removed, S-08 Phase 5).
import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const BUCKET = "images";
// 8x8 solid-green PNG.
const REFERENCE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQWxCFFTEMLQkAS11GAWPVZ1cAAAAASUVORK5CYII=",
  "base64",
);

export interface FreshAccount {
  email: string;
  password: string;
}

/** The app's own origin; Astro's checkOrigin rejects form posts from page.request without it. */
function originHeader(): Record<string, string> {
  const baseURL = test.info().project.use.baseURL;
  if (!baseURL) throw new Error("use.baseURL is not set in playwright.config.ts");
  return { Origin: new URL(baseURL).origin };
}

/** Signs up through the app's sign-up route; the session cookies land in the page's browser context. */
export async function signUpFreshAccount(page: Page, label: string): Promise<FreshAccount> {
  const account = {
    email: `e2e-${label}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}@example.test`,
    password: `E2e-${crypto.randomUUID()}`,
  };
  const res = await page.request.post("/api/auth/signup", {
    form: account,
    headers: originHeader(),
  });
  expect(res.ok()).toBe(true);
  expect(new URL(res.url()).pathname).toBe("/auth/confirm-email");
  return account;
}

/** Creates a character with a PNG reference through the app's multipart form route. */
export async function createCharacterViaApi(page: Page, name: string): Promise<void> {
  const res = await page.request.post("/api/characters", {
    multipart: { name, reference: { name: "reference.png", mimeType: "image/png", buffer: REFERENCE_PNG } },
    headers: originHeader(),
  });
  expect(res.ok()).toBe(true);
  // The route redirects back to /characters, with ?error=... when it refused the character.
  expect(new URL(res.url()).searchParams.get("error")).toBeNull();
}

async function ownClient(account: FreshAccount): Promise<SupabaseClient> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_KEY;
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_KEY are not set (see .env)");
  const client = createClient(url, key, { auth: { persistSession: false } });
  const { error } = await client.auth.signInWithPassword(account);
  expect(error).toBeNull();
  return client;
}

/**
 * Deletes everything the account owns that RLS lets the owner delete: stored attempt images (files, then their
 * `image_path`), scenes (rows + files), then characters (rows + reference files). Every call is asserted, and the
 * read-back must find nothing left.
 */
export async function deleteOwnedData(account: FreshAccount): Promise<void> {
  const client = await ownClient(account);

  // Attempt rows can't be deleted, but their images can: remove the files, then forget the paths.
  const attempts = await client.from("scene_attempts").select("id, image_path").not("image_path", "is", null);
  expect(attempts.error).toBeNull();
  const attemptFiles = (attempts.data ?? []).map((row) => row.image_path as string);
  if (attemptFiles.length > 0) {
    const removed = await client.storage.from(BUCKET).remove(attemptFiles);
    expect(removed.error).toBeNull();
    expect(removed.data).toHaveLength(attemptFiles.length);
    const cleared = await client
      .from("scene_attempts")
      .update({ image_path: null })
      .in(
        "id",
        (attempts.data ?? []).map((row) => row.id as string),
      );
    expect(cleared.error).toBeNull();
  }

  const scenes = await client.from("scenes").select("id, image_path");
  expect(scenes.error).toBeNull();
  const characters = await client.from("characters").select("id, image_path");
  expect(characters.error).toBeNull();

  const files = [...(scenes.data ?? []), ...(characters.data ?? [])].map((row) => row.image_path as string);
  if (files.length > 0) {
    const removed = await client.storage.from(BUCKET).remove(files);
    expect(removed.error).toBeNull();
    expect(removed.data).toHaveLength(files.length);
  }
  // Scenes first: a character that still has scenes can't be deleted (composite FK).
  expect((await client.from("scenes").delete().not("id", "is", null)).error).toBeNull();
  expect((await client.from("characters").delete().not("id", "is", null)).error).toBeNull();

  const scenesLeft = await client.from("scenes").select("id", { count: "exact", head: true });
  const charactersLeft = await client.from("characters").select("id", { count: "exact", head: true });
  const attemptImagesLeft = await client
    .from("scene_attempts")
    .select("id", { count: "exact", head: true })
    .not("image_path", "is", null);
  expect(scenesLeft.count).toBe(0);
  expect(charactersLeft.count).toBe(0);
  expect(attemptImagesLeft.count).toBe(0);
  await client.auth.signOut({ scope: "local" });
}
