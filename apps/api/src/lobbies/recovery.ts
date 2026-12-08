import type { LobbyState } from "./contract.js";
import type { RoomParticipant } from "../topics/livekit.js";

export type RecoveryLobby = {
  id: string;
  publicLobby: boolean;
  state: LobbyState;
  roundId: string | null;
};

/** Queue closure outside the caller's room lock, without polling or a delay. */
export function createLobbyRecovery(options: {
  closeLobby(lobby: RecoveryLobby): Promise<void>;
  onError(error: unknown): void;
}) {
  const pending = new Map<string, Promise<void>>();
  let closed = false;
  return {
    observe(lobby: RecoveryLobby, participants: RoomParticipant[]) {
      const key = `${lobby.publicLobby}:${lobby.id}`;
      if (
        closed ||
        pending.has(key) ||
        lobby.state !== "DEBATE_IN_PROGRESS" ||
        !participants.length ||
        participants.some((p) => p.role === "debater")
      )
        return;
      const task = Promise.resolve()
        .then(() => options.closeLobby(lobby))
        .catch((error: unknown) => options.onError(error))
        .finally(() => pending.delete(key));
      pending.set(key, task);
    },
    async idle() {
      await Promise.all(pending.values());
    },
    async close() {
      closed = true;
      await Promise.all(pending.values());
    },
  };
}
