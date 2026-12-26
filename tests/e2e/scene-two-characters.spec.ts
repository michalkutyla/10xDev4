// risk: S-06 — a scene picked with 2 characters loses one of them between the picker and the saved scene.
// facet: checking 2 characters on /scenes sends both, the generated image names both in its alt text, and the
// scene on /gallery shows both names. Id validation, ordering, per-character judging and the link rows are
// covered by tests/scenes-route.test.ts and tests/scene-attempts.test.ts.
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

test.describe("S-06 multi-character scene: two characters in one scene", () => {
  test("a scene generated for 2 checked characters names both on /scenes and on /gallery", async ({ page }) => {
    const token = `E2E-${Date.now()}`;
    test.info().annotations.push({ type: "test-data", description: token });
    // The list (and the scene) is ordered by name, so "A" comes before "B".
    const firstName = `E2E A ${token}`;
    const secondName = `E2E B ${token}`;
    const names = `${firstName}, ${secondName}`;
    // No judge-reject marker, so the mock judge accepts the image for both characters and the scene is saved.
    const prompt = `${token} having a picnic in the park`;
    const imageName = `${names}: ${prompt}`;

    // Setup: a fresh signed-in account with two characters.
    account = await signUpFreshAccount(page, "two-characters");
    await createCharacterViaApi(page, firstName);
    await createCharacterViaApi(page, secondName);

    // Only the first character is checked by default; check the second one too.
    await page.goto("/scenes");
    const characters = page.getByRole("group", { name: "Characters" });
    await waitForHydration(page);
    await expect(characters.getByRole("checkbox", { name: firstName })).toBeChecked();
    await expect(characters.getByRole("checkbox", { name: secondName })).not.toBeChecked();
    await characters.getByRole("checkbox", { name: secondName }).check();

    // Generate the scene: its image names both characters, so both were sent and saved with it.
    await generateScene(page, prompt);
    await expect(page.getByRole("img", { name: imageName })).toBeVisible();

    // The gallery card shows the image and both names, and only once.
    await page.getByRole("link", { name: "Gallery", exact: true }).click();
    await page.waitForURL("/gallery");
    const image = page.getByRole("img", { name: imageName });
    await expect(image).toBeVisible();
    const card = page.getByRole("list").getByRole("listitem").filter({ has: image });
    await expect(card.getByText(names, { exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: new RegExp(token) })).toHaveCount(1);
  });
});
