import { randomUUID } from "node:crypto";
import type { RoundPrompt } from "../topics/contract.js";
import { recordVote, type Voting } from "./voting.js";
import type { LobbyState } from "./contract.js";
import type { SpeakingTurns } from "../topics/turns.js";

export type PublicLobbyState = {
  topicId: string;
  sessionId?: string | null;
  emptySince?: Date | null;
  hostIdentity: string | null;
  state: LobbyState;
  roundId?: string | null;
  currentPrompt?: RoundPrompt | null;
  roundEndsAt?: Date | null;
  turns?: SpeakingTurns | null;
  voting?: Voting | null;
};

export interface PublicLobbyStateStore {
  markEmpty(
    topicId: string,
    sessionId: string | null,
    since: Date | null,
  ): Promise<boolean>;
  reset(topicId: string, sessionId: string | null): Promise<boolean>;
  claimHost(topicId: string, identity: string): Promise<PublicLobbyState>;
  find(topicId: string): Promise<PublicLobbyState | undefined>;
  list(): Promise<PublicLobbyState[]>;
  delete(topicId: string): Promise<void>;
  updateHost(
    topicId: string,
    expectedIdentity: string,
    identity: string | null,
  ): Promise<boolean>;
  updatePrompt(
    id: string,
    roundId: string | null,
    host: string,
    prompt: RoundPrompt,
  ): Promise<boolean>;
  updateState(
    topicId: string,
    expectedState: LobbyState,
    state: LobbyState,
    roundEndsAt?: Date | null,
    voting?: Voting | null,
    roundId?: string,
    expectedRoundId?: string | null,
    turns?: SpeakingTurns | null,
  ): Promise<boolean>;
  dueRounds(now: Date): Promise<PublicLobbyState[]>;
  dueVotes(now: Date): Promise<PublicLobbyState[]>;
  submitVote(
    id: string,
    identity: string,
    roundId: string,
    choice: "0" | "1" | null,
  ): Promise<boolean>;
  close(): Promise<void>;
}

export function createMemoryPublicLobbyStateStore(
  initial: PublicLobbyState[] = [],
): PublicLobbyStateStore {
  const states = new Map(initial.map((state) => [state.topicId, state]));

  return {
    async markEmpty(topicId, sessionId, since) {
      const current = states.get(topicId);
      if (
        !current ||
        current.state === "EMPTY" ||
        (current.sessionId ?? null) !== sessionId
      )
        return false;
      states.set(topicId, { ...current, emptySince: since });
      return true;
    },
    async reset(topicId, sessionId) {
      const current = states.get(topicId);
      if (
        !current ||
        current.state === "EMPTY" ||
        (current.sessionId ?? null) !== sessionId
      )
        return false;
      states.set(topicId, {
        topicId,
        state: "EMPTY",
        sessionId: randomUUID(),
        emptySince: null,
        hostIdentity: null,
        roundId: null,
        currentPrompt: null,
        roundEndsAt: null,
        voting: null,
        turns: null,
      });
      return true;
    },
    async claimHost(topicId, identity) {
      const current = states.get(topicId) ?? {
        topicId,
        hostIdentity: null,
        state: "WAITING" as const,
      };
      const claimed =
        current.hostIdentity === null
          ? {
              ...current,
              hostIdentity: identity,
              state:
                current.state === "EMPTY"
                  ? ("WAITING" as const)
                  : current.state,
              emptySince: null,
            }
          : current;
      states.set(topicId, claimed);
      return claimed;
    },
    async find(topicId) {
      return states.get(topicId);
    },
    async list() {
      return [...states.values()];
    },
    async delete(topicId) {
      states.delete(topicId);
    },
    async updateHost(topicId, expectedIdentity, identity) {
      const current = states.get(topicId);
      if (!current || current.hostIdentity !== expectedIdentity) return false;
      states.set(topicId, { ...current, hostIdentity: identity });
      return true;
    },
    async updatePrompt(id, roundId, host, prompt) {
      const current = states.get(id);
      if (
        !current ||
        current.state !== "WAITING" ||
        (current.roundId ?? null) !== roundId ||
        current.hostIdentity !== host
      )
        return false;
      states.set(id, { ...current, currentPrompt: structuredClone(prompt) });
      return true;
    },
    async updateState(
      topicId,
      expectedState,
      state,
      roundEndsAt,
      voting,
      roundId,
      expectedRoundId,
      turns,
    ) {
      const current = states.get(topicId);
      if (
        !current ||
        current.state !== expectedState ||
        (expectedRoundId !== undefined &&
          (current.roundId ?? null) !== expectedRoundId)
      )
        return false;
      states.set(topicId, {
        ...current,
        state,
        ...(roundId !== undefined ? { roundId } : {}),
        ...(roundEndsAt !== undefined ? { roundEndsAt } : {}),
        ...(voting !== undefined ? { voting } : {}),
        ...(turns !== undefined ? { turns } : {}),
      });
      return true;
    },
    async dueRounds(now) {
      return [...states.values()].filter(
        (lobby) =>
          lobby.state === "DEBATE_IN_PROGRESS" &&
          lobby.roundEndsAt &&
          lobby.roundEndsAt <= now,
      );
    },
    async dueVotes(now) {
      return [...states.values()].filter(
        (lobby) =>
          lobby.state === "VOTING" &&
          lobby.voting &&
          Date.parse(lobby.voting.endsAt) <= now.getTime(),
      );
    },
    async submitVote(id, identity, roundId, choice) {
      const current = states.get(id);
      if (
        !current ||
        current.state !== "VOTING" ||
        current.voting?.roundId !== roundId
      )
        return false;
      const voting = recordVote(current.voting, identity, choice, new Date());
      if (!voting) return false;
      states.set(id, { ...current, voting });
      return true;
    },
    async close() {},
  };
}
