import { expect, test, type Page } from "@playwright/test";
import { apiContract, type JoinResult } from "@impromptu/api/contracts";

test.use({ baseURL: process.env.LIVE_E2E_BASE_URL ?? "http://127.0.0.1:5173" });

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

for (const kind of ["public", "private", "reusable"] as const) {
  test(`${kind} lobby closes immediately when the last debater leaves`, async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    const watch = (client: Page) =>
      client.on("pageerror", (e) => errors.push(e.message));
    watch(page);
    let host: JoinResult | undefined;
    const guests: Page[] = [];
    try {
      if (kind === "reusable") {
        const topics = apiContract.topics.response.parse(
          await (await page.request.get("/api/topics")).json(),
        );
        const topic = topics.find((t) => t.id === "privacy-right");
        test.skip(
          !topic || topic.debaterCount > 0 || topic.spectatorCount > 0,
          "Do not disturb an occupied public room.",
        );
      }
      const response =
        kind === "reusable"
          ? await page.request.post("/api/topics/privacy-right/join", {
              data: { intent: "spectator" },
            })
          : await page.request.post("/api/topics", {
              data: {
                name: `Recovery ${kind} ${Date.now()}?`,
                sides: ["Yes: keep it clear", "No: leave it stuck"],
                category: "Miscellaneous",
                visibility: kind,
                displayName: "Recovery host",
                intent: "spectator",
              },
            });
      expect(response.ok()).toBe(true);
      host = apiContract.join.response.parse(await response.json());
      await openRoom(page, host);
      for (const sideIndex of [0, 1] as const) {
        const joinResponse = await page.request.post(
          kind === "private"
            ? "/api/topics/join-code"
            : `/api/topics/${host.topicId}/join`,
          {
            data: {
              intent: "debater",
              sideIndex,
              displayName: sideIndex === 0 ? "Recovery Ada" : "Recovery Grace",
              ...(kind === "private" ? { code: host.joinCode } : {}),
            },
          },
        );
        expect(joinResponse.ok()).toBe(true);
        const join = apiContract.join.response.parse(await joinResponse.json());
        const guest = await context.newPage();
        guests.push(guest);
        watch(guest);
        await openRoom(guest, join);
      }
      await expect(
        page.getByText("Recovery Grace: Not ready", { exact: true }),
      ).toBeVisible();
      for (const guest of guests)
        await guest.getByRole("button", { name: "Ready", exact: true }).click();
      await page
        .getByRole("button", { name: "Start debate", exact: true })
        .click();
      await expect(
        page.getByText("Debate in progress ...", { exact: true }),
      ).toBeVisible();
      const active = page.locator('article[data-speaking="true"]');
      for (const viewport of [
        { width: 1440, height: 1000 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        const badge = await active
          .getByText("Speaking", { exact: true })
          .boundingBox();
        const report = await active
          .getByRole("button", {
            name: "Report user: Recovery Ada",
            exact: true,
          })
          .boundingBox();
        expect(badge).not.toBeNull();
        expect(report).not.toBeNull();
        expect(badge!.x + badge!.width).toBeLessThanOrEqual(report!.x);
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      await guests[0]
        .getByRole("button", { name: "Leave lobby", exact: true })
        .click();
      await expect(guests[0]).toHaveURL(/\/$/);
      await expect(
        page.getByText("Debater disconnected", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("Debate in progress ...", { exact: true }),
      ).toBeVisible();
      await guests[1]
        .getByRole("button", { name: "Leave lobby", exact: true })
        .click();
      await expect(guests[1]).toHaveURL(/\/$/);
      await expect(page).toHaveURL(/\/$/, { timeout: 5000 });
      await expect(
        page.getByText("The lobby was closed. You have returned home."),
      ).toBeVisible();
      const topics = apiContract.topics.response.parse(
        await (await page.request.get("/api/topics")).json(),
      );
      if (kind === "reusable")
        expect(topics.find((t) => t.id === host!.topicId)).toMatchObject({
          state: "EMPTY",
          sideAvailability: [true, true],
          debaterCount: 0,
          spectatorCount: 0,
        });
      else expect(topics.some((t) => t.id === host!.topicId)).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      for (const guest of guests) await guest.close();
      if (host)
        await page.request.post(
          `/api/topics/${host.topicId}/${kind === "reusable" ? "leave" : "close"}`,
          { data: { lobbyId: host.lobbyId, token: host.token } },
        );
    }
  });
}

for (const visibility of ["public", "private"] as const) {
  test(`${visibility} debate starts with two ready debaters and no spectators`, async ({
    page,
    context,
  }) => {
    test.setTimeout(60_000);
    let host: JoinResult | undefined;
    const guest = await context.newPage();
    try {
      const response = await page.request.post("/api/topics", {
        data: {
          name: `No audience required ${visibility} ${Date.now()}?`,
          sides: ["Yes", "No"],
          category: "Miscellaneous",
          visibility,
          displayName: "Debater host",
          intent: "debater",
          sideIndex: 0,
        },
      });
      expect(response.ok()).toBe(true);
      host = apiContract.join.response.parse(await response.json());
      await openRoom(page, host);
      const joined = await page.request.post(
        visibility === "private"
          ? "/api/topics/join-code"
          : `/api/topics/${host.topicId}/join`,
        {
          data: {
            intent: "debater",
            sideIndex: 1,
            displayName: "Debater guest",
            ...(visibility === "private" ? { code: host.joinCode } : {}),
          },
        },
      );
      expect(joined.ok()).toBe(true);
      await openRoom(
        guest,
        apiContract.join.response.parse(await joined.json()),
      );
      await expect(
        page.getByText("Debater guest: Not ready", { exact: true }),
      ).toBeVisible();
      for (const client of [page, guest])
        await client
          .getByRole("button", { name: "Ready", exact: true })
          .click();
      const start = page.getByRole("button", {
        name: "Start debate",
        exact: true,
      });
      await expect(start).toBeEnabled();
      await start.click();
      for (const client of [page, guest])
        await expect(
          client.getByText("Debate in progress ...", { exact: true }),
        ).toBeVisible();
      const snapshot = apiContract.roomParticipants.response.parse(
        await (
          await page.request.post(`/api/topics/${host.topicId}/participants`, {
            data: { lobbyId: host.lobbyId, token: host.token },
          })
        ).json(),
      );
      expect(snapshot.participants).toHaveLength(2);
      expect(snapshot.participants.every((p) => p.role === "debater")).toBe(
        true,
      );
      expect(snapshot.state).toBe("DEBATE_IN_PROGRESS");
    } finally {
      if (host)
        await page.request.post(`/api/topics/${host.topicId}/close`, {
          data: { lobbyId: host.lobbyId, token: host.token },
        });
      await guest.close();
    }
  });
}

test("a debater rejoins after media failure and a late spectator votes while voting is open", async ({
  page,
  context,
}) => {
  test.setTimeout(90000);
  let host: JoinResult | undefined;
  const guest = await context.newPage();
  const viewer = await context.newPage();
  try {
    const response = await page.request.post("/api/topics", {
      data: {
        name: `Rejoin and vote ${Date.now()}?`,
        sides: ["Yes: welcome back", "No: keep it closed"],
        category: "Miscellaneous",
        visibility: "private",
        displayName: "Returning host",
        intent: "debater",
        sideIndex: 0,
      },
    });
    expect(response.ok()).toBe(true);
    host = apiContract.join.response.parse(await response.json());
    await openRoom(page, host);
    const joined = await page.request.post("/api/topics/join-code", {
      data: {
        code: host.joinCode,
        displayName: "Returning guest",
        intent: "debater",
        sideIndex: 1,
      },
    });
    expect(joined.ok()).toBe(true);
    const original = apiContract.join.response.parse(await joined.json());
    await openRoom(guest, original);
    await expect(
      page.getByText("Returning guest: Not ready", { exact: true }),
    ).toBeVisible();
    for (const client of [page, guest])
      await client.getByRole("button", { name: "Ready", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Start debate", exact: true }),
    ).toBeEnabled();
    await page
      .getByRole("button", { name: "Start debate", exact: true })
      .click();
    await expect(
      guest.getByText("Debate in progress ...", { exact: true }),
    ).toBeVisible();
    // Fail capture once on reload, then let the real LiveKit client reconnect normally.
    await guest.addInitScript(() => {
      if (sessionStorage.getItem("qa.fail-media") !== "once") return;
      sessionStorage.removeItem("qa.fail-media");
      const capture = navigator.mediaDevices.getUserMedia.bind(
        navigator.mediaDevices,
      );
      let blocked = true;
      navigator.mediaDevices.getUserMedia = (constraints) => {
        if (blocked) {
          blocked = false;
          return Promise.reject(
            new DOMException("Camera permission blocked", "NotAllowedError"),
          );
        }
        return capture(constraints);
      };
    });
    await guest.evaluate(() => sessionStorage.setItem("qa.fail-media", "once"));
    await guest.reload();
    await expect(guest).toHaveURL(/\/$/);
    await guest
      .getByRole("button", { name: "Rejoin debate", exact: true })
      .click();
    await expect(
      guest.getByText("Debate in progress ...", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Returning guest (you)", { exact: true }),
    ).toHaveCount(0);
    await expect
      .poll(async () => {
        const result = await page.request.post(
          `/api/topics/${host!.topicId}/participants`,
          { data: { lobbyId: host!.lobbyId, token: host!.token } },
        );
        const snapshot = apiContract.roomParticipants.response.parse(
          await result.json(),
        );
        return snapshot.participants.filter((p) => p.role === "debater").length;
      })
      .toBe(2);
    const restored = await guest.evaluate(
      (id) => JSON.parse(sessionStorage.getItem(`impromptu.room.${id}`)!),
      original.topicId,
    );
    expect(restored.participantIdentity).toBe(original.participantIdentity);
    expect(restored.sideIndex).toBe(1);
    expect(restored.role).toBe("debater");
    await page.getByRole("button", { name: "End round", exact: true }).click();
    await expect(
      page.getByRole("timer", { name: "Voting time remaining" }),
    ).toBeVisible();
    const late = await page.request.post("/api/topics/join-code", {
      data: {
        code: host.joinCode,
        displayName: "Late spectator",
        intent: "spectator",
      },
    });
    expect(late.ok()).toBe(true);
    await openRoom(viewer, apiContract.join.response.parse(await late.json()));
    const vote = viewer.getByRole("button", {
      name: /^Yes: welcome back/,
    });
    await expect(vote).toBeEnabled();
    await vote.click();
    await expect(vote).toHaveAttribute("aria-pressed", "true");
    await expect(
      viewer.getByText("1 spectator vote", { exact: true }),
    ).toBeVisible();
    await vote.click();
    await expect(vote).toHaveAttribute("aria-pressed", "false");
  } finally {
    if (host)
      await page.request.post(`/api/topics/${host.topicId}/close`, {
        data: { lobbyId: host.lobbyId, token: host.token },
      });
    await guest.close();
    await viewer.close();
  }
});
