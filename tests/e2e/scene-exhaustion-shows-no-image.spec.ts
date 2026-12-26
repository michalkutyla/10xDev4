// risk: test-plan.md #2 — every attempt is rejected by the judge, yet the user still sees an image.
// facet: the rendered page after exhaustion shows the "no matching result" message and no image, including the
// previous scene's image left on screen. The route-level part (422 no_matching_result, no scenes row, no file)
// is covered by tests/scenes-route.test.ts.
// seed: tests/e2e/seed.spec.ts
// mocked: OpenRouter (server-side) via tests/e2e/mocks/openrouter-mock.mjs; auth, routing, DB and storage are real.
import { test, expect, type Page } from "@playwright/test";

import { createCharacterViaApi, deleteOwnedData, signUpFreshAccount, type FreshAccount } from "./support/fresh-account";

// The mock's judge rejects every image generated for a prompt carrying this marker.
const JUDGE_REJECTS = "[e2e:judge-rejects]";
const EXHAUSTED_MESSAGE = /couldn't get an image that keeps your character's look after 3 tries/i;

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

test.describe("risk #2: judge exhaustion never shows an image", () => {
  test("after all attempts are rejected the page shows the failure message and no image, not even the previous scene", async ({
    page,
  }) => {
    const token = `E2E-${Date.now()}`;
    test.info().annotations.push({ type: "test-data", description: token });
    const characterName = `E2E ${token}`;
    const acceptedPrompt = `${token} reading a book in the garden`;
    const rejectedPrompt = `${token} ${JUDGE_REJECTS} flying a kite on the beach`;

    // Setup: a fresh signed-in account with one character.
    account = await signUpFreshAccount(page, "exhaustion");
    await createCharacterViaApi(page, characterName);

    // Generate a scene the judge accepts: its image is on screen.
    await page.goto("/scenes");
    // The option value is the character id; the selected option's accessible name is the character name.
    await expect(
      page.getByRole("combobox", { name: "Character" }).getByRole("option", { name: characterName, selected: true }),
    ).toBeAttached();
    await waitForHydration(page);
    await generateScene(page, acceptedPrompt);
    const previousImage = page.getByRole("img", { name: `${characterName}: ${acceptedPrompt}` });
    await expect(previousImage).toBeVisible();

    // Generate a scene the judge rejects on every attempt.
    await generateScene(page, rejectedPrompt);

    // The failure message is shown, and no image is: neither a rejected candidate nor the previous scene.
    await expect(page.getByText(EXHAUSTED_MESSAGE)).toBeVisible();
    await expect(previousImage).toBeHidden();
    await expect(page.getByRole("img", { name: new RegExp(token) })).toHaveCount(0);
  });
});
