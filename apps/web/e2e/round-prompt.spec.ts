import { test, expect } from "./lobby-fixture";
import { apiContract, type JoinResult } from "@impromptu/api/contracts";
import type { Page } from "@playwright/test";

async function openRoom(page: Page, join: JoinResult) {
  await page.goto("/");
  await page.evaluate((session) => {
    sessionStorage.setItem(
      `impromptu.room.${session.topicId}`,
      JSON.stringify(session),
    );
  }, join);
  await page.goto(`/debates/${join.topicId}`);
  await expect(
    page.getByRole("heading", { name: join.topicTitle, exact: true }),
  ).toBeVisible();
}

for (const visibility of ["public", "private"] as const) {
  test(`the host changes the ${visibility} prompt for connected participants and refreshes`, async ({
    page,
    trackLobby,
  }) => {
    const created = await page.request.post(apiContract.createLobby.path, {
      data: {
        name: `Prompt session ${visibility} ${Date.now()}`,
        sides: ["Original for", "Original against"],
        category: "Music",
        tags: [],
        visibility,
        displayName: "Prompt host",
        intent: "spectator",
      },
    });
    expect(created.ok()).toBe(true);
    const host = apiContract.createLobby.response.parse(await created.json());
    trackLobby(host);
    const guestResponse =
      visibility === "private"
        ? await page.request.post(apiContract.joinByCode.path, {
            data: {
              code: host.joinCode,
              displayName: "Viewer",
              intent: "spectator",
            },
          })
        : await page.request.post(`/api/topics/${host.topicId}/join`, {
            data: { intent: "spectator" },
          });
    expect(guestResponse.ok()).toBe(true);
    const guestSession = apiContract.join.response.parse(
      await guestResponse.json(),
    );
    trackLobby(guestSession);
    const guest = await page.context().newPage();
    await Promise.all([openRoom(page, host), openRoom(guest, guestSession)]);
    await expect(
      page.getByRole("tab", { name: "Participants 2" }),
    ).toBeVisible();
    const urls = [page.url(), guest.url()];
    await page
      .getByRole("button", { name: "Change topic", exact: true })
      .click();
    await page
      .getByLabel("Choose a preset", { exact: true })
      .selectOption("moral-lying");
    const title = `Changed ${visibility} prompt ${Date.now()}?`;
    await page.getByLabel("Prompt", { exact: true }).fill(title);
    await page
      .getByLabel("Affirmative position", { exact: true })
      .fill("New affirmative");
    await page
      .getByLabel("Opposing position", { exact: true })
      .fill("New opposing");
    await page.getByLabel("Category", { exact: true }).selectOption("Society");
    await page
      .getByRole("button", { name: "Save prompt", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Change topic" }),
    ).toHaveCount(0);
    for (const [index, client] of [page, guest].entries()) {
      await expect(
        client.getByRole("heading", { name: title, exact: true }),
      ).toBeVisible();
      await expect(
        client.getByText("New affirmative", { exact: true }).first(),
      ).toBeVisible();
      await expect(
        client.getByText("New opposing", { exact: true }).first(),
      ).toBeVisible();
      await expect(client).toHaveURL(urls[index]);
    }
    await expect(
      guest.getByRole("button", { name: "Change topic", exact: true }),
    ).toHaveCount(0);
    const listings = apiContract.topics.response.parse(
      await (await page.request.get(apiContract.topics.path)).json(),
    );
    const listed = listings.find((topic) => topic.id === host.topicId);
    expect(listed?.title).toBe(visibility === "public" ? title : undefined);
    expect(listed?.category).toBe(
      visibility === "public" ? "Society" : undefined,
    );
    await Promise.all([page.reload(), guest.reload()]);
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect(
      guest.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    if (visibility === "private") {
      await page
        .getByRole("button", { name: "Invite people", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: `Copy lobby code ${host.joinCode}` }),
      ).toBeVisible();
    }
  });
}
