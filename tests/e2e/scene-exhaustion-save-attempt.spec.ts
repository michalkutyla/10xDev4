// risk: test-plan.md #2, as changed by S-08 — every attempt is rejected by the judge, and a rejected image reaches
// the gallery without the user choosing it (or without a warning), or the previous scene's image is left on
// screen. The rule "only accepted images reach the user" was changed on purpose by the human
// (context/changes/failed-characters-message/plan.md): since Phase 5 (2026-12-28) every attempt is shown with its
// verdict, nothing is saved on exhaustion, and the user may save one rejected attempt as a "Not verified" scene.
// facet: after exhaustion the page shows the exhaustion message, the hint, and all three attempts with a save
// button each (not the previous scene); the gallery has no new scene before the click; saving attempt 2 puts
// exactly one "Not verified" scene in the gallery. The stream events, stored files, the save route's refusals and
// the link flags are covered by tests/scenes-route.test.ts and tests/scene-attempt-save.test.ts.
// seed: tests/e2e/seed.spec.ts
// mocked: OpenRouter (server-side) via tests/e2e/mocks/openrouter-mock.mjs; auth, routing, DB and storage are real.
import { test, expect, type Page } from "@playwright/test";

import { createCharacterViaApi, deleteOwnedData, signUpFreshAccount, type FreshAccount } from "./support/fresh-account";
import { expectMockAnswered, readMockCalls } from "./support/mock-calls";

// The mock's judge rejects every image generated for a prompt carrying this marker.
const JUDGE_REJECTS = "[e2e:judge-rejects]";
const EXHAUSTED_MESSAGE = /couldn't get an image that keeps your character's look after 3 tries/i;
const SAVE_HINT = /You can save one of the attempts below to your gallery/;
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

test.describe("risk #2: judge exhaustion saves nothing until the user saves one attempt", () => {
  test("after all attempts are rejected, every attempt is shown and only the one the user saves reaches the gallery", async ({
    page,
    request,
  }) => {
    const token = `E2E-${Date.now()}`;
    test.info().annotations.push({ type: "test-data", description: token });
    const characterName = `E2E ${token}`;
    const acceptedPrompt = `${token} reading a book in the garden`;
    const rejectedPrompt = `${token} ${JUDGE_REJECTS} flying a kite on the beach`;
    const rejectedSceneName = `${characterName}: ${rejectedPrompt}`;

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

    // Generate a scene the judge rejects on every attempt: the round status is shown while it runs.
    await generateScene(page, rejectedPrompt);
    await expect(page.getByRole("status")).toContainText(new RegExp(`Round [1-${MAX_ATTEMPTS}] of ${MAX_ATTEMPTS}`));

    // Exhaustion: the message word for word plus the hint; the previous scene is gone and no new scene is shown.
    await expect(page.getByText(EXHAUSTED_MESSAGE)).toBeVisible();
    await expect(page.getByText(SAVE_HINT)).toBeVisible();
    await expect(previousImage).toBeHidden();
    await expect(page.getByRole("img", { name: rejectedSceneName })).toHaveCount(0);

    // Every attempt is listed with its image, the verdict and its own save button.
    const attempts = page.getByRole("region", { name: "Attempts" });
    await expect(attempts.getByRole("img", { name: /^Attempt \d image$/ })).toHaveCount(MAX_ATTEMPTS);
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      await expect(attempts.getByText(`Attempt ${attempt}: ✗ Didn't pass`, { exact: true })).toBeVisible();
      await expect(attempts.getByRole("button", { name: `Save attempt ${attempt} to gallery` })).toBeVisible();
    }

    // Both scenes went through the mock: 1 accepted round, then every attempt rejected.
    await expectMockAnswered(request, mockCallsBefore, { generate: 1 + MAX_ATTEMPTS, judge: 1 + MAX_ATTEMPTS });

    // Before any click, the gallery holds only the accepted scene (checked in a second tab, same session).
    const galleryTab = await page.context().newPage();
    await galleryTab.goto("/gallery");
    await expect(galleryTab.getByRole("img", { name: `${characterName}: ${acceptedPrompt}` })).toBeVisible();
    await expect(galleryTab.getByRole("img", { name: rejectedSceneName })).toHaveCount(0);
    await galleryTab.close();

    // Save attempt 2: it becomes "Saved — Not verified"; the other attempts can still be saved.
    const saved = page.waitForResponse(
      (res) => /\/api\/scenes\/attempts\/[^/]+\/save$/.test(res.url()) && res.request().method() === "POST",
    );
    await attempts.getByRole("button", { name: "Save attempt 2 to gallery" }).click();
    expect((await saved).status()).toBe(201);
    await expect(attempts.getByText("Saved — Not verified", { exact: true })).toHaveCount(1);
    await expect(attempts.getByRole("button", { name: "Save attempt 2 to gallery" })).toHaveCount(0);
    await expect(attempts.getByRole("button", { name: /^Save attempt [13] to gallery$/ })).toHaveCount(2);

    // The gallery now shows exactly one scene for the rejected prompt, labelled Not verified; the accepted one isn't.
    await attempts.getByRole("link", { name: "Open gallery" }).click();
    await page.waitForURL("/gallery");
    const cards = page.getByRole("list").getByRole("listitem");
    const unverifiedCard = cards.filter({ has: page.getByRole("img", { name: rejectedSceneName }) });
    await expect(unverifiedCard).toHaveCount(1);
    await expect(unverifiedCard.getByText("Not verified", { exact: true })).toBeVisible();
    await expect(unverifiedCard.getByText(`Didn't pass: ${characterName}`, { exact: true })).toBeVisible();
    const acceptedCard = cards.filter({ has: page.getByRole("img", { name: `${characterName}: ${acceptedPrompt}` }) });
    await expect(acceptedCard).toBeVisible();
    await expect(acceptedCard.getByText("Not verified", { exact: true })).toHaveCount(0);
  });
});
