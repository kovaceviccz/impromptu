import { expect, test } from "@playwright/test";
import { apiContract } from "@impromptu/api/contracts";

test("the standalone anonymous reset restores demo data, closes rooms, and empties Mailpit", async ({
  page,
  browser,
}) => {
  test.skip(
    Boolean(process.env.LIVE_E2E_BASE_URL),
    "Reset deployed demonstration data only through the explicitly requested live reset.",
  );
  test.setTimeout(90000);
  expect(
    (
      await page.request.post("/api/auth/login", {
        data: { identifier: "admin", password: "demo1234" },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post("/api/auth/forgot-password", {
        data: { email: "host@example.test" },
      })
    ).ok(),
  ).toBe(true);
  const inbox = await page.request.get("/mail/api/v1/messages");
  expect(inbox.ok()).toBe(true);
  expect((await inbox.json()).total).toBeGreaterThan(0);
  const created = await page.request.post("/api/topics", {
    data: {
      name: `Delete during reset ${Date.now()}?`,
      sides: ["Yes", "No"],
      category: "Miscellaneous",
      visibility: "private",
      displayName: "Reset host",
      intent: "spectator",
    },
  });
  expect(created.ok()).toBe(true);
  const room = apiContract.join.response.parse(await created.json());
  await page.goto("/");
  await page.evaluate(
    (j) =>
      sessionStorage.setItem(`impromptu.room.${j.topicId}`, JSON.stringify(j)),
    room,
  );
  await page.goto(`/debates/${room.topicId}`);
  await expect(
    page.getByRole("heading", { name: room.topicTitle, exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const snapshot = await page.request.post(
        `/api/topics/${room.topicId}/participants`,
        { data: { lobbyId: room.lobbyId, token: room.token } },
      );
      return (await snapshot.json()).participants.length;
    })
    .toBe(1);
  const anonymous = await browser.newContext();
  const reset = await anonymous.newPage();
  try {
    await reset.goto("/reset");
    await expect(reset.getByRole("banner")).toHaveCount(0);
    for (let attempt = 0; attempt < 2; attempt++) {
      await reset.getByRole("button", { name: "Reset", exact: true }).click();
      await expect(
        reset.getByText(
          "Reset complete. The demo is ready and the inbox is empty.",
          { exact: false },
        ),
      ).toBeVisible({ timeout: 30000 });
      expect(
        (
          await page.request.post("/api/auth/login", {
            data: { identifier: "admin", password: "demo1234" },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (await (await page.request.get("/mail/api/v1/messages")).json()).total,
      ).toBe(0);
      const topics = apiContract.topics.response.parse(
        await (await page.request.get("/api/topics")).json(),
      );
      expect(topics.length).toBeGreaterThan(0);
      expect(
        topics.every(
          (topic) => topic.debaterCount === 0 && topic.spectatorCount === 0,
        ),
      ).toBe(true);
      expect(
        (
          await page.request.post("/api/auth/login", {
            data: { identifier: "host", password: "demo1234" },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post("/api/auth/login", {
            data: { identifier: "guest", password: "demo1234" },
          })
        ).ok(),
      ).toBe(true);
    }
    const publicInbox = await anonymous.request.get("/mail/api/v1/messages");
    expect(publicInbox.ok()).toBe(true);
    expect((await publicInbox.json()).total).toBe(0);
    const mailboxPage = await anonymous.newPage();
    await mailboxPage.goto("/mail/");
    await expect(mailboxPage).toHaveTitle(/Mailpit/);
    await expect(page).toHaveURL(/\/$/);
    expect(
      (
        await page.request.post(`/api/topics/${room.topicId}/participants`, {
          data: { lobbyId: room.lobbyId, token: room.token },
        })
      ).status(),
    ).toBe(404);
  } finally {
    await anonymous.close();
  }
});
