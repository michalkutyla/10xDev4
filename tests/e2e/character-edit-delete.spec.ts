// risk: S-05 — editing or deleting a character breaks in the built app: a replaced reference isn't the one shown,
// a rename doesn't stick, or a character with scenes can't be deleted after its scenes are gone.
// facet: from /characters a user replaces the reference (PNG -> JPEG), renames and deletes a character; a character
// with a scene shows the scene count instead of "Delete character" until the scene is deleted in the gallery.
// Ownership, validation and storage paths are covered by tests/character-edit.test.ts.
// seed: tests/e2e/seed.spec.ts
// mocked: OpenRouter (server-side) via tests/e2e/mocks/openrouter-mock.mjs; auth, routing, DB and storage are real.
import { test, expect, type Page } from "@playwright/test";

import { createCharacterViaApi, deleteOwnedData, signUpFreshAccount, type FreshAccount } from "./support/fresh-account";

// The second test writes scene attempts (can't be deleted, count against a daily cap), so both run as their own
// fresh account instead of the shared saved session.
test.use({ storageState: { cookies: [], origins: [] } });

// A valid 1x1 baseline JPEG (same fixture as tests/character-edit.test.ts), so the replace changes the extension.
const REFERENCE_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A7iiiiv8AQA+XP//Z",
  "base64",
);

let account: FreshAccount | undefined;

test.beforeEach(() => {
  account = undefined;
});

test.afterEach(async () => {
  expect(account, "the fresh account was never created, so there is nothing to clean up").toBeDefined();
  if (account) await deleteOwnedData(account);
});

/** Submitting before the React island hydrates would fall back to a native GET form submit. */
async function waitForHydration(page: Page): Promise<void> {
  await page.waitForFunction(() => !document.querySelector("astro-island[ssr]"));
}

async function generateScene(page: Page, prompt: string): Promise<void> {
  await page.getByRole("textbox", { name: "Scene" }).fill(prompt);
  const response = page.waitForResponse(
    (res) => res.url().endsWith("/api/scenes") && res.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Generate scene" }).click();
  await response;
}

/** Opens the character from /characters by its card link; returns the character page path. */
async function openCharacter(page: Page, name: string): Promise<string> {
  await page.goto("/characters");
  await page.getByRole("link", { name, exact: true }).click();
  await page.waitForURL(/\/characters\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
  return new URL(page.url()).pathname;
}

/** Deletes the character through its confirm step and checks it is gone from /characters. */
async function deleteCharacter(page: Page, name: string): Promise<void> {
  await page.getByRole("link", { name: "Delete character" }).click();
  await expect(page.getByText(`Delete ${name}? This can't be undone.`)).toBeVisible();
  await page.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
  await page.waitForURL("/characters");
  await expect(page.getByRole("link", { name, exact: true })).toHaveCount(0);
}

test.describe("S-05 edit and delete a character", () => {
  test("replace, rename and delete a character", async ({ page }) => {
    const token = `E2E-${Date.now()}`;
    test.info().annotations.push({ type: "test-data", description: token });
    const characterName = `E2E ${token}`;
    const newName = `${token} renamed`;

    account = await signUpFreshAccount(page, "char-edit");
    await createCharacterViaApi(page, characterName);

    const characterPath = await openCharacter(page, characterName);

    // Replace the PNG reference with a JPEG: after the redirect the shown reference is the new .jpg file.
    const reference = page.getByRole("img", { name: `${characterName} reference` });
    await expect(reference).toHaveAttribute("src", /\.png\?/);
    const srcBefore = await reference.getAttribute("src");
    await page.getByLabel("New reference image").setInputFiles({
      name: "new-reference.jpg",
      mimeType: "image/jpeg",
      buffer: REFERENCE_JPEG,
    });
    await page.getByRole("button", { name: "Replace image" }).click();
    await expect(reference).toHaveAttribute("src", /\.jpg\?/);
    expect(await reference.getAttribute("src")).not.toBe(srcBefore);
    // Back on the character page without ?error=..., and no error text rendered.
    await expect(page).toHaveURL(characterPath);
    await expect(page.getByText(/could not|failed|error/i)).toHaveCount(0);

    // Rename: the heading shows the new name after the redirect.
    await page.getByLabel("Name").fill(newName);
    await page.getByRole("button", { name: "Rename" }).click();
    await expect(page.getByRole("heading", { level: 1, name: newName, exact: true })).toBeVisible();
    await expect(page).toHaveURL(characterPath);

    // Delete: back on /characters, and the character's link is gone.
    await deleteCharacter(page, newName);
  });

  test("a character with scenes is deleted after its scenes", async ({ page }) => {
    const token = `E2E-${Date.now()}`;
    test.info().annotations.push({ type: "test-data", description: token });
    const characterName = `E2E ${token}`;
    // No judge-reject marker, so the mock judge accepts the image and the scene is saved.
    const prompt = `${token} flying a kite`;
    const imageName = `${characterName}: ${prompt}`;

    account = await signUpFreshAccount(page, "char-delete");
    await createCharacterViaApi(page, characterName);

    // Generate a scene the judge accepts: its image is on /scenes, so the scene was saved.
    await page.goto("/scenes");
    // The option value is the character id; the selected option's accessible name is the character name.
    await expect(
      page.getByRole("combobox", { name: "Character" }).getByRole("option", { name: characterName, selected: true }),
    ).toBeAttached();
    await waitForHydration(page);
    await generateScene(page, prompt);
    await expect(page.getByRole("img", { name: imageName })).toBeVisible();

    // The character page blocks the delete while the scene exists.
    const characterPath = await openCharacter(page, characterName);
    await expect(page.getByText(`${characterName} has 1 scene. Delete them in the gallery first.`)).toBeVisible();
    await expect(page.getByRole("link", { name: "Delete character" })).toHaveCount(0);

    // Delete the scene in the gallery.
    await page.getByRole("link", { name: "Open gallery →" }).click();
    await page.waitForURL("/gallery");
    await expect(page.getByRole("img", { name: imageName })).toBeVisible();
    await page.getByRole("link", { name: `Delete scene: ${imageName}`, exact: true }).click();
    await expect(page.getByText("Delete this scene? This can't be undone.")).toBeVisible();
    await page.getByRole("button", { name: "Delete scene", exact: true }).click();
    await page.waitForURL("/gallery");
    await expect(page.getByRole("img", { name: imageName })).toHaveCount(0);

    // Now the character can be deleted.
    await page.goto(characterPath);
    await expect(page.getByText(/has 1 scene/)).toHaveCount(0);
    await deleteCharacter(page, characterName);
  });
});
