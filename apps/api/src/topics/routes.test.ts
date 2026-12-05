import {
  createMemoryPublicLobbyStateStore,
  type PublicLobbyStateStore,
} from "../lobbies/public-state.js";
import { TokenVerifier } from "livekit-server-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../app.js";
import { apiContract } from "../contracts.js";
import { createMemoryAccountStore } from "../accounts/store.js";
import type { AccountStore } from "../accounts/store.js";
import { hashLobbyCode } from "../lobbies/codes.js";
import {
  createMemoryPrivateLobbyStore,
  type PrivateLobbyStore,
} from "../lobbies/store.js";
import { topicPresets } from "./data.js";
import {
  createLiveKitGateway,
  type DebateRole,
  type LiveKitGateway,
  type RoomParticipant,
} from "./livekit.js";
import {
  createMemoryDebateResultStore,
  type DebateResultStore,
} from "../statistics/store.js";
import { SESSION_COOKIE } from "../accounts/routes.js";

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const debaterInput = {
  displayName: "Test debater",
  intent: "debater",
  sideIndex: 0,
} as const;

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.useRealTimers();
});

function fakeLiveKit(
  tokenFor: (role: DebateRole, identity: string) => string = (_, identity) =>
    identity,
) {
  const active = new Map<string, RoomParticipant[]>();
  const issued: DebateRole[] = [];
  const issuedRooms: string[] = [];
  const issuedNames: string[] = [];
  const removed: { roomName: string; identity: string }[] = [];
  const roomMetadata = new Map<string, string>();
  const broadcasts: { roomName: string; data: Uint8Array; topic: string }[] =
    [];

  const gateway: LiveKitGateway = {
    async verifyParticipantToken(token) {
      return token;
    },
    async listParticipants(roomName) {
      return active.get(roomName) ?? [];
    },
    async removeParticipant(roomName, identity) {
      removed.push({ roomName, identity });
      active.set(
        roomName,
        (active.get(roomName) ?? []).filter(
          (participant) => participant.identity !== identity,
        ),
      );
    },
    async updateRoomMetadata(roomName, metadata) {
      roomMetadata.set(roomName, metadata);
    },
    async broadcastData(roomName, data, topic) {
      broadcasts.push({ roomName, data, topic });
    },
    async issueToken({ displayName, identity, role, roomName }) {
      issued.push(role);
      issuedRooms.push(roomName);
      issuedNames.push(displayName);
      return tokenFor(role, identity);
    },
  };

  return {
    active,
    broadcasts,
    gateway,
    issued,
    issuedNames,
    issuedRooms,
    removed,
    roomMetadata,
  };
}

async function testApp(
  livekit: LiveKitGateway,
  privateLobbies: PrivateLobbyStore = createMemoryPrivateLobbyStore(),
  options: {
    mail?: import("../mail/delivery.js").MailDelivery;
    publicOrigin?: string;
    publicLobbyState?: PublicLobbyStateStore;
    accounts?: AccountStore;
    debateResults?: DebateResultStore;
  } = {},
) {
  const app = await buildApp({
    mail: options.mail,
    publicOrigin: options.publicOrigin,
    publicLobbyState: options.publicLobbyState,
    accounts: options.accounts ?? createMemoryAccountStore(),
    debateResults: options.debateResults ?? createMemoryDebateResultStore(),
    livekit,
    privateLobbies,
    livekitPublicUrl: "ws://localhost:7880",
    tokenTtlSeconds: 60,
  });
  apps.push(app);
  return app;
}

describe("API contracts", () => {
  it("uses the authenticated account as the participant identity", async () => {
    const accounts = createMemoryAccountStore();
    const created = await accounts.create({
      username: "signed_in_debater",
      email: "debater@example.com",
      passwordHash: "test-only-hash",
    });
    if ("duplicates" in created) throw new Error("Account creation failed");
    const session = await accounts.createSession(created.account.id);
    const { gateway } = fakeLiveKit();
    const app = await testApp(gateway, createMemoryPrivateLobbyStore(), {
      accounts,
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      cookies: { [SESSION_COOKIE]: session.token },
      payload: {
        displayName: "Signed in debater",
        intent: "debater",
        sideIndex: 0,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().participantIdentity).toBe(created.account.id);
  });

  it("edits and deletes only owned messages and broadcasts moderated revisions", async () => {
    const { active, broadcasts, gateway } = fakeLiveKit();
    active.set(
      "debate-dream-cheating",
      ["alice", "bob"].map((identity) => ({
        displayName: identity,
        identity,
        role: "spectator" as const,
        sideIndex: null,
      })),
    );
    const app = await testApp(gateway);
    const created = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/chat",
      payload: {
        lobbyId: "dream-cheating",
        token: "alice",
        message: "Original argument",
      },
    });
    const id = created.json().id;
    async function change(token: string, action: string, message?: string) {
      return app.inject({
        method: "POST",
        url: `/api/topics/dream-cheating/chat/${id}`,
        payload: {
          lobbyId: "dream-cheating",
          token,
          action,
          ...(message === undefined ? {} : { message }),
        },
      });
    }
    expect((await change("bob", "edit", "Stolen")).statusCode).toBe(403);
    expect((await change("bob", "delete")).statusCode).toBe(403);
    expect((await change("absent", "delete")).statusCode).toBe(403);
    expect((await change("alice", "edit", "f.u.c.k")).statusCode).toBe(400);
    expect((await change("alice", "edit", " ")).statusCode).toBe(400);
    expect(broadcasts).toHaveLength(1);
    const edited = await change("alice", "edit", "Corrected argument");
    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({
      id,
      message: "Corrected argument",
      revision: 1,
      edited: true,
      senderIdentity: "alice",
    });
    expect(JSON.parse(new TextDecoder().decode(broadcasts[1]!.data))).toEqual(
      edited.json(),
    );
    const deleted = await change("alice", "delete");
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toMatchObject({ id, revision: 2, deleted: true });
    expect(JSON.parse(new TextDecoder().decode(broadcasts[2]!.data))).toEqual(
      deleted.json(),
    );
    expect((await change("alice", "edit", "Resurrect")).statusCode).toBe(404);
    expect(broadcasts).toHaveLength(3);
  });

  it("rejects expired sessions, wrong lobbies, missing messages, and oversized edits", async () => {
    const { active, broadcasts, gateway } = fakeLiveKit();
    active.set("debate-dream-cheating", [
      {
        displayName: "Alice",
        identity: "alice",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const app = await testApp(gateway);
    const created = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/chat",
      payload: {
        lobbyId: "dream-cheating",
        token: "alice",
        message: "Original",
      },
    });
    const url = `/api/topics/dream-cheating/chat/${created.json().id}`;
    const payload = {
      lobbyId: "dream-cheating",
      token: "alice",
      action: "edit",
      message: "Correction",
    };
    const verify = vi.spyOn(gateway, "verifyParticipantToken");
    verify.mockResolvedValueOnce(undefined);
    expect(
      (await app.inject({ method: "POST", url, payload })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          payload: { ...payload, lobbyId: "another-room" },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/chat/00000000-0000-4000-8000-000000000001",
          payload,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          payload: { ...payload, message: "x".repeat(501) },
        })
      ).statusCode,
    ).toBe(400);
    expect(broadcasts).toHaveLength(1);
    const accepted = await app.inject({ method: "POST", url, payload });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({
      revision: 1,
      message: "Correction",
    });
  });

  it("serializes concurrent edits and deletion of the same message", async () => {
    const { active, gateway } = fakeLiveKit();
    active.set("debate-dream-cheating", [
      {
        displayName: "Alice",
        identity: "alice",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const app = await testApp(gateway);
    const created = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/chat",
      payload: {
        lobbyId: "dream-cheating",
        token: "alice",
        message: "Original",
      },
    });
    const url = `/api/topics/dream-cheating/chat/${created.json().id}`;
    let signalStarted!: () => void;
    let signalRelease!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const release = new Promise<void>((resolve) => {
      signalRelease = resolve;
    });
    vi.spyOn(gateway, "broadcastData").mockImplementationOnce(async () => {
      signalStarted();
      await release;
    });
    const editing = app
      .inject({
        method: "POST",
        url,
        payload: {
          lobbyId: "dream-cheating",
          token: "alice",
          action: "edit",
          message: "Correction",
        },
      })
      .then((response) => response);
    await started;
    try {
      const collision = await app.inject({
        method: "POST",
        url,
        payload: {
          lobbyId: "dream-cheating",
          token: "alice",
          action: "delete",
        },
      });
      expect(collision.statusCode).toBe(409);
    } finally {
      signalRelease();
    }
    expect((await editing).json()).toMatchObject({ revision: 1 });
    const deleted = await app.inject({
      method: "POST",
      url,
      payload: { lobbyId: "dream-cheating", token: "alice", action: "delete" },
    });
    expect(deleted.json()).toMatchObject({ revision: 2, deleted: true });
  });

  it("keeps the prior message when broadcasting an edit fails", async () => {
    const { active, gateway } = fakeLiveKit();
    active.set("debate-dream-cheating", [
      {
        displayName: "Alice",
        identity: "alice",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const app = await testApp(gateway);
    const created = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/chat",
      payload: {
        lobbyId: "dream-cheating",
        token: "alice",
        message: "Original",
      },
    });
    const broadcast = vi
      .spyOn(gateway, "broadcastData")
      .mockRejectedValueOnce(new Error("offline"));
    const url = `/api/topics/dream-cheating/chat/${created.json().id}`;
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          payload: {
            lobbyId: "dream-cheating",
            token: "alice",
            action: "edit",
            message: "Changed",
          },
        })
      ).statusCode,
    ).toBe(503);
    const deleted = await app.inject({
      method: "POST",
      url,
      payload: { lobbyId: "dream-cheating", token: "alice", action: "delete" },
    });
    expect(deleted.json()).toMatchObject({ revision: 1, deleted: true });
    broadcast.mockRestore();
  });

  it("moderates authenticated spectator chat before broadcasting it", async () => {
    const { active, broadcasts, gateway } = fakeLiveKit();
    active.set("debate-dream-cheating", [
      {
        displayName: "Alice",
        identity: "alice-id",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const app = await testApp(gateway);
    const contract = apiContract.sendChatMessage;
    const url = contract.path.replace(":topicId", "dream-cheating");

    const accepted = await app.inject({
      method: contract.method,
      url,
      payload: {
        lobbyId: "dream-cheating",
        message: "A valid contribution",
        token: "alice-id",
      },
    });
    expect(accepted.statusCode).toBe(200);
    const message = contract.response.parse(accepted.json());
    expect(message).toMatchObject({
      message: "A valid contribution",
      senderIdentity: "alice-id",
      senderName: "Alice",
    });
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      roomName: "debate-dream-cheating",
      topic: "impromptu.chat",
    });
    expect(
      contract.response.parse(
        JSON.parse(new TextDecoder().decode(broadcasts[0]!.data)),
      ),
    ).toEqual(message);

    const inappropriate = await app.inject({
      method: contract.method,
      url,
      payload: {
        lobbyId: "dream-cheating",
        message: "f.u.c.k",
        token: "alice-id",
      },
    });
    expect(inappropriate.statusCode).toBe(400);
    expect(inappropriate.json()).toMatchObject({
      code: "INAPPROPRIATE_LANGUAGE",
      message: expect.stringContaining("not allowed"),
    });
    expect(broadcasts).toHaveLength(1);
  });

  it("rejects duplicate chat and identities that are not active spectators", async () => {
    const { active, broadcasts, gateway } = fakeLiveKit();
    active.set("debate-dream-cheating", [
      {
        displayName: "Alice",
        identity: "alice-id",
        role: "spectator",
        sideIndex: null,
      },
      {
        displayName: "Debater",
        identity: "debater-id",
        role: "debater",
        sideIndex: 0,
      },
    ]);
    const app = await testApp(gateway);
    const contract = apiContract.sendChatMessage;
    const url = contract.path.replace(":topicId", "dream-cheating");
    const payload = {
      lobbyId: "dream-cheating",
      message: "First thought",
      token: "alice-id",
    };

    expect(
      (await app.inject({ method: contract.method, url, payload })).statusCode,
    ).toBe(200);
    const duplicate = await app.inject({
      method: contract.method,
      url,
      payload: { ...payload, message: " first thought! " },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toMatchObject({ code: "DUPLICATE_MESSAGE" });

    const debater = await app.inject({
      method: contract.method,
      url,
      payload: { ...payload, message: "Debater bypass", token: "debater-id" },
    });
    expect(debater.statusCode).toBe(403);
    const absent = await app.inject({
      method: contract.method,
      url,
      payload: { ...payload, message: "Absent bypass", token: "absent-id" },
    });
    expect(absent.statusCode).toBe(403);
    expect(broadcasts).toHaveLength(1);
  });

  it("attaches the sender's avatar to chat messages, or none for guests", async () => {
    const { active, gateway } = fakeLiveKit();
    active.set("debate-dream-cheating", [
      {
        avatar: { icon: "cat", color: "amber" },
        displayName: "Alice",
        identity: "alice-id",
        role: "spectator",
        sideIndex: null,
      },
      {
        displayName: "Guest",
        identity: "guest-id",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const app = await testApp(gateway);
    const contract = apiContract.sendChatMessage;
    const url = contract.path.replace(":topicId", "dream-cheating");
    const send = (token: string, message: string) =>
      app.inject({
        method: contract.method,
        url,
        payload: { lobbyId: "dream-cheating", message, token },
      });

    expect((await send("alice-id", "Signed in")).json()).toMatchObject({
      senderAvatar: { icon: "cat", color: "amber" },
    });
    expect((await send("guest-id", "Guest here")).json()).toMatchObject({
      senderAvatar: null,
    });
  });

  it("broadcasts spectator reactions to the lobby at most once per second", async () => {
    const { active, broadcasts, gateway } = fakeLiveKit();
    active.set("debate-dream-cheating", [
      {
        displayName: "Alice",
        identity: "alice-id",
        role: "spectator",
        sideIndex: null,
      },
      {
        displayName: "Debater",
        identity: "debater-id",
        role: "debater",
        sideIndex: 0,
      },
    ]);
    const app = await testApp(gateway);
    const contract = apiContract.sendReaction;
    const url = contract.path.replace(":topicId", "dream-cheating");
    const react = (token: string, emoji: string) =>
      app.inject({
        method: contract.method,
        url,
        payload: { lobbyId: "dream-cheating", emoji, token },
      });
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);

    const accepted = await react("alice-id", "👏");
    expect(accepted.statusCode).toBe(200);
    const reaction = contract.response.parse(accepted.json());
    expect(reaction).toMatchObject({ emoji: "👏", senderIdentity: "alice-id" });
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      roomName: "debate-dream-cheating",
      topic: "impromptu.reaction",
    });
    expect(JSON.parse(new TextDecoder().decode(broadcasts[0]!.data))).toEqual(
      reaction,
    );

    clock.mockReturnValue(1_000_999);
    expect((await react("alice-id", "🔥")).statusCode).toBe(429);
    clock.mockReturnValue(1_001_000);
    expect((await react("alice-id", "🔥")).statusCode).toBe(200);
    expect(broadcasts).toHaveLength(2);

    expect((await react("debater-id", "😂")).statusCode).toBe(403);
    expect((await react("absent-id", "😂")).statusCode).toBe(403);
    expect((await react("alice-id", "💩")).statusCode).toBe(400);
    expect(broadcasts).toHaveLength(2);
  });

  it("creates one lobby per new topic and keeps private topics out of public discovery", async () => {
    const { gateway } = fakeLiveKit();
    const store = createMemoryPrivateLobbyStore();
    const app = await testApp(gateway, store);
    const create = apiContract.createLobby;
    const sides: [string, string] = ["Yes: it can", "No: it cannot"];

    const invalid = await app.inject({
      method: create.method,
      url: create.path,
      payload: {
        name: "   ",
        sides,
        category: "Philosophy",
        visibility: "public",
        displayName: "Host",
        intent: "spectator",
      },
    });
    expect(invalid.statusCode).toBe(400);
    expect(await store.listPublic()).toEqual([]);

    const invalidTag = await app.inject({
      method: create.method,
      url: create.path,
      payload: {
        name: "Forged tag test",
        sides,
        category: "Philosophy",
        tags: ["User-written tag"],
        visibility: "public",
        displayName: "Host",
        intent: "spectator",
      },
    });
    expect(invalidTag.statusCode).toBe(400);
    expect(await store.listPublic()).toEqual([]);

    const invalidCategory = await app.inject({
      method: create.method,
      url: create.path,
      payload: {
        name: "Invalid category",
        sides,
        category: "Unlisted",
        visibility: "public",
        displayName: "Host",
        intent: "spectator",
      },
    });
    expect(invalidCategory.statusCode).toBe(400);
    expect(await store.listPublic()).toEqual([]);

    const missingCategory = await app.inject({
      method: create.method,
      url: create.path,
      payload: {
        name: "Missing category",
        sides,
        visibility: "public",
        displayName: "Host",
        intent: "spectator",
      },
    });
    expect(missingCategory.statusCode).toBe(400);
    expect(await store.listPublic()).toEqual([]);

    const publicResponse = await app.inject({
      method: create.method,
      url: create.path,
      payload: {
        name: "Can machines dream?",
        sides,
        category: "Philosophy",
        tags: ["Casual", "Beginner-friendly"],
        visibility: "public",
        displayName: "Host",
        intent: "spectator",
      },
    });
    expect(publicResponse.statusCode).toBe(200);
    const publicJoin = create.response.parse(publicResponse.json());
    expect(publicJoin).toMatchObject({
      lobbyId: publicJoin.topicId,
      topicTitle: "Can machines dream?",
      sides,
      visibility: "public",
      isCreator: true,
    });
    expect(publicJoin.joinCode).toBeUndefined();
    expect(await store.findById(publicJoin.topicId)).toMatchObject({
      topicId: publicJoin.topicId,
      name: "Can machines dream?",
      side0: sides[0],
      side1: sides[1],
      category: "Philosophy",
      tags: ["Casual", "Beginner-friendly"],
      visibility: "public",
      expiresAt: null,
    });
    const publicLobbies = apiContract.publicLobbies.response.parse(
      (
        await app.inject({
          method: "GET",
          url: apiContract.publicLobbies.path,
        })
      ).json(),
    );
    expect(publicLobbies).toContainEqual(
      expect.objectContaining({
        topicId: publicJoin.topicId,
        category: "Philosophy",
        tags: ["Casual", "Beginner-friendly"],
      }),
    );

    const duplicate = await app.inject({
      method: create.method,
      url: create.path,
      payload: {
        name: "can machines DREAM?",
        sides,
        category: "Philosophy",
        visibility: "public",
        displayName: "Host",
        intent: "spectator",
      },
    });
    expect(duplicate.statusCode).toBe(409);

    const privateResponse = await app.inject({
      method: create.method,
      url: create.path,
      payload: {
        name: "Should robots vote?",
        sides,
        category: "Miscellaneous",
        visibility: "private",
        displayName: "Private host",
        intent: "spectator",
      },
    });
    expect(privateResponse.statusCode).toBe(200);
    const privateJoin = create.response.parse(privateResponse.json());
    expect(privateJoin.lobbyId).toBe(privateJoin.topicId);
    expect(privateJoin.joinCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect((await store.findById(privateJoin.topicId))?.expiresAt).toBeNull();
    const directPrivateJoin = await app.inject({
      method: "POST",
      url: `/api/topics/${privateJoin.topicId}/join`,
      payload: { intent: "spectator" },
    });
    expect(directPrivateJoin.statusCode).toBe(403);

    const visible = apiContract.topics.response.parse(
      (
        await app.inject({ method: "GET", url: apiContract.topics.path })
      ).json(),
    );
    expect(visible).toContainEqual(
      expect.objectContaining({
        id: publicJoin.topicId,
        title: "Can machines dream?",
        sides,
        category: "Philosophy",
        tags: ["Casual", "Beginner-friendly"],
      }),
    );
    expect(JSON.stringify(visible)).not.toContain(privateJoin.topicId);
    expect(JSON.stringify(visible)).not.toContain(privateJoin.joinCode);
  });

  it("joins a created public topic and removes its card when the creator closes it", async () => {
    const { active, gateway } = fakeLiveKit();
    const app = await testApp(gateway);
    const created = apiContract.createLobby.response.parse(
      (
        await app.inject({
          method: "POST",
          url: apiContract.createLobby.path,
          payload: {
            name: "Can machines dream?",
            sides: ["Yes: it can", "No: it cannot"],
            category: "Philosophy",
            visibility: "public",
            displayName: "Host",
            intent: "spectator",
          },
        })
      ).json(),
    );
    const join = await app.inject({
      method: "POST",
      url: `/api/topics/${created.topicId}/join`,
      payload: { intent: "spectator" },
    });
    expect(join.statusCode).toBe(200);
    const guest = apiContract.join.response.parse(join.json());
    expect(guest.lobbyId).toBe(created.topicId);
    const repeated = await app.inject({
      method: "POST",
      url: `/api/topics/${created.topicId}/join`,
      payload: { intent: "spectator", previousToken: guest.token },
    });
    expect(repeated.statusCode).toBe(200);
    expect(
      apiContract.join.response.parse(repeated.json()).participantIdentity,
    ).toBe(guest.participantIdentity);

    active.set(`debate-${created.topicId}`, [
      {
        displayName: "Host",
        identity: created.participantIdentity,
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const closed = await app.inject({
      method: "POST",
      url: `/api/topics/${created.topicId}/close`,
      payload: { lobbyId: created.topicId, token: created.token },
    });
    expect(closed.statusCode).toBe(200);
    const visible = apiContract.topics.response.parse(
      (
        await app.inject({ method: "GET", url: apiContract.topics.path })
      ).json(),
    );
    expect(visible.some((topic) => topic.id === created.topicId)).toBe(false);
    const stale = await app.inject({
      method: "POST",
      url: `/api/topics/${created.topicId}/join`,
      payload: { intent: "spectator" },
    });
    expect(stale.statusCode).toBe(404);
  });

  it("shows the starter topic room directly with its current participants", async () => {
    const { active, gateway } = fakeLiveKit();
    const app = await testApp(gateway);
    active.set("debate-dream-cheating", [
      {
        identity: "first",
        displayName: "First",
        role: "debater",
        sideIndex: 0,
      },
      {
        identity: "second",
        displayName: "Second",
        role: "debater",
        sideIndex: 1,
      },
      {
        identity: "viewer",
        displayName: "Viewer",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const visible = apiContract.topics.response.parse(
      (
        await app.inject({ method: "GET", url: apiContract.topics.path })
      ).json(),
    );
    expect(visible[0]).toMatchObject({
      id: "dream-cheating",
      debaterCount: 2,
      spectatorCount: 1,
      sideAvailability: [false, false],
    });
  });

  it("returns the predefined topics with runtime-valid status data", async () => {
    const { active, gateway } = fakeLiveKit();
    active.set("debate-dream-cheating", [
      {
        displayName: "Ada",
        identity: "debater",
        role: "debater",
        sideIndex: 0,
      },
      {
        displayName: "Spectator",
        identity: "spectator-one",
        role: "spectator",
        sideIndex: null,
      },
      {
        displayName: "Grace",
        identity: "spectator-two",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const app = await testApp(gateway);

    const response = await app.inject({ method: "GET", url: "/api/topics" });
    const topics = apiContract.topics.response.parse(response.json());

    expect(response.statusCode).toBe(200);
    expect(topics).toHaveLength(9);
    expect(new Set(topicPresets.map((topic) => topic.category))).toEqual(
      new Set(["Philosophy", "Society", "Sports", "Music", "Entertainment"]),
    );

    expect(topics[0]).toEqual({
      id: "dream-cheating",
      title: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      category: "Philosophy",
      tags: ["Open-minded"],
      sideAvailability: [false, true],
      debaterCount: 1,
      spectatorCount: 2,
      participants: [
        { displayName: "Ada", role: "debater", sideIndex: 0 },
        { displayName: "Spectator", role: "spectator", sideIndex: null },
        { displayName: "Grace", role: "spectator", sideIndex: null },
      ],
    });
  });

  it("reserves both requested sides and rejects a third debater", async () => {
    const { gateway, issued } = fakeLiveKit();
    const app = await testApp(gateway);

    const joins = await Promise.all(
      [0, 1, 1].map((sideIndex) =>
        app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/join",
          payload: { ...debaterInput, sideIndex },
        }),
      ),
    );

    expect(joins.map((response) => response.statusCode)).toEqual([
      200, 200, 409,
    ]);
    expect(
      joins
        .slice(0, 2)
        .map((response) => apiContract.join.response.parse(response.json())),
    ).toEqual([
      expect.objectContaining({ role: "debater", sideIndex: 0 }),
      expect.objectContaining({ role: "debater", sideIndex: 1 }),
    ]);
    expect(apiContract.join.errors[409].parse(joins[2]?.json())).toEqual({
      code: "SIDE_UNAVAILABLE",
      message:
        "Both debater positions are taken. You can still join as a spectator.",
      sideIndex: 1,
      topicTitle: "Can you cheat in a dream?",
    });
    expect(issued).toEqual(["debater", "debater"]);
  });

  it("does not move a debater to an open side they did not choose", async () => {
    const { gateway, issued } = fakeLiveKit();
    const app = await testApp(gateway);

    const [first, competing] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/topics/dream-cheating/join",
        payload: debaterInput,
      }),
      app.inject({
        method: "POST",
        url: "/api/topics/dream-cheating/join",
        payload: { ...debaterInput, displayName: "Second debater" },
      }),
    ]);

    expect(first.statusCode).toBe(200);
    expect(competing.statusCode).toBe(409);
    expect(apiContract.join.errors[409].parse(competing.json())).toEqual(
      expect.objectContaining({
        code: "SIDE_UNAVAILABLE",
        message:
          "That side was just taken. Choose another side or spectate instead.",
        sideIndex: 0,
      }),
    );
    expect(issued).toEqual(["debater"]);

    const topicsResponse = await app.inject({
      method: "GET",
      url: "/api/topics",
    });
    const statuses = apiContract.topics.response.parse(topicsResponse.json());
    expect(statuses[0]?.sideAvailability).toEqual([false, true]);
  });

  it("honors explicit spectator intent even when debater slots are open", async () => {
    const { gateway, issued } = fakeLiveKit();
    const app = await testApp(gateway);

    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { intent: "spectator" },
    });

    expect(response.statusCode).toBe(200);
    expect(apiContract.join.response.parse(response.json())).toEqual(
      expect.objectContaining({
        displayName: "Spectator",
        role: "spectator",
        sideIndex: null,
      }),
    );
    expect(issued).toEqual(["spectator"]);
  });

  it("assigns the first public-lobby participant as host, promotes a present participant on leave, and lets the host start", async () => {
    const { active, gateway } = fakeLiveKit();
    gateway.verifyParticipantToken = async (token) => token;
    const app = await testApp(gateway);
    const first = apiContract.join.response.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/join",
          payload: { intent: "spectator" },
        })
      ).json(),
    );
    const second = apiContract.join.response.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/join",
          payload: { ...debaterInput, sideIndex: 0 },
        })
      ).json(),
    );

    expect(first).toEqual(
      expect.objectContaining({
        isCreator: true,
        hostIdentity: first.participantIdentity,
      }),
    );
    expect(second).toEqual(
      expect.objectContaining({
        isCreator: false,
        hostIdentity: first.participantIdentity,
      }),
    );

    const third = apiContract.join.response.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/join",
          payload: { ...debaterInput, sideIndex: 1 },
        })
      ).json(),
    );
    active.set("debate-dream-cheating", [
      {
        displayName: first.displayName,
        identity: first.participantIdentity,
        role: "spectator",
        sideIndex: null,
      },
      {
        displayName: second.displayName,
        identity: second.participantIdentity,
        role: "debater",
        sideIndex: 0,
      },
      {
        displayName: third.displayName,
        identity: third.participantIdentity,
        role: "debater",
        sideIndex: 1,
      },
    ]);

    const leaveHost = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/leave",
      payload: {
        lobbyId: "dream-cheating",
        token: first.token,
      },
    });
    expect(leaveHost.statusCode).toBe(200);

    const status = apiContract.roomParticipants.response.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/participants",
          payload: {
            lobbyId: "dream-cheating",
            token: second.participantIdentity,
          },
        })
      ).json(),
    );
    expect(status.hostIdentity).toBe(second.participantIdentity);
    expect(status.state).toBe("WAITING");

    const connectedDebaters = active.get("debate-dream-cheating")!;
    expect(
      connectedDebaters.every((participant) => participant.role === "debater"),
    ).toBe(true);
    active.set("debate-dream-cheating", connectedDebaters.slice(0, 1));
    const missingDebater = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: { lobbyId: "dream-cheating", token: second.participantIdentity },
    });
    expect(missingDebater.statusCode).toBe(409);
    active.set("debate-dream-cheating", connectedDebaters);
    const nonHost = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: { lobbyId: "dream-cheating", token: third.participantIdentity },
    });
    expect(nonHost.statusCode).toBe(403);

    const started = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: {
        lobbyId: "dream-cheating",
        token: second.participantIdentity,
      },
    });
    expect(started.statusCode).toBe(200);
    expect(apiContract.startDebate.response.parse(started.json())).toEqual({
      state: "DEBATE_IN_PROGRESS",
    });
  });

  it("keeps a created private topic accessible by code and enforces room identity", async () => {
    const { active, gateway, removed } = fakeLiveKit();
    const signed = createLiveKitGateway({
      apiKey: "test-key",
      apiSecret: "a-test-secret-that-is-at-least-32-characters",
      apiUrl: "http://localhost:7880",
      tokenTtlSeconds: 86_400,
    });
    gateway.issueToken = (input) => signed.issueToken(input);
    gateway.verifyParticipantToken = (token, roomName) =>
      signed.verifyParticipantToken(token, roomName);
    const app = await testApp(gateway);
    const response = await app.inject({
      method: "POST",
      url: apiContract.createLobby.path,
      payload: {
        name: "Can trees communicate?",
        sides: ["Yes, they can", "No, they cannot"],
        category: "Society",
        tags: ["Serious"],
        visibility: "private",
        displayName: "Creator",
        intent: "spectator",
      },
    });
    expect(response.statusCode).toBe(200);
    const creator = apiContract.createLobby.response.parse(response.json());
    expect(creator.topicId).toBe(creator.lobbyId);
    expect(creator.joinCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(
      (await app.inject({ method: "GET", url: "/api/topics" })).body,
    ).not.toContain(creator.topicId);
    const lookup = apiContract.privateLobbyLookup.response.parse(
      (
        await app.inject({
          method: "POST",
          url: apiContract.privateLobbyLookup.path,
          payload: { code: creator.joinCode },
        })
      ).json(),
    );
    expect(lookup).toMatchObject({
      id: creator.topicId,
      lobbyId: creator.topicId,
      title: "Can trees communicate?",
      sides: ["Yes, they can", "No, they cannot"],
      tags: ["Serious"],
    });
    const occupied = await app.inject({
      method: "POST",
      url: apiContract.joinByCode.path,
      payload: {
        code: creator.joinCode,
        displayName: "First",
        intent: "debater",
        sideIndex: 0,
      },
    });
    expect(occupied.statusCode).toBe(200);
    const first = apiContract.joinByCode.response.parse(occupied.json());
    const blocked = await app.inject({
      method: "POST",
      url: apiContract.joinByCode.path,
      payload: {
        code: creator.joinCode,
        displayName: "Blocked",
        intent: "debater",
        sideIndex: 0,
      },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({
      code: "SIDE_UNAVAILABLE",
      sideIndex: 0,
    });
    active.set(`debate-${creator.topicId}`, [
      {
        displayName: "Creator",
        identity: creator.participantIdentity,
        role: "spectator",
        sideIndex: null,
      },
      {
        displayName: "First",
        identity: first.participantIdentity,
        role: "debater",
        sideIndex: 0,
      },
    ]);
    const switched = await app.inject({
      method: "POST",
      url: `/api/topics/${creator.topicId}/join`,
      payload: {
        lobbyId: creator.topicId,
        previousToken: creator.token,
        displayName: "Creator",
        intent: "debater",
        sideIndex: 1,
      },
    });
    expect(switched.statusCode).toBe(200);
    expect(apiContract.join.response.parse(switched.json())).toMatchObject({
      participantIdentity: creator.participantIdentity,
      hostIdentity: creator.participantIdentity,
      isCreator: true,
      sideIndex: 1,
    });
    const foreignToken = await signed.issueToken({
      displayName: "Other",
      identity: creator.participantIdentity,
      role: "spectator",
      roomName: "debate-other",
      sideIndex: null,
    });
    const close = (token: string) =>
      app.inject({
        method: "POST",
        url: `/api/topics/${creator.topicId}/close`,
        payload: { lobbyId: creator.lobbyId, token },
      });
    expect((await close(foreignToken)).statusCode).toBe(401);
    expect((await close(first.token)).statusCode).toBe(403);
    expect((await close(creator.token)).statusCode).toBe(200);
    expect(removed).toContainEqual({
      roomName: `debate-${creator.topicId}`,
      identity: first.participantIdentity,
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: apiContract.privateLobbyLookup.path,
          payload: { code: creator.joinCode },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("rejects a role change after a private debate has started", async () => {
    const { gateway, issued } = fakeLiveKit();
    const startedLobbyId = "45b22393-98f5-41af-a259-7ea625a4e01e";
    const privateLobbies = createMemoryPrivateLobbyStore([
      {
        id: startedLobbyId,
        topicId: "dream-cheating",
        state: "DEBATE_IN_PROGRESS",
        codeHash: hashLobbyCode("STARTED1"),
        creatorIdentity: "creator-identity",
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    ]);
    const app = await testApp(gateway, privateLobbies);
    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: {
        ...debaterInput,
        lobbyId: startedLobbyId,
        previousToken: "creator-identity",
      },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "ROUND_ALREADY_STARTED" });
    const preview = await app.inject({
      method: "POST",
      url: apiContract.privateLobbyLookup.path,
      payload: { code: "STARTED1" },
    });
    expect(preview.json().sideAvailability).toEqual([false, false]);
    const newDebater = await app.inject({
      method: "POST",
      url: apiContract.joinByCode.path,
      payload: { code: "STARTED1", ...debaterInput },
    });
    expect(newDebater.statusCode).toBe(409);
    expect(newDebater.json()).toMatchObject({ code: "ROUND_ALREADY_STARTED" });
    const spectator = await app.inject({
      method: "POST",
      url: apiContract.joinByCode.path,
      payload: { code: "STARTED1", displayName: "Viewer", intent: "spectator" },
    });
    expect(spectator.statusCode).toBe(200);
    expect(issued).toEqual(["spectator"]);
  });

  it("rejects private codes for missing and expired lobbies", async () => {
    const { gateway } = fakeLiveKit();
    const privateLobbies = createMemoryPrivateLobbyStore([
      {
        id: "expired-lobby",
        topicId: "dream-cheating",
        state: "WAITING",
        codeHash: hashLobbyCode("EXPIRED1"),
        creatorIdentity: "creator-identity",
        createdAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() - 1_000),
      },
    ]);
    const app = await testApp(gateway, privateLobbies);

    for (const code of ["MISSING1", "EXPIRED1"]) {
      const lookup = await app.inject({
        method: "POST",
        url: apiContract.privateLobbyLookup.path,
        payload: { code },
      });
      expect(lookup.statusCode).toBe(404);
      expect(
        apiContract.privateLobbyLookup.errors[404].parse(lookup.json()),
      ).toEqual({
        message: "Private lobby not found",
      });

      const join = await app.inject({
        method: "POST",
        url: apiContract.joinByCode.path,
        payload: { code, displayName: "Guest", intent: "spectator" },
      });
      expect(join.statusCode).toBe(404);
      expect(apiContract.joinByCode.errors[404].parse(join.json())).toEqual({
        message: "Private lobby not found",
      });
    }
  });

  it("reopens a side when its debater closes the page without leaving", async () => {
    const { gateway } = fakeLiveKit();
    const app = await testApp(gateway);
    const join = (displayName: string) =>
      app.inject({
        method: "POST",
        url: "/api/topics/dream-cheating/join",
        payload: { ...debaterInput, displayName },
      });
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);

    expect((await join("Closed the tab")).statusCode).toBe(200);
    clock.mockReturnValue(1_029_999);
    expect((await join("Too early")).statusCode).toBe(409);
    clock.mockReturnValue(1_030_000);
    expect((await join("Next debater")).statusCode).toBe(200);
  });

  it("releases a pending debater reservation when its participant leaves", async () => {
    const { gateway } = fakeLiveKit();
    const privateLobbies = createMemoryPrivateLobbyStore();
    const findPrivateLobbyById = vi.spyOn(privateLobbies, "findById");
    const app = await testApp(gateway, privateLobbies);

    const joinResponse = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: debaterInput,
    });
    const join = apiContract.join.response.parse(joinResponse.json());

    const occupiedResponse = await app.inject({
      method: "GET",
      url: "/api/topics",
    });
    const occupiedTopics = apiContract.topics.response.parse(
      occupiedResponse.json(),
    );
    expect(occupiedTopics[0]?.debaterCount).toBe(1);
    expect(occupiedTopics[0]?.participants).toEqual([
      { displayName: "Test debater", role: "debater", sideIndex: 0 },
    ]);

    const leaveResponse = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/leave",
      payload: {
        lobbyId: join.lobbyId,
        token: join.token,
      },
    });

    expect(leaveResponse.statusCode).toBe(200);
    expect(findPrivateLobbyById).not.toHaveBeenCalled();
    expect(apiContract.leave.response.parse(leaveResponse.json())).toEqual({
      status: "ok",
    });

    const availableResponse = await app.inject({
      method: "GET",
      url: "/api/topics",
    });
    const availableTopics = apiContract.topics.response.parse(
      availableResponse.json(),
    );
    expect(availableTopics[0]?.debaterCount).toBe(0);
    expect(availableTopics[0]?.participants).toEqual([]);
  });

  it("moves a spectator into an open side without holding a side while spectating", async () => {
    const { active, gateway, issued } = fakeLiveKit();
    const app = await testApp(gateway);

    const spectatorResponse = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { intent: "spectator" },
    });
    const spectator = apiContract.join.response.parse(spectatorResponse.json());
    active.set("debate-dream-cheating", [
      {
        displayName: spectator.displayName,
        identity: spectator.participantIdentity,
        role: "spectator",
        sideIndex: null,
      },
    ]);

    const spectatingStatus = apiContract.topics.response.parse(
      (await app.inject({ method: "GET", url: "/api/topics" })).json(),
    )[0];
    expect(spectatingStatus).toEqual(
      expect.objectContaining({
        debaterCount: 0,
        sideAvailability: [true, true],
        spectatorCount: 1,
      }),
    );

    const debaterResponse = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { ...debaterInput, displayName: "Former spectator" },
    });
    const debater = apiContract.join.response.parse(debaterResponse.json());
    expect(debater).toEqual(
      expect.objectContaining({
        displayName: "Former spectator",
        role: "debater",
        sideIndex: 0,
      }),
    );
    expect(debater.participantIdentity).not.toBe(spectator.participantIdentity);
    active.set("debate-dream-cheating", [
      {
        displayName: "Former spectator",
        identity: debater.participantIdentity,
        role: "debater",
        sideIndex: 0,
      },
    ]);

    const debatingStatus = apiContract.topics.response.parse(
      (await app.inject({ method: "GET", url: "/api/topics" })).json(),
    )[0];
    expect(debatingStatus).toEqual(
      expect.objectContaining({
        debaterCount: 1,
        participants: [
          { displayName: "Former spectator", role: "debater", sideIndex: 0 },
        ],
        sideAvailability: [false, true],
        spectatorCount: 0,
      }),
    );
    expect(issued).toEqual(["spectator", "debater"]);
  });

  it("rejects a debater request when both positions are occupied", async () => {
    const { active, gateway, issued } = fakeLiveKit();
    active.set("debate-dream-cheating", [
      { displayName: "Ada", identity: "a", role: "debater", sideIndex: 0 },
      { displayName: "Alan", identity: "b", role: "debater", sideIndex: 1 },
    ]);
    const app = await testApp(gateway);

    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: debaterInput,
    });

    expect(response.statusCode).toBe(409);
    expect(apiContract.join.errors[409].parse(response.json())).toEqual({
      code: "SIDE_UNAVAILABLE",
      message:
        "Both debater positions are taken. You can still join as a spectator.",
      sideIndex: 0,
      topicTitle: "Can you cheat in a dream?",
    });
    expect(issued).toEqual([]);
  });

  it("rejects an unknown topic", async () => {
    const { gateway } = fakeLiveKit();
    const lobbies = createMemoryPrivateLobbyStore();
    const lookup = vi.spyOn(lobbies, "findById");
    const app = await testApp(gateway, lobbies);

    const response = await app.inject({
      method: "POST",
      url: "/api/topics/not-a-topic/join",
      payload: debaterInput,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ message: "Topic not found" });
    expect(lookup).not.toHaveBeenCalled();

    const invalidLobby = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { intent: "spectator", lobbyId: "not-a-uuid" },
    });
    expect(invalidLobby.statusCode).toBe(404);
    expect(invalidLobby.json()).toEqual({ message: "Lobby not found" });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("rejects an invalid join request at runtime", async () => {
    const { gateway, issued } = fakeLiveKit();
    const app = await testApp(gateway);

    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { displayName: "", intent: "debater", sideIndex: 0 },
    });

    expect(response.statusCode).toBe(400);
    expect(issued).toEqual([]);
  });

  it("rejects an invalid debate side at runtime", async () => {
    const { gateway, issued } = fakeLiveKit();
    const app = await testApp(gateway);

    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { ...debaterInput, sideIndex: 2 },
    });

    expect(response.statusCode).toBe(400);
    expect(issued).toEqual([]);
  });

  it("fails response serialization when a handler violates the contract", async () => {
    const { gateway } = fakeLiveKit(() => "");
    const app = await testApp(gateway);

    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: debaterInput,
    });

    expect(response.statusCode).toBe(500);
  });
});

describe("LiveKit grants", () => {
  it("carries a signed-in user's avatar alongside their side", async () => {
    const apiKey = "test-key";
    const apiSecret = "a-test-secret-that-is-at-least-32-characters";
    const gateway = createLiveKitGateway({
      apiKey,
      apiSecret,
      apiUrl: "http://localhost:7880",
      tokenTtlSeconds: 60,
    });

    const token = await gateway.issueToken({
      displayName: "Ada",
      identity: "debater-id",
      role: "debater",
      roomName: "debate-dream-cheating",
      sideIndex: 1,
      avatar: { icon: "rocket", color: "violet" },
    });
    const claims = await new TokenVerifier(apiKey, apiSecret).verify(token);

    expect(claims.attributes).toEqual({
      "debate.side": "1",
      "profile.avatar": "rocket:violet",
    });
  });

  it("mints a spectator token that cannot publish", async () => {
    const apiKey = "test-key";
    const apiSecret = "a-test-secret-that-is-at-least-32-characters";
    const gateway = createLiveKitGateway({
      apiKey,
      apiSecret,
      apiUrl: "http://localhost:7880",
      tokenTtlSeconds: 60,
    });

    const token = await gateway.issueToken({
      displayName: "Test spectator",
      identity: "spectator-id",
      role: "spectator",
      roomName: "debate-dream-cheating",
      sideIndex: null,
    });
    const claims = await new TokenVerifier(apiKey, apiSecret).verify(token);

    expect(claims.video?.roomJoin).toBe(true);
    expect(claims.video?.canSubscribe).toBe(true);
    expect(claims.video?.canPublish).toBe(false);
    expect(claims.video?.canPublishData).toBe(false);
    expect(claims.video?.canUpdateOwnMetadata).toBe(true);
    expect(claims.name).toBe("Test spectator");
  });

  it.each(["debater", "spectator"] as const)(
    "prevents ineligible %s participants from writing vote metadata",
    async (role) => {
      const apiKey = "test-key";
      const apiSecret = "a-test-secret-that-is-at-least-32-characters";
      const gateway = createLiveKitGateway({
        apiKey,
        apiSecret,
        apiUrl: "http://localhost:7880",
        tokenTtlSeconds: 60,
      });

      const token = await gateway.issueToken({
        displayName: "Test debater",
        identity: "debater-id",
        role,
        canVote: false,
        roomName: "debate-dream-cheating",
        sideIndex: role === "debater" ? 0 : null,
      });
      const claims = await new TokenVerifier(apiKey, apiSecret).verify(token);

      expect(claims.video?.canPublish).toBe(role === "debater");
      expect(claims.video?.canPublishData).toBe(false);
      expect(claims.video?.canUpdateOwnMetadata).toBe(false);
      expect(claims.attributes?.["debate.side"]).toBe(
        role === "debater" ? "0" : undefined,
      );
    },
  );
});

describe("deadline scheduling", () => {
  it("does not query idle stores after recovering deadlines once", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const store = createMemoryPrivateLobbyStore();
    const publicStore = createMemoryPublicLobbyStateStore();
    const checks = [
      vi.spyOn(store, "dueRounds"),
      vi.spyOn(store, "dueVotes"),
      vi.spyOn(publicStore, "dueRounds"),
      vi.spyOn(publicStore, "dueVotes"),
    ];
    const app = await testApp(fakeLiveKit().gateway, store, {
      publicLobbyState: publicStore,
    });
    await app.ready();
    for (const check of checks) expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    for (const check of checks) expect(check).toHaveBeenCalledTimes(1);
  });

  it("recovers public voting after restart and retries a failed deadline", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const publicStore = createMemoryPublicLobbyStateStore([
      {
        topicId: "dream-cheating",
        hostIdentity: "host",
        state: "VOTING",
        voting: {
          roundId: "recovered-round",
          endsAt: new Date(Date.now() - 1000).toISOString(),
          eligible: [],
          votes: {},
        },
      },
    ]);
    const update = vi
      .spyOn(publicStore, "updateState")
      .mockRejectedValueOnce(new Error("temporary database failure"));
    const app = await testApp(fakeLiveKit().gateway, undefined, {
      publicLobbyState: publicStore,
    });
    await app.ready();
    await vi.advanceTimersByTimeAsync(1);
    expect((await publicStore.find("dream-cheating"))?.state).toBe("VOTING");
    expect(update).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await publicStore.find("dream-cheating"))?.state).toBe("ENDED");
    expect(update).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("cancels recovered timers when the API closes", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const publicStore = createMemoryPublicLobbyStateStore([
      {
        topicId: "dream-cheating",
        hostIdentity: "host",
        state: "DEBATE_IN_PROGRESS",
        roundEndsAt: new Date(Date.now() + 60_000),
      },
    ]);
    const find = vi.spyOn(publicStore, "find");
    const app = await testApp(fakeLiveKit().gateway, undefined, {
      publicLobbyState: publicStore,
    });
    await app.ready();
    await app.close();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(find).not.toHaveBeenCalled();
  });
});

describe("ending rounds", () => {
  const lobbyId = "a5ca122c-e3a2-4dc3-aa8a-8a3c9aac5215";
  const creatorIdentity = "892203fc-0be5-43cb-a4ae-383bf226e947";
  async function activeLobby(roundEndsAt: Date | null = null) {
    const livekit = fakeLiveKit();
    const store = createMemoryPrivateLobbyStore([
      {
        id: lobbyId,
        topicId: "dream-cheating",
        state: "DEBATE_IN_PROGRESS",
        creatorIdentity,
        codeHash: "test",
        createdAt: new Date(),
        expiresAt: null,
        roundEndsAt,
      },
    ]);
    const app = await testApp(livekit.gateway, store);
    return { app, store, ...livekit };
  }
  it("persists the timer chosen when starting and prevents manual ending", async () => {
    const { app, store, active } = await activeLobby();
    await store.updateState(lobbyId, "DEBATE_IN_PROGRESS", "WAITING");
    active.set(`debate-${lobbyId}`, [
      {
        identity: creatorIdentity,
        displayName: "Creator",
        role: "spectator",
        sideIndex: null,
      },
      {
        identity: "side-0",
        displayName: "First",
        role: "debater",
        sideIndex: 0,
      },
      {
        identity: "side-1",
        displayName: "Second",
        role: "debater",
        sideIndex: 1,
      },
    ]);
    const before = Date.now();
    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: { lobbyId, token: creatorIdentity, durationSeconds: 60 },
    });
    expect(response.statusCode).toBe(200);
    expect(
      (await store.findById(lobbyId))?.roundEndsAt?.getTime(),
    ).toBeGreaterThanOrEqual(before + 60_000);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/end-round",
          payload: { lobbyId, token: creatorIdentity },
        })
      ).statusCode,
    ).toBe(409);
  });

  it("starts alternating speaking turns that every participant can follow", async () => {
    const { app, store, active } = await activeLobby();
    await store.updateState(lobbyId, "DEBATE_IN_PROGRESS", "WAITING");
    active.set(`debate-${lobbyId}`, [
      {
        identity: creatorIdentity,
        displayName: "Creator",
        role: "spectator",
        sideIndex: null,
      },
      {
        identity: "side-0",
        displayName: "First",
        role: "debater",
        sideIndex: 0,
      },
      {
        identity: "side-1",
        displayName: "Second",
        role: "debater",
        sideIndex: 1,
      },
    ]);
    const before = Date.now();
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/start",
          payload: { lobbyId, token: creatorIdentity, turnSeconds: 45 },
        })
      ).statusCode,
    ).toBe(200);

    for (const token of [creatorIdentity, "side-0", "side-1"]) {
      const status = apiContract.roomParticipants.response.parse(
        (
          await app.inject({
            method: "POST",
            url: "/api/topics/dream-cheating/participants",
            payload: { lobbyId, token },
          })
        ).json(),
      );
      expect(status.turns?.turnSeconds).toBe(45);
      expect(Date.parse(status.turns!.startedAt)).toBeGreaterThanOrEqual(
        before,
      );
      expect(status.serverTime).toBeGreaterThanOrEqual(before);
    }
  });

  it("uses one-minute speaking turns when none is chosen", async () => {
    const { app, store, active } = await activeLobby();
    await store.updateState(lobbyId, "DEBATE_IN_PROGRESS", "WAITING");
    active.set(`debate-${lobbyId}`, [
      {
        identity: creatorIdentity,
        displayName: "Creator",
        role: "debater",
        sideIndex: 0,
      },
      {
        identity: "side-1",
        displayName: "Second",
        role: "debater",
        sideIndex: 1,
      },
    ]);
    await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: { lobbyId, token: creatorIdentity },
    });
    expect((await store.findById(lobbyId))?.turns?.turnSeconds).toBe(60);
  });

  it("allows only the creator and rejects concurrent and repeated requests", async () => {
    const { app, store, roomMetadata } = await activeLobby();
    const send = (token: string) =>
      app.inject({
        method: "POST",
        url: "/api/topics/dream-cheating/end-round",
        payload: { lobbyId, token },
      });
    expect((await send("someone-else")).statusCode).toBe(403);
    expect((await store.findById(lobbyId))?.state).toBe("DEBATE_IN_PROGRESS");
    const responses = await Promise.all([
      send(creatorIdentity),
      send(creatorIdentity),
    ]);
    expect(
      responses.map((response) => response.statusCode).sort((a, b) => a - b),
    ).toEqual([200, 409]);
    expect((await send(creatorIdentity)).statusCode).toBe(409);
    expect((await store.findById(lobbyId))?.state).toBe("VOTING");
    expect(roomMetadata.get(`debate-${lobbyId}`)).toBe("VOTING");
    const status = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/participants",
      payload: { lobbyId, token: "reconnecting-participant" },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json().state).toBe("VOTING");
  });
  it("rejects manual ending for timed rounds and automatically ends expired deadlines", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const { app, store } = await activeLobby(new Date(Date.now() + 60_000));
    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/end-round",
      payload: { lobbyId, token: creatorIdentity },
    });
    expect(response.statusCode).toBe(409);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await store.findById(lobbyId))?.state).toBe("VOTING");
  });

  it("opens a 30-second voting window and rejects stale submissions after closing", async () => {
    const { app, store, active } = await activeLobby();
    active.set(`debate-${lobbyId}`, [
      {
        identity: "spectator",
        displayName: "Viewer",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const before = Date.now();
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/end-round",
          payload: { lobbyId, token: creatorIdentity },
        })
      ).statusCode,
    ).toBe(200);
    const voting = (await store.findById(lobbyId))!.voting!;
    expect(Date.parse(voting.endsAt)).toBeGreaterThanOrEqual(before + 30_000);
    expect(Date.parse(voting.endsAt)).toBeLessThanOrEqual(Date.now() + 30_000);
    const send = (choice: "0" | "1" | null, token = "spectator") =>
      app.inject({
        method: "POST",
        url: "/api/topics/dream-cheating/vote",
        payload: { lobbyId, token, choice },
      });
    expect((await send("0", creatorIdentity)).statusCode).toBe(409);
    expect((await send("0")).json()).toMatchObject({
      voteCounts: [1, 0],
      selectedVote: "0",
    });
    await store.updateState(lobbyId, "VOTING", "VOTING", undefined, {
      ...(await store.findById(lobbyId))!.voting!,
      endsAt: new Date(0).toISOString(),
    });
    expect((await send("1")).statusCode).toBe(409);
    expect((await send(null)).statusCode).toBe(409);
    active.set(`debate-${lobbyId}`, []);
    const status = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/participants",
      payload: { lobbyId, token: "spectator" },
    });
    expect(status.json()).toMatchObject({
      votingEndsAt: new Date(0).toISOString(),
      voteCounts: [1, 0],
      selectedVote: "0",
    });
  });

  it.each<{
    votes: Record<string, "0" | "1">;
    counts: [number, number];
    winningSide: 0 | 1 | null;
    wins: [number, number];
    losses: [number, number];
  }>([
    {
      votes: { spectator: "0" },
      counts: [1, 0],
      winningSide: 0,
      wins: [1, 0],
      losses: [0, 1],
    },
    {
      votes: { spectator: "1", other: "1" },
      counts: [0, 2],
      winningSide: 1,
      wins: [0, 1],
      losses: [1, 0],
    },
    {
      votes: { spectator: "0", other: "1" },
      counts: [1, 1],
      winningSide: null,
      wins: [0, 0],
      losses: [0, 0],
    },
    {
      votes: {},
      counts: [0, 0],
      winningSide: null,
      wins: [0, 0],
      losses: [0, 0],
    },
  ])(
    "finalizes results consistently for both clients with totals $counts",
    async ({ votes, counts, winningSide, wins, losses }) => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const debateResults = createMemoryDebateResultStore();
      const livekit = fakeLiveKit();
      const store = createMemoryPrivateLobbyStore([
        {
          id: lobbyId,
          topicId: "dream-cheating",
          state: "DEBATE_IN_PROGRESS",
          creatorIdentity,
          codeHash: "test",
          createdAt: new Date(),
          expiresAt: null,
          roundEndsAt: null,
        },
      ]);
      livekit.active.set(`debate-${lobbyId}`, [
        {
          identity: "side-0-account",
          displayName: "First",
          role: "debater",
          sideIndex: 0,
        },
        {
          identity: "side-1-account",
          displayName: "Second",
          role: "debater",
          sideIndex: 1,
        },
        {
          identity: "spectator",
          displayName: "Viewer",
          role: "spectator",
          sideIndex: null,
        },
      ]);
      const app = await testApp(livekit.gateway, store, { debateResults });
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/topics/dream-cheating/end-round",
            payload: { lobbyId, token: creatorIdentity },
          })
        ).statusCode,
      ).toBe(200);
      const voting = (await store.findById(lobbyId))!.voting!;
      await store.updateState(lobbyId, "VOTING", "VOTING", undefined, {
        ...voting,
        endsAt: new Date(0).toISOString(),
        votes,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      expect((await store.findById(lobbyId))?.state).toBe("ENDED");
      await expect(
        debateResults.statisticsFor("side-0-account"),
      ).resolves.toMatchObject({
        totalDebates: 1,
        wins: wins[0],
        losses: losses[0],
      });
      await expect(
        debateResults.statisticsFor("side-1-account"),
      ).resolves.toMatchObject({
        totalDebates: 1,
        wins: wins[1],
        losses: losses[1],
      });
      expect(livekit.roomMetadata.get(`debate-${lobbyId}`)).toBe("ENDED");
      livekit.active.set(`debate-${lobbyId}`, []);
      for (const token of [creatorIdentity, "spectator"]) {
        const response = await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/participants",
          payload: { lobbyId, token },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({
          state: "ENDED",
          results: {
            debaters: [
              { name: "First", votes: counts[0] },
              { name: "Second", votes: counts[1] },
            ],
            winningSide,
          },
        });
      }
    },
  );

  it("marks spectators joining during voting ineligible and restricts their token", async () => {
    const { store } = await activeLobby();
    const lobby = (await store.findById(lobbyId))!;
    const livekit = fakeLiveKit();
    const issueToken = vi.spyOn(livekit.gateway, "issueToken");
    const app = await testApp(
      livekit.gateway,
      createMemoryPrivateLobbyStore([
        { ...lobby, state: "VOTING", visibility: "public" },
      ]),
    );
    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { lobbyId, intent: "spectator" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      state: "VOTING",
      voteEligible: false,
    });
    expect(issueToken).toHaveBeenCalledWith(
      expect.objectContaining({ canVote: false }),
    );
  });
});

describe.each(["starter", "created"] as const)(
  "reopening %s public lobbies",
  (kind) => {
    async function completedLobby() {
      const id =
        kind === "starter"
          ? "dream-cheating"
          : "de442318-535a-4007-a26d-553652066baf";
      const voting = {
        roundId: "previous-round",
        endsAt: new Date(0).toISOString(),
        eligible: ["viewer"],
        votes: { viewer: "0" as const },
        debaterNames: { "0": "First", "1": "Second" },
      };
      const privateStore = createMemoryPrivateLobbyStore(
        kind === "created"
          ? [
              {
                id,
                topicId: id,
                name: "Reusable public topic",
                side0: "Yes",
                side1: "No",
                visibility: "public",
                state: "ENDED",
                voting,
                roundEndsAt: new Date(0),
                creatorIdentity: "viewer",
                codeHash: null,
                createdAt: new Date(),
                expiresAt: null,
              },
            ]
          : [],
      );
      const publicStore = createMemoryPublicLobbyStateStore([
        {
          topicId: id,
          hostIdentity: "viewer",
          state: "ENDED",
          voting,
          roundEndsAt: new Date(0),
        },
      ]);
      const livekit = fakeLiveKit();
      const participants: RoomParticipant[] = [
        {
          identity: "a1000000-0000-4000-8000-000000000001",
          displayName: "First",
          role: "debater",
          sideIndex: 0,
        },
        {
          identity: "a1000000-0000-4000-8000-000000000002",
          displayName: "Second",
          role: "debater",
          sideIndex: 1,
        },
        {
          identity: "viewer",
          displayName: "Viewer",
          role: "spectator",
          sideIndex: null,
        },
      ];
      livekit.active.set(`debate-${id}`, participants);
      const debateResults = createMemoryDebateResultStore();
      const app = await testApp(livekit.gateway, privateStore, {
        debateResults,
        publicLobbyState: publicStore,
      });
      const read = () =>
        kind === "starter" ? publicStore.find(id) : privateStore.findById(id);
      const card = async () =>
        (await app.inject({ method: "GET", url: "/api/topics" }))
          .json()
          .find((topic: { id: string }) => topic.id === id);
      return {
        id,
        voting,
        app,
        livekit,
        read,
        card,
        debateResults,
        expire: async () => {
          const current = (await read())!;
          const store = kind === "starter" ? publicStore : privateStore;
          await store.updateState(id, "VOTING", "VOTING", undefined, {
            ...current.voting!,
            endsAt: new Date(0).toISOString(),
            votes: { viewer: "0" },
          });
        },
      };
    }

    it("reopens after both debaters leave and starts the next round with fresh voting", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const { id, voting, app, livekit, read, card, debateResults, expire } =
        await completedLobby();
      await debateResults.recordResults(
        voting.roundId,
        [
          { accountId: "a1000000-0000-4000-8000-000000000001", sideIndex: 0 },
          { accountId: "a1000000-0000-4000-8000-000000000002", sideIndex: 1 },
        ],
        0,
      );
      expect((await card()).sideAvailability).toEqual([false, false]);
      const leave = (token: string) =>
        app.inject({
          method: "POST",
          url: `/api/topics/${id}/leave`,
          payload: { lobbyId: id, token },
        });
      expect(
        (await leave("a1000000-0000-4000-8000-000000000001")).statusCode,
      ).toBe(200);
      expect((await read())?.state).toBe("ENDED");
      expect(
        (await leave("a1000000-0000-4000-8000-000000000002")).statusCode,
      ).toBe(200);
      expect((await card()).sideAvailability).toEqual([true, true]);
      expect(await read()).toMatchObject({
        state: "WAITING",
        roundEndsAt: null,
        voting,
      });
      expect(livekit.roomMetadata.get(`debate-${id}`)).toBe("WAITING");
      for (const sideIndex of [0, 1]) {
        const response = await app.inject({
          method: "POST",
          url: `/api/topics/${id}/join`,
          payload: {
            lobbyId: id,
            intent: "debater",
            previousToken:
              sideIndex === 0
                ? "a1000000-0000-4000-8000-000000000001"
                : "a1000000-0000-4000-8000-000000000002",
            displayName: `Next ${sideIndex}`,
            sideIndex,
          },
        });
        expect(response.statusCode).toBe(200);
        const join = response.json();
        livekit.active.get(`debate-${id}`)!.push({
          identity: join.participantIdentity,
          displayName: join.displayName,
          role: "debater",
          sideIndex: join.sideIndex,
        });
      }
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/topics/${id}/start`,
            payload: { lobbyId: id, token: "viewer" },
          })
        ).statusCode,
      ).toBe(200);
      expect((await read())?.voting).toBeNull();
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/topics/${id}/end-round`,
            payload: { lobbyId: id, token: "viewer" },
          })
        ).statusCode,
      ).toBe(200);
      const next = (await read())!.voting!;
      expect(next.roundId).not.toBe(voting.roundId);
      expect(next.votes).toEqual({});
      expect(next.eligible).toContain("viewer");
      await expire();
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await read())?.state).toBe("ENDED");
      await expect(
        debateResults.statisticsFor("a1000000-0000-4000-8000-000000000001"),
      ).resolves.toMatchObject({ totalDebates: 2, wins: 2 });
    });

    it("recovers vacant positions after a disconnect without requiring a leave request", async () => {
      const { id, app, livekit, card } = await completedLobby();
      livekit.active.set(`debate-${id}`, [
        {
          identity: "viewer",
          displayName: "Viewer",
          role: "spectator",
          sideIndex: null,
        },
      ]);
      expect((await card()).sideAvailability).toEqual([true, true]);
      const status = await app.inject({
        method: "POST",
        url: `/api/topics/${id}/participants`,
        payload: { lobbyId: id, token: "viewer" },
      });
      expect(status.json()).toMatchObject({
        state: "WAITING",
        results: { winningSide: 0 },
      });
    });
  },
);

describe("invitation links", () => {
  it.each(["public", "private"] as const)(
    "joins %s invitations as a guest and rejects forged or closed invitations",
    async (visibility) => {
      const livekit = fakeLiveKit();
      const app = await testApp(livekit.gateway);
      const created = await app.inject({
        method: "POST",
        url: "/api/topics",
        payload: {
          name: `Invitation ${visibility}`,
          sides: ["Yes", "No"],
          category: "Society",
          visibility,
          displayName: "Host",
          intent: "spectator",
        },
      });
      const host = apiContract.createLobby.response.parse(created.json());
      livekit.active.set(`debate-${host.lobbyId}`, [
        {
          identity: host.participantIdentity,
          displayName: "Host",
          role: "spectator",
          sideIndex: null,
        },
      ]);
      const copied = await app.inject({
        method: "POST",
        url: `/api/topics/${host.topicId}/invitation`,
        payload: { lobbyId: host.lobbyId, token: host.token },
      });
      expect(copied.statusCode).toBe(200);
      const url = new URL(
        apiContract.invitation.response.parse(copied.json()).url,
      );
      const invitation = new URLSearchParams(url.hash.slice(1)).get(
        "invitation",
      )!;
      const preview = await app.inject({
        method: "POST",
        url: `/api/topics/${host.topicId}/invitation-preview`,
        payload: { invitation },
      });
      expect(preview.statusCode).toBe(200);
      expect(preview.json().title).toBe(`Invitation ${visibility}`);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/topics/${host.topicId}/invitation-preview`,
            payload: { invitation: `${invitation}x` },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/topics/${host.topicId}/join`,
            payload: { intent: "spectator", invitation },
          })
        ).statusCode,
      ).toBe(200);
      const first = await app.inject({
        method: "POST",
        url: `/api/topics/${host.topicId}/join`,
        payload: {
          intent: "debater",
          displayName: "Guest",
          sideIndex: 0,
          invitation,
        },
      });
      expect(first.statusCode).toBe(200);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/topics/${host.topicId}/join`,
            payload: {
              intent: "debater",
              displayName: "Another",
              sideIndex: 0,
              invitation,
            },
          })
        ).statusCode,
      ).toBe(409);
      await app.inject({
        method: "POST",
        url: `/api/topics/${host.topicId}/close`,
        payload: { lobbyId: host.lobbyId, token: host.token },
      });
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/topics/${host.topicId}/invitation-preview`,
            payload: { invitation },
          })
        ).statusCode,
      ).toBe(404);
    },
  );
});

it("validates and limits host email invitations without allowing another participant to send them", async () => {
  const livekit = fakeLiveKit();
  let failing = false;
  const sent: import("../mail/delivery.js").Email[] = [];
  const app = await testApp(livekit.gateway, createMemoryPrivateLobbyStore(), {
    publicOrigin: "https://example.test",
    mail: {
      async send(message) {
        if (failing) throw new Error("Delivery unavailable");
        sent.push(message);
      },
    },
  });
  const host = apiContract.createLobby.response.parse(
    (
      await app.inject({
        method: "POST",
        url: "/api/topics",
        payload: {
          name: "Email invitation",
          sides: ["Yes", "No"],
          category: "Society",
          visibility: "private",
          displayName: "Host",
          intent: "spectator",
        },
      })
    ).json(),
  );
  livekit.active.set(`debate-${host.lobbyId}`, [
    {
      identity: host.participantIdentity,
      displayName: "Host",
      role: "spectator",
      sideIndex: null,
    },
    {
      identity: "guest",
      displayName: "Guest",
      role: "spectator",
      sideIndex: null,
    },
  ]);
  const send = (token: string, email: string) =>
    app.inject({
      method: "POST",
      url: `/api/topics/${host.topicId}/invitation`,
      payload: { lobbyId: host.lobbyId, token, email },
    });
  expect((await send(host.token, "invalid-address")).statusCode).toBe(400);
  expect((await send("guest", "teacher@example.test")).statusCode).toBe(403);
  expect(sent).toHaveLength(0);
  failing = true;
  expect((await send(host.token, "failure@example.test")).statusCode).toBe(503);
  failing = false;
  const outcomes = [];
  for (let i = 0; i < 9; i++)
    outcomes.push(
      (await send(host.token, `teacher${i}@example.test`)).statusCode,
    );
  expect(outcomes).toEqual(Array.from({ length: 9 }, () => 200));
  expect((await send(host.token, "one-more@example.test")).statusCode).toBe(
    429,
  );
  expect(sent).toHaveLength(9);
  expect(sent[0]!.text).toContain(host.topicTitle);
  expect(sent[0]!.text).toContain("No account is required.");
  expect(sent[0]!.text).toContain("https://example.test/invite/");
});
