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

test("an empty built-in room clears its session and welcomes a new group at the same URL", async ({
  page,
  trackLobby,
}) => {
  test.setTimeout(90_000);
  const id = "dream-cheating";
  const join = async (input: object) => {
    const response = await page.request.post(`/api/topics/${id}/join`, {
      data: input,
    });
    expect(response.ok()).toBe(true);
    const session = apiContract.join.response.parse(await response.json());
    trackLobby(session);
    return session;
  };
  const host = {
    ...(await join({ intent: "spectator" })),
    displayName: "Reset host",
  };
  await openRoom(page, host);
  const guests: Page[] = [];
  for (const sideIndex of [0, 1]) {
    const session = await join({
      intent: "debater",
      sideIndex,
      displayName: `Reset debater ${sideIndex + 1}`,
    });
    const guest = await page.context().newPage();
    guests.push(guest);
    await openRoom(guest, session);
  }
  for (const client of [page, ...guests])
    await expect(
      client.getByText("Reset debater 2: Not ready", { exact: true }),
    ).toBeVisible();
  for (const guest of guests)
    await guest.getByRole("button", { name: "Ready", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Start debate", exact: true }),
  ).toBeEnabled();
  await page
    .getByLabel("Message", { exact: true })
    .fill("Hello from the previous group.");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(page.getByText("Hello from the previous group.")).toBeVisible();
  await page.getByRole("button", { name: "Start debate", exact: true }).click();
  await page.getByRole("button", { name: "End round", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Continue to Next Round", exact: true }),
  ).toBeVisible({ timeout: 35_000 });
  await page
    .getByRole("button", { name: "Round history (1)", exact: true })
    .click();
  await expect(
    page.getByText(`Round 1: ${host.topicTitle}`, { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: "Continue to Next Round", exact: true })
    .click();
  await page.getByRole("button", { name: "Change topic", exact: true }).click();
  const temporary = "A temporary session topic?";
  await page.getByLabel("Prompt", { exact: true }).fill(temporary);
  await page.getByRole("button", { name: "Save prompt", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: temporary, exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Round settings", exact: true })
    .click();
  await page.getByLabel("End round by", { exact: true }).selectOption("timer");
  await page
    .getByLabel("Round duration in minutes", { exact: true })
    .fill("10");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  for (const guest of guests) {
    await guest
      .getByRole("button", { name: "Leave lobby", exact: true })
      .click();
    await expect(guest).toHaveURL(/\/$/);
  }
  await page.getByRole("button", { name: "Leave lobby", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  const listings = apiContract.publicLobbies.response.parse(
    await (await page.request.get(apiContract.publicLobbies.path)).json(),
  );
  expect(listings.find((lobby) => lobby.lobbyId === id)).toMatchObject({
    state: "EMPTY",
    topicTitle: "Can you cheat in a dream?",
    sideAvailability: [true, true],
  });
  const next = await join({ intent: "spectator" });
  expect(next.lobbyId).toBe(host.lobbyId);
  expect(next.sessionId).not.toBe(host.sessionId);
  expect(next.hostIdentity).toBe(next.participantIdentity);
  expect(next.isCreator).toBe(true);
  expect(
    (
      await page.request.post(`/api/topics/${id}/participants`, {
        data: { lobbyId: id, token: host.token },
      })
    ).status(),
  ).toBe(401);
  await openRoom(page, next);
  await expect(page.getByText("Hello from the previous group.")).toHaveCount(0);
  await expect(page.getByText("Manual ending", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Round history", exact: true })
    .click();
  await expect(
    page.getByText(
      "No completed rounds yet. Finished rounds will appear here.",
    ),
  ).toBeVisible();
});
