import { expect, test } from "./lobby-fixture";
import { apiContract } from "@impromptu/api/contracts";

test("loads backend topics and enters a debate", async ({
  page,
  trackLobby,
}) => {
  let joinRequests = 0;
  let leaveRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/join")) {
      joinRequests += 1;
    }
    if (request.method() === "POST" && request.url().endsWith("/leave")) {
      leaveRequests += 1;
    }
  });

  await page.goto("/");

  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Choose a topic and side to debate",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Can you cheat in a dream?" }),
  ).toBeVisible();
  const dreamTopic = page.locator('[data-slot="card"]').filter({
    has: page.getByRole("heading", { name: "Can you cheat in a dream?" }),
  });
  await expect(dreamTopic.getByText("Both sides open")).toBeVisible();
  await expect(
    dreamTopic.getByText("Yes: intention still matters", { exact: true }),
  ).toBeVisible();
  await expect(
    dreamTopic.getByText("No: dreams are involuntary", { exact: true }),
  ).toBeVisible();

  await dreamTopic
    .getByRole("button", {
      name: /Debate.*Yes: intention still matters/,
    })
    .click();
  const preJoin = page.getByRole("dialog");
  await expect(preJoin.getByText("Debate this topic")).toBeVisible();
  await expect(preJoin.getByText("Your position")).toBeVisible();
  await expect(
    preJoin.getByText(
      "You will join as a debater with your camera and microphone.",
    ),
  ).toHaveCount(0);
  await preJoin.getByPlaceholder("Display name").fill("Playwright Guest");
  await preJoin.getByRole("button", { name: "Debate" }).click();

  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Can you cheat in a dream?",
    }),
  ).toBeVisible();
  await expect(page.getByText("Sides filled")).toBeVisible();
  await expect(page.getByText("1 of 2", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Spectators").locator("..").getByText("0", { exact: true }),
  ).toBeVisible();
  await expect(page.getByTitle("Only spectators can vote.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Yes: intention still matters/ }),
  ).toHaveCount(0);
  const firstSide = page.getByRole("article").filter({
    has: page.getByRole("heading", {
      name: "Yes: intention still matters",
    }),
  });
  await expect(firstSide.locator("video")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Leave lobby" }).click();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Choose a topic and side to debate",
    }),
  ).toBeVisible();
  await expect(dreamTopic.getByText("Both sides open")).toBeVisible();
  expect(joinRequests).toBe(1);
  expect(leaveRequests).toBe(1);

  const reservations = await Promise.all(
    ["Reserved debater one", "Reserved debater two"].map(
      async (displayName, sideIndex) => {
        const response = await page.request.post(
          "/api/topics/dream-cheating/join",
          {
            data: { displayName, intent: "debater", sideIndex },
          },
        );
        expect(response.ok()).toBe(true);
        const join = apiContract.join.response.parse(await response.json());
        trackLobby(join);
        return join;
      },
    ),
  );

  await expect(
    dreamTopic.getByText("No debate positions available"),
  ).toBeVisible();
  const occupiedResponse = await page.request.post(
    "/api/topics/dream-cheating/join",
    {
      data: { displayName: "Race Guest", intent: "debater", sideIndex: 0 },
    },
  );
  expect(occupiedResponse.status()).toBe(409);
  expect(await occupiedResponse.json()).toMatchObject({
    code: "SIDE_UNAVAILABLE",
  });

  await Promise.all(
    reservations.map(async (reservation) => {
      const response = await page.request.post(
        "/api/topics/dream-cheating/leave",
        {
          data: {
            lobbyId: reservation.lobbyId,
            token: reservation.token,
          },
        },
      );
      expect(response.ok()).toBe(true);
    }),
  );

  await expect(dreamTopic.getByText("Both sides open")).toBeVisible();
  await dreamTopic.getByRole("button", { name: "Watch live" }).click();
  await expect(
    page.getByRole("textbox", { name: "Display name", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Leave lobby" }).click();
  await expect(dreamTopic.getByText("Both sides open")).toBeVisible();
  expect(joinRequests).toBe(2);
  expect(leaveRequests).toBe(2);

  await page.goto("/debates/dream-cheating");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Choose a topic and side to debate",
    }),
  ).toBeVisible();
  expect(joinRequests).toBe(2);
});

test("spectators can vote during voting and chat while debaters have a read-only view", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await page.getByRole("button", { name: "Create debate" }).click();
  await page.getByText("Write your own", { exact: true }).click();
  await page.getByText("Miscellaneous", { exact: true }).click();
  await page.getByLabel("Visibility").selectOption("private");
  await page
    .getByLabel("Topic question")
    .fill(`Voting acceptance ${Date.now()}`);
  await page
    .getByLabel("Affirmative position")
    .fill("Yes: intention still matters");
  await page.getByLabel("Opposing position").fill("No: dreams are involuntary");
  await page.getByLabel("Creator display name").fill("Debater Guest");
  await page.getByLabel("Join as").selectOption("0");
  await page.getByRole("button", { name: "Create and join" }).click();
  await page
    .getByRole("button", { name: "Invite people", exact: true })
    .click();
  const code = await page.locator("code").innerText();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByText("Sides filled", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);

  const spectator = await page.context().newPage();
  await spectator.goto("/");
  await spectator.getByRole("button", { name: "Create debate" }).click();
  await spectator.getByRole("tab", { name: "Join", exact: true }).click();
  await spectator.getByLabel("Lobby code", { exact: true }).fill(code);
  await spectator.getByRole("button", { name: "Find lobby" }).click();
  await spectator
    .getByLabel("Your display name", { exact: true })
    .fill("Spectator");
  await spectator
    .getByRole("combobox", { name: "Position", exact: true })
    .selectOption("spectator");
  await spectator
    .getByRole("button", { name: "Join private lobby", exact: true })
    .click();
  await expect(
    spectator.getByRole("textbox", { name: "Display name", exact: true }),
  ).toBeVisible();
  await expect(
    spectator
      .getByText("Spectators")
      .locator("..")
      .getByText("1", { exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByText("Spectators").locator("..").getByText("1", { exact: true }),
  ).toBeVisible({ timeout: 15_000 });

  const opponent = await page.context().newPage();
  await opponent.goto("/");
  await opponent.getByRole("button", { name: "Create debate" }).click();
  await opponent.getByRole("tab", { name: "Join", exact: true }).click();
  await opponent.getByLabel("Lobby code", { exact: true }).fill(code);
  await opponent.getByRole("button", { name: "Find lobby" }).click();
  await opponent
    .getByLabel("Your display name", { exact: true })
    .fill("Opponent");
  await opponent
    .getByRole("combobox", { name: "Position", exact: true })
    .selectOption("1");
  await opponent
    .getByRole("button", { name: "Join private lobby", exact: true })
    .click();
  await expect(
    spectator.getByRole("button", { name: /No: dreams are involuntary.*vote/ }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Opponent: Not ready", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Ready", exact: true }).click();
  await opponent.getByRole("button", { name: "Ready", exact: true }).click();
  await page.getByRole("button", { name: "Start debate", exact: true }).click();
  await expect(spectator.getByText("Debate in progress ...")).toBeVisible();
  await page.getByRole("button", { name: "End round", exact: true }).click();
  await expect(
    spectator.getByRole("timer", { name: "Voting time remaining" }),
  ).toBeVisible();

  const noVote = spectator.getByRole("button", {
    name: /No: dreams are involuntary.*vote/,
  });
  await noVote.click();
  await expect(spectator.getByText("Your vote was received.")).toBeVisible();
  await expect(spectator.getByText("1 spectator vote")).toBeVisible();
  await expect(page.getByText("1 vote", { exact: true })).toBeVisible();
  await expect(page.getByTitle("Only spectators can vote.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Yes: intention still matters/ }),
  ).toHaveCount(0);
  await noVote.click();
  await expect(noVote).toHaveAttribute("aria-pressed", "false");
  await expect(spectator.getByText("0 spectator votes")).toBeVisible();

  await spectator
    .getByRole("textbox", { name: "Display name", exact: true })
    .fill("Audience Guest");
  await spectator.getByRole("button", { name: "Continue" }).click();
  await expect(
    spectator.getByRole("textbox", { name: "Message" }),
  ).toBeVisible();

  await spectator
    .getByRole("textbox", { name: "Message" })
    .fill("Hello from spectator");
  await spectator.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(/Hello from spectator/)).toBeVisible();
  await expect(page.locator("time")).toHaveText(/\d{1,2}:\d{2}/);
  await expect(page.locator("time")).toHaveAttribute("datetime", /^\d{4}-/);

  await expect(page.getByRole("textbox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send message" })).toHaveCount(
    0,
  );

  await noVote.click();
  await expect(spectator.getByText("1 spectator vote")).toBeVisible();
  // The names and final totals must survive a debater disconnecting.
  await opponent.getByRole("button", { name: "Leave lobby" }).click();
  for (const viewer of [page, spectator]) {
    const results = viewer.getByRole("region", { name: "Round results" });
    await expect(results).toBeVisible({ timeout: 35_000 });
    await expect(results.getByText("Opponent wins the round.")).toBeVisible();
    await expect(
      results.getByText("Debater Guest", { exact: true }),
    ).toBeVisible();
    await expect(results.getByText("Opponent", { exact: true })).toBeVisible();
    await expect(results.getByRole("definition")).toHaveText([
      "0 votes",
      "1 vote",
    ]);
    await expect(
      viewer.getByText("Voting is closed", { exact: true }),
    ).toHaveCount(2);
    await expect(
      viewer.getByRole("button", { name: /No: dreams are involuntary.*vote/ }),
    ).toHaveCount(0);
  }
  await spectator.reload();
  await expect(
    spectator
      .getByRole("region", { name: "Round results" })
      .getByText("Opponent wins the round."),
  ).toBeVisible();
  await spectator.getByRole("button", { name: "Leave lobby" }).click();
  await page.getByRole("button", { name: "Close lobby" }).click();
});

test("participants switch between spectating and debating in the room", async ({
  page,
}) => {
  await page.goto("/");
  const topic = page.locator('[data-slot="card"]').filter({
    has: page.getByRole("heading", { name: "Can you cheat in a dream?" }),
  });
  await topic.getByRole("button", { name: "Watch live" }).click();
  await page.getByRole("tab", { name: /Participants/ }).click();

  const participants = page.getByRole("region", { name: "Participants" });
  const debaters = participants.getByRole("region", { name: /^Debaters/ });
  const spectators = participants.getByRole("region", { name: /^Spectators/ });
  await expect(spectators.getByText("Spectator (you)")).toBeVisible();

  await debaters
    .getByRole("button", { name: /Debate.*No: dreams are involuntary/ })
    .click();
  await page
    .getByRole("dialog")
    .getByPlaceholder("Display name")
    .fill("Switcher");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Debate" })
    .click();

  await expect(debaters.getByText("Switcher (you)")).toBeVisible({
    timeout: 15_000,
  });
  await expect(spectators.getByText("No spectators yet.")).toBeVisible();

  await debaters.getByRole("button", { name: "Spectate" }).click();
  await expect(spectators.getByText("Spectator (you)")).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    page.getByRole("heading", { name: "Debaters 0 of 2" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Leave lobby" }).click();
  await expect(topic.getByText("Both sides open")).toBeVisible();
});

test("manages an account across registration, login, editing, and deletion", async ({
  page,
}) => {
  const username = `e2e_${Date.now().toString(36)}`;
  const password = "e2e-password-123";

  await page.goto("/account");
  await expect(page).toHaveURL(/\/login\?redirectTo=%2Faccount$/);

  await page.getByRole("link", { name: "Create an account" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Enter a username.")).toBeVisible();

  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Email").fill(`${username}@example.com`);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(
    page.getByRole("heading", { name: "Account created" }),
  ).toBeVisible();

  await page.reload();
  await page.goto("/account");
  await expect(
    page.getByRole("heading", { name: "Your account" }),
  ).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveValue(`${username}@example.com`);

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();

  await page.getByRole("link", { name: "Log in" }).click();
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Incorrect username, email, or password.",
  );

  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  const accountMenu = page.getByRole("button", { name: username });
  await expect(accountMenu).toBeVisible();

  await accountMenu.click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await page.getByLabel("Display name").fill(`${username}_display`);
  await page.getByLabel("Username").fill(`${username}_edited`);
  await page.getByLabel("Email").fill(`${username}_edited@example.com`);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Profile updated.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: `${username}_display` }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Delete account" }).click();
  await expect(
    page.getByRole("heading", { name: "Delete your account?" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Permanently delete" }).click();
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
});

test("keeps topic browsing, tags, filters, and code entry available on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Create debate", exact: true })
    .click();
  await page.getByText("Write your own", { exact: true }).click();
  await page.getByRole("radio", { name: "Society", exact: true }).check();
  await page.getByText("Tags · Optional", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Beginner-friendly" }).check();
  await page
    .getByRole("combobox", { name: "Visibility", exact: true })
    .selectOption("public");
  await page.getByText("Choose a topic", { exact: true }).click();
  await page.getByRole("button", { name: "Select prewritten topic" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page
    .getByRole("checkbox", { name: "Entertainment", exact: true })
    .check();
  await page
    .getByRole("button", {
      name: "What is better, anime or manga?",
      exact: true,
    })
    .click();
  await expect(page.getByLabel("Topic question", { exact: true })).toHaveValue(
    "What is better, anime or manga?",
  );
  await expect(
    page.getByRole("combobox", { name: "Visibility", exact: true }),
  ).toHaveValue("public");
  await page.getByText("Tags · 1 selected", { exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Beginner-friendly" }),
  ).toBeChecked();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Join with code", exact: true })
    .click();
  await expect(page.getByLabel("Lobby code", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  const philosophy = page.getByRole("checkbox", {
    name: "Philosophy",
    exact: true,
  });
  await philosophy.focus();
  await philosophy.press("Space");
  await expect(philosophy).toBeChecked();
  await page.getByRole("checkbox", { name: "Casual", exact: true }).check();
  await page.getByLabel("Minimum", { exact: true }).fill("1");
  await page.getByLabel("At least one debate side is open").check();
  await page.getByRole("button", { name: "Apply filters" }).click();
  await page.getByRole("button", { name: "Filter (4)", exact: true }).click();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Philosophy", exact: true }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: "Casual", exact: true }),
  ).not.toBeChecked();
  await expect(page.getByLabel("Minimum", { exact: true })).toHaveValue("");
  await expect(
    page.getByLabel("At least one debate side is open"),
  ).not.toBeChecked();
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(
    page.getByRole("button", { name: "Filter", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("account navigation remains reachable with a long name at narrow widths", async ({
  page,
}) => {
  const displayName = "A participant with a long display name";
  await page.route(`**${apiContract.session.path}`, (route) =>
    route.fulfill({
      json: {
        account: {
          id: "d3000000-0000-4000-8000-000000000001",
          username: "mobile_demo",
          displayName,
          email: "mobile@example.test",
          avatar: null,
          createdAt: "2026-12-06T00:00:00.000Z",
        },
      },
    }),
  );
  await page.goto("/");
  const navigation = page.getByRole("navigation", {
    name: "Account",
    exact: true,
  });
  const controls = [
    navigation.getByRole("button", { name: "Preparation", exact: true }),
    navigation.getByRole("button", { name: /Switch to .* mode/ }),
    navigation.getByRole("button", { name: displayName, exact: true }),
  ];
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    for (const control of controls) {
      await expect(control).toBeVisible();
      await expect
        .poll(async () => {
          const box = await control.boundingBox();
          return Boolean(box && box.x >= 0 && box.x + box.width <= width);
        })
        .toBe(true);
    }
  }
});
