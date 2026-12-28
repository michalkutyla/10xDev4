// risk: test-plan.md #2, as changed by S-08 — every attempt is rejected by the judge, and the last rejected image
// reaches the user without a warning, or the previous scene's image is left on screen. The rule "only accepted
// images reach the user" was changed on purpose by the human on 2026-12-27
// (context/changes/failed-characters-message/plan.md): on exhaustion the last rejected image is saved as a scene
// that is always labelled "Not verified".
// facet: while the scene generates, the round status is visible; after exhaustion the page shows the new image
// with "Not verified" and the exhaustion message (not the previous scene), and the gallery shows that scene with
// the label. The stream events, the saved row, its link flags and the file are covered by
// tests/scenes-route.test.ts and tests/scene-attempts.test.ts.
// seed: tests/e2e/seed.spec.ts
// mocked: OpenRouter (server-side) via tests/e2e/mocks/openrouter-mock.mjs; auth, routing, DB and storage are real.
import { test, expect, type Page } from "@playwright/test";

import { createCharacterViaApi, deleteOwnedData, signUpFreshAccount, type FreshAccount } from "./support/fresh-account";
import { expectMockAnswered, readMockCalls } from "./support/mock-calls";

// The mock's judge rejects every image generated for a prompt carrying this marker.
const JUDGE_REJECTS = "[e2e:judge-rejects]";
const EXHAUSTED_MESSAGE = /couldn't get an image that keeps your character's look after 3 tries/i;
const MAX_ATTEMPTS = 3;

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

/** Submits the scene; resolves once the response (the progress stream) has started. */
async function generateScene(page: Page, prompt: string): Promise<void> {
  await page.getByRole("textbox", { name: "Scene" }).fill(prompt);
  const response = page.waitForResponse(
    (res) => res.url().endsWith("/api/scenes") && res.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Generate scene" }).click();
  await response;
}

test.describe("risk #2: judge exhaustion saves the last image as a labelled, unverified scene", () => {
  test("after all attempts are rejected the page shows the new image labelled Not verified, and so does the gallery", async ({
    page,
    request,
  }) => {
    const token = `E2E-${Date.now()}`;
    test.info().annotations.push({ type: "test-data", description: token });
    const characterName = `E2E ${token}`;
    const acceptedPrompt = `${token} reading a book in the garden`;
    const rejectedPrompt = `${token} ${JUDGE_REJECTS} flying a kite on the beach`;

    // Setup: a fresh signed-in account with one character.
    account = await signUpFreshAccount(page, "exhaustion");
    await createCharacterViaApi(page, characterName);
    const mockCallsBefore = await readMockCalls(request);

    // Generate a scene the judge accepts: its image is on screen, without the label.
    await page.goto("/scenes");
    // The account's only character is checked by default.
    await expect(
      page.getByRole("group", { name: "Characters" }).getByRole("checkbox", { name: characterName }),
    ).toBeChecked();
    await waitForHydration(page);
    await generateScene(page, acceptedPrompt);
    const previousImage = page.getByRole("img", { name: `${characterName}: ${acceptedPrompt}` });
    await expect(previousImage).toBeVisible();
    await expect(page.getByText("Not verified", { exact: true })).toBeHidden();

    // Generate a scene the judge rejects on every attempt: the round status is shown while it runs.
    await generateScene(page, rejectedPrompt);
    await expect(page.getByRole("status")).toContainText(new RegExp(`Round [1-${MAX_ATTEMPTS}] of ${MAX_ATTEMPTS}`));

    // The last rejected image is shown with the label and the exhaustion message; the previous scene is gone.
    const unverifiedImage = page.getByRole("img", { name: `${characterName}: ${rejectedPrompt}` });
    await expect(unverifiedImage).toBeVisible();
    const result = page.getByRole("figure").filter({ has: unverifiedImage });
    await expect(result.getByText("Not verified", { exact: true })).toBeVisible();
    await expect(result.getByText(`Didn't pass: ${characterName}`, { exact: true })).toBeVisible();
    await expect(result.getByText(EXHAUSTED_MESSAGE)).toBeVisible();
    await expect(previousImage).toBeHidden();
    await expect(page.getByRole("img", { name: new RegExp(token) })).toHaveCount(1);

    // Both scenes went through the mock: 1 accepted round, then every attempt rejected.
    await expectMockAnswered(request, mockCallsBefore, { generate: 1 + MAX_ATTEMPTS, judge: 1 + MAX_ATTEMPTS });

    // The gallery shows the unverified scene with the label; the accepted scene has none.
    await page.getByRole("link", { name: "Gallery", exact: true }).click();
    await page.waitForURL("/gallery");
    const cards = page.getByRole("list").getByRole("listitem");
    const unverifiedCard = cards.filter({
      has: page.getByRole("img", { name: `${characterName}: ${rejectedPrompt}` }),
    });
    await expect(unverifiedCard.getByText("Not verified", { exact: true })).toBeVisible();
    await expect(unverifiedCard.getByText(`Didn't pass: ${characterName}`, { exact: true })).toBeVisible();
    const acceptedCard = cards.filter({ has: page.getByRole("img", { name: `${characterName}: ${acceptedPrompt}` }) });
    await expect(acceptedCard).toBeVisible();
    await expect(acceptedCard.getByText("Not verified", { exact: true })).toHaveCount(0);
  });
});
