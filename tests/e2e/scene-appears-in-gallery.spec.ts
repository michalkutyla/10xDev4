// risk: S-04 / PRD FR-004 — a saved scene never shows up in the user's gallery.
// facet: a scene the judge accepts on /scenes is listed on /gallery, reached through the Topbar link, with its
// image and character name on one card. Ordering, the limit, signing and cross-account invisibility are covered
// by tests/scene-gallery.test.ts.
// seed: tests/e2e/seed.spec.ts
// mocked: OpenRouter (server-side) via tests/e2e/mocks/openrouter-mock.mjs; auth, routing, DB and storage are real.
import { test, expect, type Page } from "@playwright/test";

import { createCharacterViaApi, deleteOwnedData, signUpFreshAccount, type FreshAccount } from "./support/fresh-account";

// Attempt rows can't be deleted and count against a daily cap, so this test runs as its own fresh account
// instead of the shared saved session.
test.use({ storageState: { cookies: [], origins: [] } });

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

test.describe("S-04 gallery: a saved scene shows up in the gallery", () => {
  test("a scene generated on /scenes is listed on /gallery with its image and character name", async ({ page }) => {
    const token = `E2E-${Date.now()}`;
    test.info().annotations.push({ type: "test-data", description: token });
    const characterName = `E2E ${token}`;
    // No judge-reject marker, so the mock judge accepts the image and the scene is saved.
    const prompt = `${token} painting a rainbow on the wall`;
    const imageName = `${characterName}: ${prompt}`;

    // Setup: a fresh signed-in account with one character.
    account = await signUpFreshAccount(page, "gallery");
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

    // Open the gallery the way a user does: through the Topbar link.
    await page.getByRole("link", { name: "Gallery", exact: true }).click();
    await page.waitForURL("/gallery");

    // The scene is in the gallery list: its image and its character name on the same card, and only once.
    const image = page.getByRole("img", { name: imageName });
    await expect(image).toBeVisible();
    const card = page.getByRole("list").getByRole("listitem").filter({ has: image });
    await expect(card.getByText(characterName, { exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: new RegExp(token) })).toHaveCount(1);
  });
});
