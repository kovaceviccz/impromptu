import {
  AccessToken,
  DataPacket_Kind,
  RoomServiceClient,
  TrackSource,
  TokenVerifier,
} from "livekit-server-sdk";

import {
  AVATAR_ATTRIBUTE,
  formatAvatar,
  parseAvatar,
  type Avatar,
} from "../accounts/avatar.js";

export type DebateRole = "debater" | "spectator";
export type DebateSide = 0 | 1;

const SIDE_ATTRIBUTE = "debate.side";
// Holds a side only while its debater connects. Once connected, LiveKit's
// participant list is what keeps the side taken.
const RESERVATION_MS = 30_000;

export type RoomParticipant = {
  connectionId?: string;
  avatar?: Avatar | null;
  displayName: string;
  identity: string;
  role: DebateRole;
  sideIndex: DebateSide | null;
};

type Reservation = {
  displayName: string;
  expiresAt: number;
  sideIndex: DebateSide;
};

export type LiveKitGateway = {
  verifyParticipantToken(
    token: string,
    roomName: string,
  ): Promise<string | undefined>;
  listParticipants(roomName: string): Promise<RoomParticipant[]>;
  removeParticipant(roomName: string, identity: string): Promise<void>;
  updateRoomMetadata(roomName: string, metadata: string): Promise<void>;
  broadcastData(
    roomName: string,
    data: Uint8Array,
    topic: string,
  ): Promise<void>;
  issueToken(input: {
    displayName: string;
    identity: string;
    role: DebateRole;
    roomName: string;
    sideIndex: DebateSide | null;
    canVote?: boolean;
    avatar?: Avatar | null;
  }): Promise<string>;
};

type LiveKitGatewayConfig = {
  apiKey: string;
  apiSecret: string;
  apiUrl: string;
  tokenTtlSeconds: number;
};

function isMissingRoom(error: unknown) {
  if (typeof error !== "object" || error === null) return false;

  const candidate = error as { code?: unknown; status?: unknown };
  return (
    candidate.status === 404 ||
    candidate.code === 5 ||
    candidate.code === "not_found" ||
    candidate.code === "NOT_FOUND"
  );
}

export function createLiveKitGateway(
  config: LiveKitGatewayConfig,
): LiveKitGateway {
  const rooms = new RoomServiceClient(
    config.apiUrl,
    config.apiKey,
    config.apiSecret,
  );

  return {
    async verifyParticipantToken(token, roomName) {
      try {
        const claims = await new TokenVerifier(
          config.apiKey,
          config.apiSecret,
        ).verify(token);
        return claims.video?.roomJoin && claims.video.room === roomName
          ? claims.sub
          : undefined;
      } catch {
        return undefined;
      }
    },
    async listParticipants(roomName) {
      try {
        const participants = await rooms.listParticipants(roomName);
        return participants.map((participant) => {
          const role: DebateRole =
            participant.permission?.canPublish === true
              ? "debater"
              : "spectator";
          return {
            avatar: parseAvatar(participant.attributes[AVATAR_ATTRIBUTE]),
            displayName:
              participant.name ||
              (role === "debater" ? "Debater" : "Spectator"),
            identity: participant.identity,
            connectionId: participant.sid,
            role,
            sideIndex:
              participant.attributes[SIDE_ATTRIBUTE] === "0"
                ? 0
                : participant.attributes[SIDE_ATTRIBUTE] === "1"
                  ? 1
                  : null,
          };
        });
      } catch (error) {
        if (isMissingRoom(error)) return [];
        throw error;
      }
    },

    async removeParticipant(roomName, identity) {
      try {
        await rooms.removeParticipant(roomName, identity);
      } catch (error) {
        if (isMissingRoom(error)) return;
        throw error;
      }
    },

    async updateRoomMetadata(roomName, metadata) {
      await rooms.updateRoomMetadata(roomName, metadata);
    },

    async broadcastData(roomName, data, topic) {
      await rooms.sendData(roomName, data, DataPacket_Kind.RELIABLE, { topic });
    },

    async issueToken({
      displayName,
      identity,
      role,
      roomName,
      sideIndex,
      canVote = true,
      avatar,
    }) {
      const isDebater = role === "debater";
      const attributes: Record<string, string> = {
        ...(sideIndex === null ? {} : { [SIDE_ATTRIBUTE]: String(sideIndex) }),
        ...(avatar ? { [AVATAR_ATTRIBUTE]: formatAvatar(avatar) } : {}),
      };
      const token = new AccessToken(config.apiKey, config.apiSecret, {
        attributes: Object.keys(attributes).length > 0 ? attributes : undefined,
        identity,
        name: displayName,
        ttl: `${config.tokenTtlSeconds}s`,
      });

      token.addGrant({
        room: roomName,
        roomJoin: true,
        canSubscribe: true,
        canPublish: isDebater,
        canPublishData: false,
        canUpdateOwnMetadata: !isDebater && canVote,
        canPublishSources: isDebater
          ? [TrackSource.CAMERA, TrackSource.MICROPHONE]
          : [],
      });

      return token.toJwt();
    },
  };
}

export function createRoleAllocator(
  livekit: LiveKitGateway,
  tokenTtlSeconds: number,
  roomForLobby: (lobbyId: string) => Promise<string> = async (id) =>
    `debate-${id}`,
) {
  const pending = new Map<string, Map<string, Reservation>>();
  const locks = new Map<string, Promise<void>>();

  async function inLobbyLock<T>(lobbyId: string, action: () => Promise<T>) {
    const previous = locks.get(lobbyId) ?? Promise.resolve();
    let release: () => void = () => {};
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => turn);
    locks.set(lobbyId, queued);
    await previous;

    try {
      return await action();
    } finally {
      release();
      if (locks.get(lobbyId) === queued) locks.delete(lobbyId);
    }
  }

  async function occupancy(lobbyId: string, replacingIdentity?: string) {
    const active = (
      await livekit.listParticipants(await roomForLobby(lobbyId))
    ).filter((participant) => participant.identity !== replacingIdentity);
    const activeDebaters = new Set(
      active
        .filter((participant) => participant.role === "debater")
        .map((participant) => participant.identity),
    );
    const reservations = pending.get(lobbyId) ?? new Map<string, Reservation>();

    for (const [identity, reservation] of reservations) {
      if (reservation.expiresAt <= Date.now() || activeDebaters.has(identity)) {
        reservations.delete(identity);
      }
    }

    if (reservations.size === 0) pending.delete(lobbyId);
    else pending.set(lobbyId, reservations);

    const countedReservations = new Map(
      [...reservations].filter(([identity]) => identity !== replacingIdentity),
    );
    return {
      debaterIdentities: new Set([
        ...activeDebaters,
        ...countedReservations.keys(),
      ]),
      occupiedSides: new Set([
        ...active.flatMap((participant) =>
          participant.role === "debater" && participant.sideIndex !== null
            ? [participant.sideIndex]
            : [],
        ),
        ...[...countedReservations.values()].map(
          (reservation) => reservation.sideIndex,
        ),
      ]),
      participants: [
        ...active.map(({ displayName, role, sideIndex }) => ({
          displayName,
          role,
          sideIndex,
        })),
        ...[...countedReservations.values()].map(
          ({ displayName, sideIndex }) => ({
            displayName,
            role: "debater" as const,
            sideIndex,
          }),
        ),
      ],
      spectatorCount: active.filter(
        (participant) => participant.role === "spectator",
      ).length,
    };
  }

  return {
    reset(lobbyId: string) {
      return inLobbyLock(lobbyId, async () => {
        pending.delete(lobbyId);
      });
    },
    status(lobbyId: string) {
      return inLobbyLock(lobbyId, async () => {
        const {
          debaterIdentities,
          occupiedSides,
          participants,
          spectatorCount,
        } = await occupancy(lobbyId);
        return {
          debaterCount: Math.min(debaterIdentities.size, 2),
          participants,
          sideAvailability: [
            !occupiedSides.has(0),
            !occupiedSides.has(1),
          ] as const,
          spectatorCount,
        };
      });
    },

    async join(
      lobbyId: string,
      identity: string,
      role: DebateRole,
      displayName: string,
      requestedSide: DebateSide | null,
      replacingIdentity?: string,
      canVote = true,
      avatar: Avatar | null = null,
    ): Promise<
      | { token: string; sideIndex: DebateSide | null }
      | { unavailable: "full" | "taken" }
    > {
      if (role === "spectator") {
        const token = await livekit.issueToken({
          displayName,
          identity,
          role,
          roomName: await roomForLobby(lobbyId),
          sideIndex: null,
          canVote,
          avatar,
        });
        pending.get(lobbyId)?.delete(identity);
        return { token, sideIndex: null };
      }

      return inLobbyLock(lobbyId, async () => {
        const { debaterIdentities, occupiedSides } = await occupancy(
          lobbyId,
          replacingIdentity,
        );
        if (debaterIdentities.size >= 2 || occupiedSides.size >= 2) {
          return { unavailable: "full" };
        }
        if (requestedSide === null || occupiedSides.has(requestedSide)) {
          return { unavailable: "taken" };
        }
        const sideIndex = requestedSide;

        const reservations =
          pending.get(lobbyId) ?? new Map<string, Reservation>();
        const previousReservation = reservations.get(identity);
        reservations.set(identity, {
          displayName,
          expiresAt:
            Date.now() + Math.min(tokenTtlSeconds * 1000, RESERVATION_MS),
          sideIndex,
        });
        pending.set(lobbyId, reservations);

        try {
          const token = await livekit.issueToken({
            displayName,
            identity,
            role,
            roomName: await roomForLobby(lobbyId),
            sideIndex,
            avatar,
          });
          return { token, sideIndex };
        } catch (error) {
          if (previousReservation)
            reservations.set(identity, previousReservation);
          else pending.get(lobbyId)?.delete(identity);
          throw error;
        }
      });
    },

    leave(lobbyId: string, identity: string) {
      return inLobbyLock(lobbyId, async () => {
        const reservations = pending.get(lobbyId);
        reservations?.delete(identity);
        if (reservations?.size === 0) pending.delete(lobbyId);
      });
    },
  };
}
