import type { PublicLobbyStateStore } from "./public-state.js";
import type { DebateResultStore } from "../statistics/store.js";
import type { RoomParticipant, LiveKitGateway } from "../topics/livekit.js";
import { findTopic } from "../topics/data.js";

const EMPTY_GRACE_MS = 30_000;

/** Lifecycle coordination for the reusable built-in rooms only. */
export function createPublicRoomSessions(options: {
  state: PublicLobbyStateStore;
  isReusable?: (id: string) => Promise<boolean>;
  results: DebateResultStore;
  livekit: LiveKitGateway;
  onReset: (lobbyId: string, previousRoom: string) => Promise<void>;
  onChange: () => void;
  onParticipants?: (
    lobby: import("./public-state.js").PublicLobbyState,
    participants: RoomParticipant[],
  ) => void;
}) {
  const isReusable =
    options.isReusable ?? (async (id: string) => Boolean(findTopic(id)));
  const locks = new Map<string, Promise<void>>();
  // Tokens are issued before the SDK connects. Do not reset under a new join.
  const joining = new Map<string, Map<string, number>>();

  async function run<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = locks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => turn);
    locks.set(id, queued);
    await previous;
    try {
      return await action();
    } finally {
      release();
      if (locks.get(id) === queued) locks.delete(id);
    }
  }

  async function roomName(id: string) {
    const sessionId = (await isReusable(id))
      ? (await options.state.find(id))?.sessionId
      : undefined;
    return `debate-${id}${sessionId ? `-${sessionId}` : ""}`;
  }

  function pending(id: string, activeIdentities: string[] = []) {
    const reservations = joining.get(id);
    if (!reservations) return [];
    for (const [identity, expires] of reservations) {
      if (expires <= Date.now() || activeIdentities.includes(identity))
        reservations.delete(identity);
    }
    if (!reservations.size) joining.delete(id);
    return [...reservations.keys()];
  }

  // Caller holds the session lock, including while changing room membership.
  async function check(id: string, explicit = false) {
    if (!(await isReusable(id))) return;
    const current = await options.state.find(id);
    if (!current || current.state === "EMPTY") return;
    const room = await roomName(id);
    const active = await options.livekit.listParticipants(room);
    options.onParticipants?.(current, active);
    const waiting = pending(
      id,
      active.map((p) => p.identity),
    );
    if (active.length || waiting.length) {
      if (current.emptySince)
        await options.state.markEmpty(id, current.sessionId ?? null, null);
      return;
    }
    if (!explicit && !current.emptySince) {
      await options.state.markEmpty(id, current.sessionId ?? null, new Date());
      return;
    }
    if (
      !explicit &&
      Date.now() - current.emptySince!.getTime() < EMPTY_GRACE_MS
    )
      return;
    if (!(await options.state.reset(id, current.sessionId ?? null))) return;
    joining.delete(id);
    await options.onReset(id, room);
    await options.results.clearHistory(id);
    options.onChange();
  }

  return {
    run,
    roomName,
    pending,
    forget(id: string) {
      joining.delete(id);
    },
    async beforeJoin(id: string) {
      if (!(await isReusable(id))) return;
      await check(id);
      // Also completes cleanup if a previous reset's history deletion failed.
      if ((await options.state.find(id))?.state === "EMPTY")
        await options.results.clearHistory(id);
    },
    async joined(id: string, identity: string) {
      if (!(await isReusable(id))) return;
      const reservations = joining.get(id) ?? new Map<string, number>();
      reservations.set(identity, Date.now() + EMPTY_GRACE_MS);
      joining.set(id, reservations);
      const current = await options.state.find(id);
      if (current?.emptySince)
        await options.state.markEmpty(id, current.sessionId ?? null, null);
    },
    async close(id: string) {
      joining.delete(id);
      await check(id, true);
    },
    async left(id: string, identity: string) {
      joining.get(id)?.delete(identity);
      await check(id, true);
    },
    async reconcile() {
      for (const lobby of await options.state.list()) {
        if ((await isReusable(lobby.topicId)) && lobby.state !== "EMPTY") {
          await run(lobby.topicId, () => check(lobby.topicId));
        }
      }
    },
  };
}
