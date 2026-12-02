import type { RoundPrompt } from "../topics/contract.js";
import { recordVote, type Voting } from "./voting.js";
import type { LobbyState } from "./contract.js";
import type { SpeakingTurns } from "../topics/turns.js";
import type { LobbyTag, TopicCategory } from "../topics/contract.js";

export class DuplicateLobbyCodeError extends Error {}
export class DuplicateTopicNameError extends Error {}

export type PrivateLobbyRecord = {
  id: string;
  topicId: string;
  name?: string;
  side0?: string | null;
  side1?: string | null;
  category?: TopicCategory;
  tags?: LobbyTag[];
  visibility?: "public" | "private";
  state: LobbyState;
  roundId?: string | null;
  currentPrompt?: RoundPrompt | null;
  roundEndsAt?: Date | null;
  turns?: SpeakingTurns | null;
  voting?: Voting | null;
  codeHash: string | null;
  creatorIdentity: string;
  createdAt: Date;
  expiresAt: Date | null;
};

export interface PrivateLobbyStore {
  create(lobby: PrivateLobbyRecord): Promise<void>;
  listAll(): Promise<PrivateLobbyRecord[]>;
  listPublic(): Promise<PrivateLobbyRecord[]>;
  hasCreatedName(name: string): Promise<boolean>;
  findByCodeHash(codeHash: string): Promise<PrivateLobbyRecord | undefined>;
  findById(id: string): Promise<PrivateLobbyRecord | undefined>;
  updatePrompt(
    id: string,
    roundId: string | null,
    host: string,
    prompt: RoundPrompt,
  ): Promise<boolean>;
  updateState(
    id: string,
    expectedState: LobbyState,
    state: LobbyState,
    roundEndsAt?: Date | null,
    voting?: Voting | null,
    roundId?: string,
    expectedRoundId?: string | null,
    turns?: SpeakingTurns | null,
  ): Promise<boolean>;
  delete(id: string): Promise<void>;
  dueRounds(now: Date): Promise<PrivateLobbyRecord[]>;
  dueVotes(now: Date): Promise<PrivateLobbyRecord[]>;
  submitVote(
    id: string,
    identity: string,
    roundId: string,
    choice: "0" | "1" | null,
  ): Promise<boolean>;
  close(): Promise<void>;
}

export function createMemoryPrivateLobbyStore(
  initial: PrivateLobbyRecord[] = [],
): PrivateLobbyStore {
  const lobbies = new Map(initial.map((lobby) => [lobby.id, lobby]));

  return {
    async create(lobby) {
      if (
        lobby.topicId === lobby.id &&
        [...lobbies.values()].some(
          (existing) =>
            existing.topicId === existing.id &&
            existing.name?.toLocaleLowerCase() ===
              lobby.name?.toLocaleLowerCase(),
        )
      ) {
        throw new DuplicateTopicNameError("Topic already exists");
      }
      if (
        lobby.codeHash &&
        [...lobbies.values()].some(
          (existing) => existing.codeHash === lobby.codeHash,
        )
      ) {
        throw new DuplicateLobbyCodeError("Private lobby code already exists");
      }
      lobbies.set(lobby.id, lobby);
    },
    async findByCodeHash(codeHash) {
      return [...lobbies.values()].find((lobby) => lobby.codeHash === codeHash);
    },
    async listPublic() {
      return [...lobbies.values()]
        .filter((lobby) => lobby.visibility === "public")
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },
    async listAll() {
      return [...lobbies.values()];
    },
    async hasCreatedName(name) {
      return [...lobbies.values()].some(
        (lobby) =>
          lobby.topicId === lobby.id &&
          lobby.name?.toLocaleLowerCase() === name.toLocaleLowerCase(),
      );
    },
    async findById(id) {
      return lobbies.get(id);
    },
    async updatePrompt(id, roundId, host, prompt) {
      const current = lobbies.get(id);
      if (
        !current ||
        current.state !== "WAITING" ||
        (current.roundId ?? null) !== roundId ||
        current.creatorIdentity !== host
      )
        return false;
      lobbies.set(id, { ...current, currentPrompt: structuredClone(prompt) });
      return true;
    },
    async updateState(
      id,
      expectedState,
      state,
      roundEndsAt,
      voting,
      roundId,
      expectedRoundId,
      turns,
    ) {
      const lobby = lobbies.get(id);
      if (
        !lobby ||
        lobby.state !== expectedState ||
        (expectedRoundId !== undefined &&
          (lobby.roundId ?? null) !== expectedRoundId)
      )
        return false;
      lobbies.set(id, {
        ...lobby,
        state,
        ...(roundId !== undefined ? { roundId } : {}),
        ...(roundEndsAt !== undefined ? { roundEndsAt } : {}),
        ...(voting !== undefined ? { voting } : {}),
        ...(turns !== undefined ? { turns } : {}),
      });
      return true;
    },
    async delete(id) {
      lobbies.delete(id);
    },
    async dueRounds(now) {
      return [...lobbies.values()].filter(
        (lobby) =>
          lobby.state === "DEBATE_IN_PROGRESS" &&
          lobby.roundEndsAt &&
          lobby.roundEndsAt <= now,
      );
    },
    async dueVotes(now) {
      return [...lobbies.values()].filter(
        (lobby) =>
          lobby.state === "VOTING" &&
          lobby.voting &&
          Date.parse(lobby.voting.endsAt) <= now.getTime(),
      );
    },
    async submitVote(id, identity, roundId, choice) {
      const current = lobbies.get(id);
      if (
        !current ||
        current.state !== "VOTING" ||
        current.voting?.roundId !== roundId
      )
        return false;
      const voting = recordVote(current.voting, identity, choice, new Date());
      if (!voting) return false;
      lobbies.set(id, { ...current, voting });
      return true;
    },
    async close() {},
  };
}
