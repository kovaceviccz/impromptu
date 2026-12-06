import { test, expect } from "./lobby-fixture";
import { apiContract, type JoinResult } from "@impromptu/api/contracts";
import type { Page } from "@playwright/test";

async function openRoom(page: Page, join: JoinResult) {
  await page.goto("/");
  await page.evaluate(
    (session) =>
      sessionStorage.setItem(
        `impromptu.room.${session.topicId}`,
        JSON.stringify(session),
      ),
    join,
  );
  await page.goto(`/debates/${join.topicId}`);
  await expect(
    page.getByRole("heading", { name: join.topicTitle, exact: true }),
  ).toBeVisible();
}

for (const visibility of ["public", "private"] as const) {
  test(`${visibility} debaters synchronize readiness and reconfirm after topic changes and reconnects`, async ({
    page,
    trackLobby,
  }) => {
    const title = `Readiness ${visibility} ${Date.now()}`;
    const created = await page.request.post("/api/topics", {
      data: {
        displayName: "Host",
        name: title,
        sides: ["Yes", "No"],
        category: "Society",
        visibility,
        intent: "spectator",
      },
    });
    expect(created.ok()).toBe(true);
    const host = apiContract.join.response.parse(await created.json());
    trackLobby(host);
    await openRoom(page, host);
    const guests: Page[] = [];
    for (const sideIndex of [0, 1] as const) {
      const input = {
        intent: "debater",
        sideIndex,
        displayName: sideIndex === 0 ? "Ada" : "Grace",
      };
      const response = await page.request.post(
        visibility === "private"
          ? "/api/topics/join-code"
          : `/api/topics/${host.topicId}/join`,
        {
          data:
            visibility === "private"
              ? { ...input, code: host.joinCode }
              : input,
        },
      );
      expect(response.ok()).toBe(true);
      const join = apiContract.join.response.parse(await response.json());
      trackLobby(join);
      const guest = await page.context().newPage();
      guests.push(guest);
      await openRoom(guest, join);
    }
    for (const client of [page, ...guests])
      await expect(
        client.getByText("Grace: Not ready", { exact: true }),
      ).toBeVisible();
    const start = page.getByRole("button", {
      name: "Start debate",
      exact: true,
    });
    await expect(start).toBeDisabled();
    await guests[0].getByRole("button", { name: "Ready", exact: true }).click();
    await expect(page.getByText("Ada: Ready", { exact: true })).toBeVisible();
    await expect(start).toBeDisabled();
    await guests[1].getByRole("button", { name: "Ready", exact: true }).click();
    await expect(start).toBeEnabled();
    await expect(
      guests[1].getByText("Ada: Ready", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Change topic", exact: true })
      .click();
    await page.getByLabel("Prompt", { exact: true }).fill(`${title} changed?`);
    await page
      .getByRole("button", { name: "Save prompt", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(start).toBeDisabled();
    for (const guest of guests) {
      await expect(
        guest.getByRole("button", { name: "Ready", exact: true }),
      ).toBeEnabled();
      await guest.getByRole("button", { name: "Ready", exact: true }).click();
    }
    await expect(start).toBeEnabled();
    await guests[0].reload();
    await expect(
      guests[0].getByRole("button", { name: "Ready", exact: true }),
    ).toBeEnabled();
    await expect(start).toBeDisabled();
    await expect(
      page.getByText("Grace: Not ready", { exact: true }),
    ).toBeVisible();
    for (const guest of guests)
      await guest.getByRole("button", { name: "Ready", exact: true }).click();
    await expect(start).toBeEnabled();
    await start.click();
    for (const client of [page, ...guests]) {
      await expect(
        client.getByText("Debate in progress ...", { exact: true }),
      ).toBeVisible();
      await expect(
        client.getByRole("button", { name: "Ready", exact: true }),
      ).toHaveCount(0);
    }
    for (const guest of guests) await guest.close();
  });
}
