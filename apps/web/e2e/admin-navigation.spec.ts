import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.LIVE_E2E_BASE_URL ?? "http://127.0.0.1:5173" });

test("the demo administrator can navigate both admin pages on desktop and mobile", async ({
  page,
}) => {
  await page.goto("/login");
  const loginWidth = (await page
    .getByRole("link", { name: "Log in", exact: true })
    .boundingBox())!.width;
  await page.getByLabel("Username or email").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("demo1234");
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/reports$/);
  await expect(
    page.getByRole("button", { name: "admin", exact: true }),
  ).toBeVisible();
  expect(
    (await page
      .getByRole("button", { name: "admin", exact: true })
      .boundingBox())!.width,
  ).toBe(loginWidth);
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const navigation = page.getByRole("tablist", {
      name: "Administration",
      exact: true,
    });
    await navigation.getByRole("tab", { name: "Prompts", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Add a prompt", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add prompt", exact: true }),
    ).toBeVisible();
    await expect(
      navigation.getByRole("tab", { name: "Prompts", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "admin", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "Administration", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Administration", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /^Open reports/ }),
    ).toBeVisible();
    await navigation
      .getByRole("tab", { name: "Accounts", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: /^User accounts/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /^Open reports/ }),
    ).toBeHidden();
    await navigation.getByRole("tab", { name: "Lobbies", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: /^Active lobbies/ }),
    ).toBeVisible();
    await navigation.getByRole("tab", { name: "Reports", exact: true }).click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});
