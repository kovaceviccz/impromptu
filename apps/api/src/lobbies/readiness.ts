import { randomUUID } from "node:crypto";
import type { RoomParticipant } from "../topics/livekit.js";
import type { DebaterReadiness } from "../topics/contract.js";

/** Deliberately transient: after an API restart everyone must confirm again. */
export function createDebaterReadiness() {
  const rooms = new Map<
    string,
    {
      context: string;
      roster: string;
      status: DebaterReadiness;
    }
  >();

  function snapshot(
    id: string,
    context: string,
    roundId: string | null,
    participants: RoomParticipant[],
  ) {
    const debaters = participants
      .filter((p) => p.role === "debater" && p.sideIndex !== null)
      .sort(
        (a, b) =>
          a.sideIndex! - b.sideIndex! || a.identity.localeCompare(b.identity),
      );
    // LiveKit changes the SID on a full reconnect, even if we missed the absence.
    const roster = JSON.stringify(
      debaters.map((p) => [p.identity, p.sideIndex, p.connectionId]),
    );
    let current = rooms.get(id);
    if (!current || current.context !== context || current.roster !== roster) {
      current = {
        context,
        roster,
        status: {
          version: randomUUID(),
          roundId,
          debaters: debaters.map((p) => ({
            identity: p.identity,
            displayName: p.displayName,
            sideIndex: p.sideIndex!,
            ready: false,
          })),
        },
      };
      rooms.set(id, current);
    }
    return structuredClone(current.status);
  }

  return {
    snapshot,
    clear(id: string) {
      rooms.delete(id);
    },
    departed(id: string, identity: string) {
      if (rooms.get(id)?.status.debaters.some((p) => p.identity === identity))
        rooms.delete(id);
    },
    set(id: string, version: string, identity: string, ready: boolean) {
      const current = rooms.get(id);
      if (!current || current.status.version !== version) return undefined;
      const debater = current.status.debaters.find(
        (p) => p.identity === identity,
      );
      if (!debater) return undefined;
      debater.ready = ready;
      return structuredClone(current.status);
    },
  };
}
