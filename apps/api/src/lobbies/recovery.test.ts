import { expect, it, vi } from "vitest";
import { createLobbyRecovery, type RecoveryLobby } from "./recovery.js";
import type { RoomParticipant } from "../topics/livekit.js";

const lobby: RecoveryLobby = {
  id: "room",
  publicLobby: true,
  state: "DEBATE_IN_PROGRESS",
  roundId: "round-1",
};
const viewer: RoomParticipant = {
  identity: "viewer",
  displayName: "Viewer",
  role: "spectator",
  sideIndex: null,
};
it("queues one immediate closure for an active room left with spectators", async () => {
  const closeLobby = vi.fn<(lobby: RecoveryLobby) => Promise<void>>(
    async () => {},
  );
  const recovery = createLobbyRecovery({
    closeLobby,
    onError: vi.fn<(error: unknown) => void>(),
  });
  recovery.observe(lobby, [viewer]);
  recovery.observe(lobby, [viewer]);
  await recovery.idle();
  expect(closeLobby).toHaveBeenCalledExactlyOnceWith(lobby);
  await recovery.close();
  recovery.observe(lobby, [viewer]);
  expect(closeLobby).toHaveBeenCalledOnce();
});
it("keeps waiting rooms, voting, and rounds with a debater open", async () => {
  const closeLobby = vi.fn<(lobby: RecoveryLobby) => Promise<void>>(
    async () => {},
  );
  const recovery = createLobbyRecovery({
    closeLobby,
    onError: vi.fn<(error: unknown) => void>(),
  });
  recovery.observe({ ...lobby, state: "WAITING" }, [viewer]);
  recovery.observe({ ...lobby, state: "VOTING" }, [viewer]);
  recovery.observe(lobby, [
    viewer,
    { ...viewer, identity: "debater", role: "debater", sideIndex: 0 },
  ]);
  recovery.observe(lobby, []);
  await recovery.idle();
  expect(closeLobby).not.toHaveBeenCalled();
  await recovery.close();
});
it("allows another observation to retry after a failed closure", async () => {
  const closeLobby = vi
    .fn<(lobby: RecoveryLobby) => Promise<void>>(async () => {})
    .mockRejectedValueOnce(new Error("LiveKit unavailable"));
  const onError = vi.fn<(error: unknown) => void>();
  const recovery = createLobbyRecovery({ closeLobby, onError });
  recovery.observe(lobby, [viewer]);
  await recovery.idle();
  expect(onError).toHaveBeenCalledOnce();
  recovery.observe(lobby, [viewer]);
  await recovery.idle();
  expect(closeLobby).toHaveBeenCalledTimes(2);
  await recovery.close();
});
