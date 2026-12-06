import { describe, expect, it } from "vitest";

import { calculateStatistics, createMemoryDebateResultStore } from "./store.js";

describe("debate statistics", () => {
  it("returns zero values for an account without debate history", async () => {
    const store = createMemoryDebateResultStore();
    await expect(store.statisticsFor("new-user")).resolves.toEqual({
      totalDebates: 0,
      wins: 0,
      losses: 0,
      winPercentage: 0,
    });
  });

  it("calculates wins, losses, draws, and percentage from recorded results", async () => {
    expect(calculateStatistics(["win", "loss", "win", "draw"])).toEqual({
      totalDebates: 4,
      wins: 2,
      losses: 1,
      winPercentage: 50,
    });
  });

  it("records each account once per lobby and reflects later results", async () => {
    const store = createMemoryDebateResultStore();
    const participants = [
      { accountId: "ada", sideIndex: 0 as const },
      { accountId: "grace", sideIndex: 1 as const },
    ];
    await store.recordResults("round-1", participants, 0);
    await store.recordResults("round-1", participants, 0);
    await store.recordResults("round-2", participants, 1);

    await expect(store.statisticsFor("ada")).resolves.toEqual({
      totalDebates: 2,
      wins: 1,
      losses: 1,
      winPercentage: 50,
    });
  });
});

it("keeps completed rounds immutable, ordered, and independent of account statistics retries", async () => {
  const store = createMemoryDebateResultStore();
  const summary = {
    lobbyId: "lobby",
    roundId: "round-2",
    prompt: "Original prompt",
    sides: ["For", "Against"] as [string, string],
    debaters: [
      { identity: "ada", name: "Ada", votes: 0 },
      { identity: "grace", name: "Grace", votes: 0 },
    ] as [
      { identity: string; name: string; votes: number },
      { identity: string; name: string; votes: number },
    ],
    winningSide: null,
    completedAt: "2026-11-17T12:02:00.000Z",
  };
  await Promise.all([
    store.completeRound(summary),
    store.completeRound({ ...summary, prompt: "Duplicate" }),
  ]);
  summary.prompt = "Changed next round";
  summary.debaters[0].name = "Changed name";
  await store.completeRound({
    ...summary,
    roundId: "round-1",
    completedAt: "2026-11-17T12:01:00.000Z",
  });
  await store.completeRound({
    ...summary,
    lobbyId: "other-lobby",
    roundId: "other-round",
  });
  const history = await store.roundsFor("lobby");
  expect(history.map((round) => round.roundId)).toEqual(["round-1", "round-2"]);
  expect(history[1]).toMatchObject({
    prompt: "Original prompt",
    winningSide: null,
    debaters: [
      { name: "Ada", votes: 0 },
      { name: "Grace", votes: 0 },
    ],
  });
  history[1]!.sides[0] = "Modified response";
  expect((await store.roundsFor("lobby"))[1]!.sides).toEqual([
    "For",
    "Against",
  ]);
  await expect(store.roundsFor("empty-lobby")).resolves.toEqual([]);
  await expect(store.statisticsFor("ada")).resolves.toMatchObject({
    totalDebates: 3,
    wins: 0,
    losses: 0,
  });
});
