// Seed — the pattern every generated E2E test copies.
// Risk #7 (context/foundation/test-plan.md), sign-in leg: the critical flow breaks in the built app although
// every unit test passes. The rest of #7 (create character → generate scene with a stubbed provider) is not
// covered here. Neither test creates data, so there is nothing to clean up.
import { test, expect } from "@playwright/test";

test("signed-in user reaches the scene generator in the built app", async ({ page }) => {
  // Starts signed in: the saved session from tests/e2e/auth.setup.ts.
  await page.goto("/scenes");

  await expect(page).toHaveURL(/\/scenes$/);
  await expect(page.getByRole("heading", { name: "New scene", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
});

test.describe("signed out", () => {
  // This risk is the signed-out path, so opt out of the saved session.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("signed-out visitor to the scene generator is sent to sign-in", async ({ page }) => {
    await page.goto("/scenes");

    await page.waitForURL("**/auth/signin");
    await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "New scene" })).toBeHidden();
  });
});
