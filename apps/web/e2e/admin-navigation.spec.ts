import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.LIVE_E2E_BASE_URL ?? "http://127.0.0.1:5173" });

test("the demo administrator can navigate both admin pages on desktop and mobile", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("demo1234");
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/reports$/);
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const navigation = page.getByRole("navigation", {
      name: "Administration",
      exact: true,
    });
    await navigation
      .getByRole("link", { name: "Prompts", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Pre-written prompts", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add prompt", exact: true }),
    ).toBeVisible();
    await expect(
      navigation.getByRole("link", { name: "Prompts", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await page.getByRole("button", { name: "admin", exact: true }).click();
    await page.getByRole("menuitem", { name: "Reports", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "User reports", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /^Open reports/ }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});
