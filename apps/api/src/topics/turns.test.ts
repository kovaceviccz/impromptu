import { describe, expect, it } from "vitest";

import { speakingTurnAt, TURN_TRANSITION_SECONDS } from "./turns.js";

const start = Date.parse("2026-11-26T12:00:00.000Z");
const turns = { startedAt: new Date(start).toISOString(), turnSeconds: 60 };

describe("speaking turns", () => {
  it("starts with the first side and counts down each second", () => {
    expect(speakingTurnAt(turns, start)).toMatchObject({
      index: 0,
      sideIndex: 0,
      secondsRemaining: 60,
      timesUp: false,
    });
    expect(speakingTurnAt(turns, start + 1000)).toMatchObject({
      secondsRemaining: 59,
    });
    expect(speakingTurnAt(turns, start + 50_500)).toMatchObject({
      secondsRemaining: 10,
      msUntilChange: 500,
    });
  });

  it("shows time's up at zero and moves the highlight to the other side", () => {
    expect(speakingTurnAt(turns, start + 60_000)).toMatchObject({
      index: 0,
      sideIndex: 1,
      secondsRemaining: 0,
      timesUp: true,
      msUntilChange: TURN_TRANSITION_SECONDS * 1000,
    });
    const secondTurn = start + 60_000 + TURN_TRANSITION_SECONDS * 1000;
    expect(speakingTurnAt(turns, secondTurn)).toMatchObject({
      index: 1,
      sideIndex: 1,
      secondsRemaining: 60,
      timesUp: false,
    });
    expect(
      speakingTurnAt(
        turns,
        secondTurn + 60_000 + TURN_TRANSITION_SECONDS * 1000,
      ),
    ).toMatchObject({ index: 2, sideIndex: 0, timesUp: false });
  });

  it("treats a start time ahead of the local clock as the beginning", () => {
    expect(speakingTurnAt(turns, start - 5000)).toMatchObject({
      index: 0,
      sideIndex: 0,
      secondsRemaining: 60,
    });
  });
});
