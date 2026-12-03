import { z } from "zod";

/** Pause between turns while "Time's up" shows and the next debater gets ready. */
export const TURN_TRANSITION_SECONDS = 3;
export const DEFAULT_TURN_SECONDS = 60;
export const turnLengthOptions = [30, 45, 60, 90, 120] as const;

export const speakingTurnsSchema = z.strictObject({
  startedAt: z.iso.datetime(),
  turnSeconds: z.number().int().min(15).max(600),
});
export type SpeakingTurns = z.output<typeof speakingTurnsSchema>;

export type SpeakingTurn = {
  /** Zero-based count of turns since the round started. */
  index: number;
  /** The side whose tile is highlighted: the speaker, or the next speaker once time is up. */
  sideIndex: 0 | 1;
  secondsRemaining: number;
  timesUp: boolean;
  /** Milliseconds until the displayed value next changes. */
  msUntilChange: number;
};

/**
 * Derives the current speaking turn from the round's start so that every
 * participant computes the same speaker and countdown without extra messages.
 * Side 0 speaks first; each turn is followed by a short "Time's up" pause in
 * which the highlight has already moved to the next debater.
 */
export function speakingTurnAt(
  turns: SpeakingTurns,
  now: number,
): SpeakingTurn {
  const turnMs = turns.turnSeconds * 1000;
  const cycleMs = turnMs + TURN_TRANSITION_SECONDS * 1000;
  const elapsed = Math.max(0, now - Date.parse(turns.startedAt));
  const index = Math.floor(elapsed / cycleMs);
  const intoCycle = elapsed - index * cycleMs;

  if (intoCycle < turnMs) {
    const remainingMs = turnMs - intoCycle;
    return {
      index,
      sideIndex: index % 2 === 0 ? 0 : 1,
      secondsRemaining: Math.ceil(remainingMs / 1000),
      timesUp: false,
      msUntilChange: remainingMs % 1000 || 1000,
    };
  }
  return {
    index,
    sideIndex: index % 2 === 0 ? 1 : 0,
    secondsRemaining: 0,
    timesUp: true,
    msUntilChange: cycleMs - intoCycle,
  };
}
