import { afterEach, expect, it, vi } from "vitest";
import { createPublicRoomSessions } from "./public-sessions.js";
import { createMemoryPublicLobbyStateStore } from "./public-state.js";
import { createMemoryDebateResultStore } from "../statistics/store.js";
import type { LiveKitGateway, RoomParticipant } from "../topics/livekit.js";
import type { LobbyState } from "./contract.js";

const id = "dream-cheating";
const host = "a0000000-0000-4000-8000-000000000001";
const roundId = "a0000000-0000-4000-8000-000000000002";
afterEach(() => vi.useRealTimers());

async function fixture(
  phase: LobbyState = "ENDED",
  emptySince: Date | null = null,
) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
  const original = {
    topicId: id,
    state: phase,
    hostIdentity: host,
    roundId,
    emptySince,
    currentPrompt: {
      title: "Changed topic",
      sides: ["For", "Against"] as [string, string],
      category: "Society" as const,
    },
    roundEndsAt: new Date(Date.now() + 60_000),
    voting: {
      roundId,
      endsAt: new Date(Date.now() + 30_000).toISOString(),
      eligible: [host],
      votes: { [host]: "0" as const },
    },
  };
  const state = createMemoryPublicLobbyStateStore([original]);
  const results = createMemoryDebateResultStore();
  await results.completeRound({
    lobbyId: id,
    roundId,
    prompt: "Saved topic",
    sides: ["Yes", "No"],
    completedAt: new Date(0).toISOString(),
    winningSide: 0,
    debaters: [
      { identity: "ada", name: "Ada", votes: 1 },
      { identity: "grace", name: "Grace", votes: 0 },
    ],
  });
  const connected: RoomParticipant[] = [];
  const livekit: LiveKitGateway = {
    listParticipants: vi.fn<LiveKitGateway["listParticipants"]>(
      async () => connected,
    ),
    verifyParticipantToken: vi.fn<LiveKitGateway["verifyParticipantToken"]>(
      async () => host,
    ),
    removeParticipant: vi.fn<LiveKitGateway["removeParticipant"]>(
      async () => {},
    ),
    updateRoomMetadata: vi.fn<LiveKitGateway["updateRoomMetadata"]>(
      async () => {},
    ),
    broadcastData: vi.fn<LiveKitGateway["broadcastData"]>(async () => {}),
    issueToken: vi.fn<LiveKitGateway["issueToken"]>(async () => "token"),
  };
  const onReset = vi.fn<
    (lobbyId: string, previousRoom: string) => Promise<void>
  >(async () => {});
  const onChange = vi.fn<() => void>();
  const options = { state, results, livekit, onReset, onChange };
  const sessions = createPublicRoomSessions(options);
  return {
    state,
    results,
    connected,
    onReset,
    sessions,
  };
}

it("does not reset beneath a participant joining or a participant still connected", async () => {
  const { sessions, connected, state, onReset } = await fixture("WAITING");
  await sessions.joined(id, "connecting");
  await sessions.run(id, () => sessions.left(id, host));
  expect(onReset).not.toHaveBeenCalled();
  connected.push({
    identity: "connecting",
    displayName: "Viewer",
    role: "spectator",
    sideIndex: null,
  });
  await sessions.reconcile();
  vi.setSystemTime(Date.now() + 120_000);
  await sessions.reconcile();
  expect((await state.find(id))?.state).toBe("WAITING");
  connected.length = 0;
  await sessions.run(id, () => sessions.left(id, "connecting"));
  expect((await state.find(id))?.state).toBe("EMPTY");
});

it("serializes reset and join and repairs a failed history cleanup before admitting the next group", async () => {
  const { sessions, results, state } = await fixture();
  vi.spyOn(results, "clearHistory").mockRejectedValueOnce(
    new Error("temporary failure"),
  );
  await expect(sessions.run(id, () => sessions.left(id, host))).rejects.toThrow(
    "temporary failure",
  );
  expect((await state.find(id))?.state).toBe("EMPTY");
  await sessions.run(id, () => sessions.beforeJoin(id));
  expect(await results.roundsFor(id)).toEqual([]);
});

it("ignores user-created rooms and rejects resets targeting an earlier public session", async () => {
  const { sessions, state, onReset } = await fixture();
  const createdId = "a0000000-0000-4000-8000-000000000003";
  await state.claimHost(createdId, host);
  await sessions.left(createdId, host);
  await sessions.reconcile();
  expect((await state.find(createdId))?.state).toBe("WAITING");
  expect(onReset).not.toHaveBeenCalled();
  await sessions.left(id, host);
  await state.claimHost(id, "new-host");
  expect(await state.reset(id, null)).toBe(false);
  expect((await state.find(id))?.hostIdentity).toBe("new-host");
});
