// risk: S-08 — in a multi-character scene the judge rejects one character, and the user can't tell which one: the
// attempt list blames the wrong character (or all of them), or the attempt the user saves is not labelled.
// facet: with 2 characters and the judge rejecting only one, the attempt list on /scenes shows that character as
// didn't pass (with the failed feature) and the other as passed; after exhaustion the user saves the rejected
// attempt, and the gallery labels it "Not verified" naming only the rejected character (S-08 Phase 5).
// Per-character verdicts, the stream events and the link flags are covered by tests/scene-attempts.test.ts,
// tests/scenes-route.test.ts and tests/scene-attempt-save.test.ts.
// seed: tests/e2e/seed.spec.ts
// mocked: OpenRouter (server-side) via tests/e2e/mocks/openrouter-mock.mjs; auth, routing, DB and storage are real.
import { test, expect, type Page } from "@playwright/test";

import { createCharacterViaApi, deleteOwnedData, signUpFreshAccount, type FreshAccount } from "./support/fresh-account";
import { expectMockAnswered, readMockCalls } from "./support/mock-calls";

const MAX_ATTEMPTS = 2;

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

test.describe("S-08 per-character verdicts: one character fails the check", () => {
  test("the attempt list and the saved attempt's Not verified label name only the character the judge rejected", async ({
    page,
    request,
  }) => {
    const token = `E2E-${Date.now()}`;
    test.info().annotations.push({ type: "test-data", description: token });
    // The list (and the scene) is ordered by name, so "A" comes before "B".
    const passingName = `E2E A ${token}`;
    const rejectedName = `E2E B ${token}`;
    const names = `${passingName}, ${rejectedName}`;
    // The mock's judge rejects the image only in the judge call for the character named in this marker.
    const prompt = `${token} [e2e:judge-rejects:${rejectedName}] building a sandcastle`;
    const imageName = `${names}: ${prompt}`;

    // Setup: a fresh signed-in account with two characters.
    account = await signUpFreshAccount(page, "unverified-character");
    await createCharacterViaApi(page, passingName);
    await createCharacterViaApi(page, rejectedName);
    const mockCallsBefore = await readMockCalls(request);

    // Only the first character is checked by default; check the second one too.
    await page.goto("/scenes");
    const characters = page.getByRole("group", { name: "Characters" });
    await waitForHydration(page);
    await expect(characters.getByRole("checkbox", { name: passingName })).toBeChecked();
    await characters.getByRole("checkbox", { name: rejectedName }).check();

    // While the rounds run, the first attempt shows the rejected character as didn't pass, with the failed feature,
    // and the other one as passed.
    await generateScene(page, prompt);
    await expect(page.getByRole("status")).toContainText(new RegExp(`Round [1-${MAX_ATTEMPTS}] of ${MAX_ATTEMPTS}`));
    const attempts = page.getByRole("region", { name: "Attempts" });
    const firstAttempt = attempts
      .getByRole("listitem")
      .filter({ has: page.getByRole("img", { name: "Attempt 1 image" }) });
    // The attempt's own items are its per-character verdicts.
    const characterItems = firstAttempt.getByRole("listitem");
    const rejectedItem = characterItems.filter({ hasText: `Didn't pass: ${rejectedName}` });
    await expect(rejectedItem).toBeVisible();
    await expect(rejectedItem.getByRole("listitem").filter({ hasText: "hair" })).toBeVisible();
    await expect(characterItems.filter({ hasText: `Passed: ${passingName}` })).toBeVisible();
    await expect(characterItems.filter({ hasText: `Didn't pass: ${passingName}` })).toHaveCount(0);
    await expect(page.getByText("Automatic check — can be wrong.")).toBeVisible();

    // Every round rejects the same character: nothing is saved, and every attempt can be saved.
    await expect(page.getByText(/couldn't get an image that keeps your characters' look after 2 tries/i)).toBeVisible();
    await expect(page.getByRole("img", { name: imageName })).toHaveCount(0);
    await expect(attempts.getByRole("button", { name: /^Save attempt \d to gallery$/ })).toHaveCount(MAX_ATTEMPTS);

    // The scene went through the mock: every attempt, 2 judge calls each.
    await expectMockAnswered(request, mockCallsBefore, { generate: MAX_ATTEMPTS, judge: 2 * MAX_ATTEMPTS });

    // Save the last rejected attempt.
    await attempts.getByRole("button", { name: `Save attempt ${MAX_ATTEMPTS} to gallery` }).click();
    await expect(attempts.getByText("Saved — Not verified", { exact: true })).toBeVisible();

    // The gallery card carries the label, naming only the rejected character.
    await page.getByRole("link", { name: "Gallery", exact: true }).click();
    await page.waitForURL("/gallery");
    const card = page
      .getByRole("list")
      .getByRole("listitem")
      .filter({ has: page.getByRole("img", { name: imageName }) });
    await expect(card.getByText("Not verified", { exact: true })).toBeVisible();
    await expect(card.getByText(`Didn't pass: ${rejectedName}`, { exact: true })).toBeVisible();
  });
});
