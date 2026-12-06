import { expect, test } from "./lobby-fixture";
import { apiContract } from "@impromptu/api/contracts";

test("the starter topic card reflects its live room", async ({
  page,
  browser,
}) => {
  const viewerContext = await browser.newContext();
  const viewer = await viewerContext.newPage();
  try {
    await Promise.all([page.goto("/"), viewer.goto("/")]);
    await Promise.all([
      page.getByRole("button", { name: "Next topic" }).click(),
      viewer.getByRole("button", { name: "Next topic" }).click(),
    ]);
    await expect(
      viewer.getByRole("heading", { name: "Is lying ever moral?" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Watch live" }).click();
    await expect(viewer.getByText("1 person watching")).toBeVisible();
    await page.getByRole("button", { name: "Leave lobby" }).click();
    await expect(viewer.getByText("No one watching")).toBeVisible();
  } finally {
    await viewerContext.close();
  }
});

test("creating a public topic creates its only lobby and closing it removes the card", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const title = `Can machines dream ${Date.now()}?`;
  const initialCount = apiContract.topics.response.parse(
    await (await page.request.get("/api/topics")).json(),
  ).length;
  const viewerContext = await browser.newContext();
  const viewer = await viewerContext.newPage();
  try {
    await Promise.all([page.goto("/"), viewer.goto("/")]);
    await expect(
      viewer.getByRole("heading", { name: "Can you cheat in a dream?" }),
    ).toBeVisible();
    await viewerContext.setOffline(true);
    await page.getByRole("button", { name: "Create debate" }).click();
    await page.getByText("Write your own", { exact: true }).click();
    await page.getByText("Miscellaneous", { exact: true }).click();
    await page.getByLabel("Topic question").fill(title);
    await page.getByLabel("Affirmative position").fill("Yes, they can");
    await page.getByLabel("Opposing position").fill("No, they cannot");
    await page.getByLabel("Visibility").selectOption("public");
    await page.getByLabel("Creator display name").fill("Public host");
    await page.getByLabel("Join as").selectOption("spectator");
    await page.getByRole("button", { name: "Create and join" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await viewerContext.setOffline(false);
    await expect(viewer.getByText(`1 of ${initialCount + 1}`)).toBeVisible({
      timeout: 20_000,
    });
    const topicHeading = viewer.getByRole("heading", { name: title });
    for (
      let index = 0;
      index < initialCount && (await topicHeading.count()) === 0;
      index += 1
    ) {
      await viewer.getByRole("button", { name: "Next topic" }).click();
    }
    await expect(topicHeading).toBeVisible();
    await expect(viewer.getByText("1 person watching")).toBeVisible();
    await viewer.getByRole("button", { name: "Watch live" }).click();
    await expect(viewer.getByRole("heading", { name: title })).toBeVisible();
    await expect(
      page.getByRole("tab", { name: "Participants 2" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close lobby" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(viewer.getByText("The lobby was closed")).toBeVisible();
    await viewer.getByRole("button", { name: "Go to home" }).click();
    await expect(viewer.getByText(title)).toHaveCount(0);
  } finally {
    await viewerContext.close();
  }
});

test("the host prepares another public round without reconnecting participants", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const title = `Reusable public lobby ${Date.now()}`;
  const initialCount = apiContract.topics.response.parse(
    await (await page.request.get("/api/topics")).json(),
  ).length;
  await page.goto("/");
  await page.getByRole("button", { name: "Create debate" }).click();
  await page.getByText("Write your own", { exact: true }).click();
  await page.getByText("Miscellaneous", { exact: true }).click();
  await page.getByLabel("Topic question").fill(title);
  await page.getByLabel("Affirmative position").fill("Yes, reuse it");
  await page.getByLabel("Opposing position").fill("No, close it");
  await page.getByLabel("Visibility").selectOption("public");
  await page.getByLabel("Creator display name").fill("Host");
  await page.getByLabel("Join as").selectOption("spectator");
  await page.getByRole("button", { name: "Create and join" }).click();
  const guests = [];
  for (const side of ["Yes, reuse it", "No, close it"]) {
    const guest = await page.context().newPage();
    guests.push(guest);
    await guest.goto("/");
    for (
      let index = 0;
      index < initialCount &&
      (await guest.getByRole("heading", { name: title }).count()) === 0;
      index++
    )
      await guest.getByRole("button", { name: "Next topic" }).click();
    await expect(guest.getByRole("heading", { name: title })).toBeVisible();
    await guest
      .getByRole("button", { name: new RegExp(`Debate.*${side}`) })
      .click();
    await guest.getByPlaceholder("Display name").fill(side);
    await guest
      .getByRole("dialog")
      .getByRole("button", { name: "Debate", exact: true })
      .click();
    await expect(guest).toHaveURL(/\/debates\//);
    await expect(guest.getByRole("heading", { name: title })).toBeVisible();
  }
  for (const guest of guests)
    await expect(
      guest.getByText("No, close it: Not ready", { exact: true }),
    ).toBeVisible();
  for (const guest of guests)
    await guest.getByRole("button", { name: "Ready", exact: true }).click();
  const start = page.getByRole("button", { name: "Start debate", exact: true });
  await expect(start).toBeEnabled();
  const mediaBeforeSettings = await page
    .getByRole("article")
    .first()
    .boundingBox();
  const startBeforeSettings = await start.boundingBox();
  await page
    .getByRole("button", { name: "Round settings", exact: true })
    .click();
  await page.getByLabel("End round by", { exact: true }).selectOption("timer");
  await page.getByLabel("Round duration in minutes", { exact: true }).fill("3");
  expect(await page.locator("article").first().boundingBox()).toEqual(
    mediaBeforeSettings,
  );
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await start.boundingBox()).toEqual(startBeforeSettings);
  await page
    .getByRole("button", { name: "Round settings", exact: true })
    .click();
  await expect(page.getByLabel("End round by", { exact: true })).toHaveValue(
    "timer",
  );
  await expect(
    page.getByLabel("Round duration in minutes", { exact: true }),
  ).toHaveValue("3");
  await page.getByLabel("End round by", { exact: true }).selectOption("manual");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Start debate", exact: true }).click();
  await page.getByRole("button", { name: "End round", exact: true }).click();
  await expect(page.getByRole("region", { name: "Round results" })).toBeVisible(
    { timeout: 35_000 },
  );
  const roomUrls = guests.map((guest) => guest.url());
  for (const guest of guests) {
    await expect(
      guest.getByRole("region", { name: "Round results" }),
    ).toBeVisible();
    await expect(
      guest.getByRole("button", { name: "Continue to Next Round" }),
    ).toHaveCount(0);
  }
  await page
    .getByRole("button", { name: "Continue to Next Round", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Start debate", exact: true }),
  ).toBeDisabled();
  for (const guest of guests)
    await expect(
      guest.getByText("No, close it: Not ready", { exact: true }),
    ).toBeVisible();
  for (const guest of guests)
    await guest.getByRole("button", { name: "Ready", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Start debate", exact: true }),
  ).toBeEnabled();
  for (const [index, guest] of guests.entries()) {
    await expect(
      guest.getByRole("region", { name: "Round results" }),
    ).toHaveCount(0);
    await expect(
      guest.getByText("Waiting for the host to start."),
    ).toBeVisible();
    await expect(guest).toHaveURL(roomUrls[index]);
  }
  for (const guest of guests) {
    await guest.getByRole("button", { name: "Leave lobby" }).click();
    await expect(guest).toHaveURL(/\/$/);
    await expect(
      guest.getByRole("heading", { name: "Choose a topic and side to debate" }),
    ).toBeVisible();
  }
  for (const guest of guests) {
    for (
      let index = 0;
      index < initialCount &&
      (await guest.getByRole("heading", { name: title }).count()) === 0;
      index++
    )
      await guest.getByRole("button", { name: "Next topic" }).click();
    const card = guest.locator('[data-slot="card"]').filter({
      has: guest.getByRole("heading", { name: title }),
    });
    await expect(card.getByText("Both sides open")).toBeVisible();
  }
  await expect(
    page.getByRole("button", { name: "Start debate", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start debate", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("region", { name: "Round results" })).toHaveCount(
    0,
  );
  await guests[0]
    .locator('[data-slot="card"]')
    .filter({ has: guests[0].getByRole("heading", { name: title }) })
    .getByRole("button", { name: /Debate.*Yes, reuse it/ })
    .click();
  await guests[0].getByPlaceholder("Display name").fill("Next debater");
  await guests[0]
    .getByRole("dialog")
    .getByRole("button", { name: "Debate", exact: true })
    .click();
  await expect(guests[0]).toHaveURL(/\/debates\//);
  await expect(guests[0].getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("button", { name: "Close lobby" }).click();
});
