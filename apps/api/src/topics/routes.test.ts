import { topicPresets, topics as starterTopics } from "./data.js";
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
import {
  createMemoryTopicPromptStore,
  type TopicPromptStore,
} from "./prompt-store.js";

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
    prompts?: TopicPromptStore;
    adminEmails?: string[];
  } = {},
) {
  const app = await buildApp({
    mail: options.mail,
    publicOrigin: options.publicOrigin,
    publicLobbyState: options.publicLobbyState,
    adminEmails: options.adminEmails,
    accounts: options.accounts ?? createMemoryAccountStore(),
    debateResults: options.debateResults ?? createMemoryDebateResultStore(),
    prompts: options.prompts,
    livekit,
    privateLobbies,
    livekitPublicUrl: "ws://localhost:7880",
    tokenTtlSeconds: 60,
  });
  apps.push(app);
  return app;
}

async function readyDebaters(
  app: Awaited<ReturnType<typeof buildApp>>,
  topicId: string,
  lobbyId: string,
  token: string,
  tokens: Record<string, string> = {},
) {
  const status = await app.inject({
    method: "POST",
    url: `/api/topics/${topicId}/participants`,
    payload: { lobbyId, token },
  });
  expect(status.statusCode).toBe(200);
  const readiness = status.json().readiness;
  expect(readiness.debaters).toHaveLength(2);
  for (const debater of readiness.debaters) {
    const response = await app.inject({
      method: "POST",
      url: `/api/topics/${topicId}/readiness`,
      payload: {
        lobbyId,
        token: tokens[debater.identity] ?? debater.identity,
        roundId: readiness.roundId,
        version: readiness.version,
        ready: true,
      },
    });
    expect(response.statusCode).toBe(200);
  }
}

describe("API contracts", () => {
  it("keeps carousel ordering stable when persisted room rows are reordered", async () => {
    const publicLobbyState = createMemoryPublicLobbyStateStore(
      [...starterTopics].reverse().map((topic) => ({
        topicId: topic.id,
        state: "WAITING",
        hostIdentity: null,
      })),
    );
    const app = await testApp(fakeLiveKit().gateway, undefined, {
      publicLobbyState,
    });
    const response = await app.inject({
      method: "GET",
      url: apiContract.topics.path,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().map((topic: { id: string }) => topic.id)).toEqual(
      starterTopics.map((topic) => topic.id),
    );
  });
  it("closes the current reusable room generation and revokes it before another group joins", async () => {
    const accounts = createMemoryAccountStore();
    const admin = await accounts.create({
      username: "moderator",
      email: "admin@example.com",
      passwordHash: "unused",
    });
    if ("duplicates" in admin) throw new Error("Admin creation failed");
    const session = await accounts.createSession(admin.account.id);
    const publicLobbyState = createMemoryPublicLobbyStateStore([
      {
        topicId: "dream-cheating",
        sessionId: "old-generation",
        state: "WAITING",
        hostIdentity: "host",
      },
    ]);
    const livekit = fakeLiveKit();
    const roomName = "debate-dream-cheating-old-generation";
    livekit.active.set(roomName, [
      {
        identity: "host",
        displayName: "Host",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const app = await testApp(livekit.gateway, undefined, {
      accounts,
      publicLobbyState,
      adminEmails: ["admin@example.com"],
    });
    const listed = await app.inject({
      method: "GET",
      url: apiContract.adminLobbies.path,
      cookies: { [SESSION_COOKIE]: session.token },
    });
    expect(listed.json()).toContainEqual(
      expect.objectContaining({ id: "dream-cheating", participantCount: 1 }),
    );
    const closed = await app.inject({
      method: "POST",
      url: "/api/admin/lobbies/dream-cheating/close",
      cookies: { [SESSION_COOKIE]: session.token },
    });
    expect(closed.statusCode).toBe(200);
    expect(livekit.removed).toEqual([{ roomName, identity: "host" }]);
    expect(livekit.broadcasts[0]?.roomName).toBe(roomName);
    const reset = await publicLobbyState.find("dream-cheating");
    expect(reset?.state).toBe("EMPTY");
    expect(reset?.sessionId).not.toBe("old-generation");
    const joined = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { intent: "spectator" },
    });
    expect(joined.statusCode).toBe(200);
    expect(livekit.issuedRooms.at(-1)).not.toBe(roomName);
  });

  it("keeps a room's question after its library prompt is edited or deleted", async () => {
    const accounts = createMemoryAccountStore();
    const admin = await accounts.create({
      username: "moderator",
      email: "admin@example.com",
      passwordHash: "unused",
    });
    if ("duplicates" in admin) throw new Error("Admin creation failed");
    const session = await accounts.createSession(admin.account.id);
    const prompts = createMemoryTopicPromptStore();
    const publicLobbyState = createMemoryPublicLobbyStateStore();
    const livekit = fakeLiveKit();
    const app = await testApp(livekit.gateway, undefined, {
      accounts,
      prompts,
      publicLobbyState,
      adminEmails: ["admin@example.com"],
    });
    const joined = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { intent: "spectator" },
    });
    expect(joined.statusCode).toBe(200);
    const oldQuestion = joined.json().topicTitle;
    expect(
      (await publicLobbyState.find("dream-cheating"))?.currentPrompt?.title,
    ).toBe(oldQuestion);
    const cookies = { [SESSION_COOKIE]: session.token };
    const changed = await app.inject({
      method: "PATCH",
      url: "/api/admin/prompts/dream-cheating",
      cookies,
      payload: {
        title: "A new library question?",
        sides: ["A new affirmative", "A new opposing"],
        category: "Philosophy",
      },
    });
    expect(changed.statusCode).toBe(200);
    expect(
      (
        await app.inject({ method: "GET", url: apiContract.prompts.path })
      ).json(),
    ).toContainEqual(
      expect.objectContaining({ title: "A new library question?" }),
    );
    const removed = await app.inject({
      method: "DELETE",
      url: "/api/admin/prompts/dream-cheating",
      cookies,
    });
    expect(removed.statusCode).toBe(200);
    const topics = await app.inject({
      method: "GET",
      url: apiContract.topics.path,
    });
    expect(topics.json()).toContainEqual(
      expect.objectContaining({ id: "dream-cheating", title: oldQuestion }),
    );
    const second = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/join",
      payload: { intent: "spectator" },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().topicTitle).toBe(oldQuestion);
    const closed = await app.inject({
      method: "POST",
      url: "/api/admin/lobbies/dream-cheating/close",
      cookies,
    });
    expect(closed.statusCode).toBe(200);
  });

  it("allows admins to close a lobby and notifies every participant", async () => {
    const accounts = createMemoryAccountStore();
    const createdAdmin = await accounts.create({
      username: "moderator",
      email: "admin@example.com",
      passwordHash: "unused",
    });
    if ("duplicates" in createdAdmin)
      throw new Error("Admin account creation failed");
    const session = await accounts.createSession(createdAdmin.account.id);
    const privateLobbies = createMemoryPrivateLobbyStore();
    const { active, broadcasts, gateway, removed } = fakeLiveKit();
    const app = await testApp(gateway, privateLobbies, {
      accounts,
      adminEmails: ["admin@example.com"],
    });
    const lobbyResponse = await app.inject({
      method: "POST",
      url: apiContract.createLobby.path,
      payload: {
        name: "Should admins close rooms?",
        sides: ["Yes", "No"],
        category: "Society",
        visibility: "private",
        displayName: "Host",
        intent: "spectator",
      },
    });
    const lobby = apiContract.createLobby.response.parse(lobbyResponse.json());
    const roomName = `debate-${lobby.lobbyId}`;
    active.set(roomName, [
      {
        displayName: "First guest",
        identity: "guest-one",
        role: "spectator",
        sideIndex: null,
      },
      {
        displayName: "Second guest",
        identity: "guest-two",
        role: "spectator",
        sideIndex: null,
      },
    ]);

    const listed = await app.inject({
      method: "GET",
      url: apiContract.adminLobbies.path,
      cookies: { [SESSION_COOKIE]: session.token },
    });
    expect(apiContract.adminLobbies.response.parse(listed.json())).toEqual([
      expect.objectContaining({
        id: lobby.lobbyId,
        title: "Should admins close rooms?",
        participantCount: 2,
      }),
    ]);

    const closed = await app.inject({
      method: "POST",
      url: apiContract.closeAdminLobby.path.replace(":lobbyId", lobby.lobbyId),
      cookies: { [SESSION_COOKIE]: session.token },
    });
    expect(closed.statusCode).toBe(200);
    expect(active.get(roomName)).toEqual([]);
    expect(removed).toEqual([
      { roomName, identity: "guest-one" },
      { roomName, identity: "guest-two" },
    ]);
    expect(broadcasts[0]?.topic).toBe("impromptu.lobby");
    expect(await privateLobbies.findById(lobby.lobbyId)).toBeUndefined();
  });

  it("restricts prompt management to configured admins and shares saved changes", async () => {
    const accounts = createMemoryAccountStore();
    const admin = await accounts.create({
      username: "prompt_admin",
      email: "admin@example.com",
      passwordHash: "test-only-hash",
    });
    const member = await accounts.create({
      username: "prompt_member",
      email: "member@example.com",
      passwordHash: "test-only-hash",
    });
    if ("duplicates" in admin || "duplicates" in member)
      throw new Error("Account creation failed");
    const adminSession = await accounts.createSession(admin.account.id);
    const memberSession = await accounts.createSession(member.account.id);
    const { gateway } = fakeLiveKit();
    const app = await testApp(gateway, createMemoryPrivateLobbyStore(), {
      accounts,
      adminEmails: ["ADMIN@example.com"],
      prompts: createMemoryTopicPromptStore(),
    });
    const createUrl = apiContract.createPrompt.path;
    const newPrompt = {
      title: "Should schools require uniforms?",
      category: "Society",
      sides: ["Yes: uniforms create equality", "No: students need expression"],
    };

    expect(
      (
        await app.inject({
          method: "POST",
          url: createUrl,
          payload: newPrompt,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: createUrl,
          cookies: { [SESSION_COOKIE]: memberSession.token },
          payload: newPrompt,
        })
      ).statusCode,
    ).toBe(403);

    const session = await app.inject({
      method: "GET",
      url: apiContract.session.path,
      cookies: { [SESSION_COOKIE]: adminSession.token },
    });
    expect(session.json().account.isAdmin).toBe(true);

    const created = await app.inject({
      method: "POST",
      url: createUrl,
      cookies: { [SESSION_COOKIE]: adminSession.token },
      payload: newPrompt,
    });
    expect(created.statusCode).toBe(200);
    const createdPrompt = apiContract.createPrompt.response.parse(
      created.json(),
    );
    expect(createdPrompt).toMatchObject(newPrompt);
    expect(createdPrompt.id).toBe("should-schools-require-uniforms");

    const duplicateTitle = await app.inject({
      method: "POST",
      url: createUrl,
      cookies: { [SESSION_COOKIE]: adminSession.token },
      payload: newPrompt,
    });
    const duplicatePrompt = apiContract.createPrompt.response.parse(
      duplicateTitle.json(),
    );
    expect(duplicatePrompt.id).toBe("should-schools-require-uniforms-2");

    expect(
      apiContract.publicLobbies.response.parse(
        (
          await app.inject({
            method: "GET",
            url: apiContract.publicLobbies.path,
          })
        ).json(),
      ),
    ).toEqual([]);

    const updated = await app.inject({
      method: "PATCH",
      url: apiContract.updatePrompt.path.replace(":promptId", "dream-cheating"),
      cookies: { [SESSION_COOKIE]: adminSession.token },
      payload: {
        title: "Can choices in dreams be moral?",
        category: "Philosophy",
        sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(
      apiContract.prompts.response
        .parse(
          (
            await app.inject({ method: "GET", url: apiContract.prompts.path })
          ).json(),
        )
        .find((topic) => topic.id === "dream-cheating")?.title,
    ).toBe("Can choices in dreams be moral?");

    const deleted = await app.inject({
      method: "DELETE",
      url: apiContract.deletePrompt.path.replace(":promptId", createdPrompt.id),
      cookies: { [SESSION_COOKIE]: adminSession.token },
    });
    expect(deleted.statusCode).toBe(200);
    await app.inject({
      method: "DELETE",
      url: apiContract.deletePrompt.path.replace(
        ":promptId",
        duplicatePrompt.id,
      ),
      cookies: { [SESSION_COOKIE]: adminSession.token },
    });
    const prompts = apiContract.prompts.response.parse(
      (
        await app.inject({ method: "GET", url: apiContract.prompts.path })
      ).json(),
    );
    expect(
      prompts.some(
        (prompt) =>
          prompt.id === createdPrompt.id || prompt.id === duplicatePrompt.id,
      ),
    ).toBe(false);
  });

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
    const sides: [string, string] = [
      "Yes: intention still matters",
      "No: dreams are involuntary",
    ];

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
        name: "Can you cheat in a dream?",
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
      topicTitle: "Can you cheat in a dream?",
      sides,
      visibility: "public",
      isCreator: true,
    });
    expect(publicJoin.joinCode).toBeUndefined();
    expect(await store.findById(publicJoin.topicId)).toMatchObject({
      topicId: publicJoin.topicId,
      name: "Can you cheat in a dream?",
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
        topicTitle: "Can you cheat in a dream?",
        category: "Philosophy",
        tags: ["Casual", "Beginner-friendly"],
      }),
    );

    const duplicate = await app.inject({
      method: create.method,
      url: create.path,
      payload: {
        name: "CAN YOU CHEAT IN A DREAM?",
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
        title: "Can you cheat in a dream?",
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
    const app = await testApp(gateway, createMemoryPrivateLobbyStore(), {
      publicLobbyState: createMemoryPublicLobbyStateStore([
        { topicId: "dream-cheating", hostIdentity: null, state: "WAITING" },
      ]),
    });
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

  it("keeps the predefined prompt pool separate from public lobbies", async () => {
    const { gateway } = fakeLiveKit();
    const app = await testApp(gateway);

    const promptResponse = await app.inject({
      method: "GET",
      url: apiContract.prompts.path,
    });
    const prompts = apiContract.prompts.response.parse(promptResponse.json());
    const topicsResponse = await app.inject({
      method: "GET",
      url: apiContract.topics.path,
    });
    const publicLobbiesResponse = await app.inject({
      method: "GET",
      url: apiContract.publicLobbies.path,
    });

    expect(prompts).toContainEqual(
      expect.objectContaining({ id: "dream-cheating" }),
    );
    expect(apiContract.topics.response.parse(topicsResponse.json())).toEqual(
      [],
    );
    expect(
      apiContract.publicLobbies.response.parse(publicLobbiesResponse.json()),
    ).toEqual([]);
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
      payload: {
        lobbyId: "dream-cheating",
        token: second.participantIdentity,
        roundId: null,
      },
    });
    expect(missingDebater.statusCode).toBe(409);
    active.set("debate-dream-cheating", connectedDebaters);
    const nonHost = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: {
        lobbyId: "dream-cheating",
        token: third.participantIdentity,
        roundId: null,
      },
    });
    expect(nonHost.statusCode).toBe(403);
    const unreadyDebaters = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: {
        lobbyId: "dream-cheating",
        token: second.participantIdentity,
        roundId: null,
      },
    });
    expect(unreadyDebaters.statusCode).toBe(409);
    expect(unreadyDebaters.json().message).toBe(
      "Both debaters must be ready before starting the round.",
    );

    await readyDebaters(app, "dream-cheating", "dream-cheating", second.token);
    const started = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: {
        roundId: null,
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
    const livekit = fakeLiveKit();
    livekit.active.set("debate-dream-cheating", [
      {
        identity: "host",
        displayName: "Host",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const app = await testApp(livekit.gateway, undefined, {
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
    find.mockClear();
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
        roundId: "00000000-0000-4000-8000-000000000008",
        creatorIdentity,
        codeHash: "test",
        createdAt: new Date(),
        expiresAt: null,
        roundEndsAt,
      },
    ]);
    const app = await testApp(livekit.gateway, store);
    await app.ready();
    return { app, store, ...livekit };
  }
  it("rejects an end request for a previous round without changing the active round", async () => {
    const { app, store } = await activeLobby();
    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/end-round",
      payload: {
        lobbyId,
        token: creatorIdentity,
        roundId: "00000000-0000-4000-8000-000000000007",
      },
    });
    expect(response.statusCode).toBe(409);
    expect((await store.findById(lobbyId))?.state).toBe("DEBATE_IN_PROGRESS");
    expect((await store.findById(lobbyId))?.voting).toBeUndefined();
    const status = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/participants",
      payload: { lobbyId, token: creatorIdentity },
    });
    expect(status.json().roundId).toBe("00000000-0000-4000-8000-000000000008");
    expect(status.json().completedRounds).toEqual([]);
  });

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
    await readyDebaters(app, "dream-cheating", lobbyId, creatorIdentity);
    const before = Date.now();
    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: {
        lobbyId,
        token: creatorIdentity,
        durationSeconds: 60,
        roundId: "00000000-0000-4000-8000-000000000008",
      },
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
          payload: {
            lobbyId,
            token: creatorIdentity,
            roundId: "00000000-0000-4000-8000-000000000008",
          },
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
    await readyDebaters(app, "dream-cheating", lobbyId, creatorIdentity);
    const before = Date.now();
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/start",
          payload: {
            lobbyId,
            token: creatorIdentity,
            turnSeconds: 45,
            roundId: "00000000-0000-4000-8000-000000000008",
          },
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
    active.get(`debate-${lobbyId}`)!.push({
      identity: "viewer",
      displayName: "Viewer",
      role: "spectator",
      sideIndex: null,
    });
    await readyDebaters(app, "dream-cheating", lobbyId, creatorIdentity);
    await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/start",
      payload: {
        lobbyId,
        token: creatorIdentity,
        roundId: "00000000-0000-4000-8000-000000000008",
      },
    });
    expect((await store.findById(lobbyId))?.turns?.turnSeconds).toBe(60);
  });

  it("allows only the creator and rejects concurrent and repeated requests", async () => {
    const { app, store, roomMetadata } = await activeLobby();
    const send = (token: string) =>
      app.inject({
        method: "POST",
        url: "/api/topics/dream-cheating/end-round",
        payload: {
          lobbyId,
          token,
          roundId: "00000000-0000-4000-8000-000000000008",
        },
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
    const { app, store, active } = await activeLobby(
      new Date(Date.now() + 60_000),
    );
    active.set(`debate-${lobbyId}`, [
      {
        identity: creatorIdentity,
        displayName: "Creator",
        role: "debater",
        sideIndex: 0,
      },
    ]);
    const response = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/end-round",
      payload: {
        lobbyId,
        token: creatorIdentity,
        roundId: "00000000-0000-4000-8000-000000000008",
      },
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
          payload: {
            lobbyId,
            token: creatorIdentity,
            roundId: "00000000-0000-4000-8000-000000000008",
          },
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
        payload: { lobbyId, token, roundId: voting.roundId, choice },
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
          roundId: "00000000-0000-4000-8000-000000000008",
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
            payload: {
              lobbyId,
              token: creatorIdentity,
              roundId: "00000000-0000-4000-8000-000000000008",
            },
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
          completedRounds: [
            {
              lobbyId,
              roundId: voting.roundId,
              prompt: voting.prompt!.title,
              sides: voting.prompt!.sides,
              debaters: [
                { identity: "side-0-account", name: "First", votes: counts[0] },
                {
                  identity: "side-1-account",
                  name: "Second",
                  votes: counts[1],
                },
              ],
              winningSide,
            },
          ],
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

  it("recovers finalization after a restart without duplicating saved history or statistics", async () => {
    const livekit = fakeLiveKit();
    const roundId = "00000000-0000-4000-8000-000000000008";
    const store = createMemoryPrivateLobbyStore([
      {
        id: lobbyId,
        topicId: "dream-cheating",
        state: "VOTING",
        roundId,
        creatorIdentity,
        codeHash: "private",
        createdAt: new Date(),
        expiresAt: null,
        voting: {
          roundId,
          endsAt: new Date(0).toISOString(),
          eligible: [],
          votes: {},
          prompt: { title: "Saved topic", sides: ["Yes", "No"] },
          debaters: { "0": "ada", "1": "grace" },
          debaterNames: { "0": "Ada", "1": "Grace" },
        },
      },
    ]);
    const debateResults = createMemoryDebateResultStore();
    const complete = vi.spyOn(debateResults, "completeRound");
    vi.spyOn(store, "updateState").mockResolvedValueOnce(false);
    const first = await testApp(livekit.gateway, store, { debateResults });
    await first.ready();
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1), {
      timeout: 2500,
    });
    await first.close();
    expect((await store.findById(lobbyId))?.state).toBe("VOTING");
    expect(await debateResults.roundsFor(lobbyId)).toHaveLength(1);
    const restarted = await testApp(livekit.gateway, store, { debateResults });
    await restarted.ready();
    await vi.waitFor(
      async () => expect((await store.findById(lobbyId))?.state).toBe("ENDED"),
      { timeout: 2500 },
    );
    expect(await debateResults.roundsFor(lobbyId)).toHaveLength(1);
    expect((await debateResults.roundsFor(lobbyId))[0]).toMatchObject({
      prompt: "Saved topic",
      winningSide: null,
    });
    await expect(debateResults.statisticsFor("ada")).resolves.toMatchObject({
      totalDebates: 1,
      wins: 0,
      losses: 0,
    });
  });

  it("requires room-scoped access for private history and excludes it from public listings", async () => {
    const { store } = await activeLobby();
    const livekit = fakeLiveKit();
    vi.spyOn(livekit.gateway, "verifyParticipantToken").mockImplementation(
      async (token, room) =>
        token === "private-session" && room === `debate-${lobbyId}`
          ? creatorIdentity
          : undefined,
    );
    const debateResults = createMemoryDebateResultStore();
    await debateResults.completeRound({
      lobbyId,
      roundId: "saved-round",
      prompt: "Private topic",
      sides: ["Yes", "No"],
      debaters: [
        { identity: null, name: "First", votes: 0 },
        { identity: null, name: "Second", votes: 0 },
      ],
      winningSide: null,
      completedAt: "2026-11-17T12:00:00.000Z",
    });
    const history = vi.spyOn(debateResults, "roundsFor");
    const app = await testApp(livekit.gateway, store, { debateResults });
    for (const token of ["other-room-session", "expired-session"]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/topics/dream-cheating/participants",
        payload: { lobbyId, token },
      });
      expect(response.statusCode).toBe(401);
    }
    expect(history).not.toHaveBeenCalled();
    const authorized = await app.inject({
      method: "POST",
      url: "/api/topics/dream-cheating/participants",
      payload: { lobbyId, token: "private-session" },
    });
    expect(authorized.json().completedRounds).toHaveLength(1);
    expect(authorized.json().completedRounds[0].prompt).toBe("Private topic");
    for (const url of ["/api/topics", "/api/lobbies/public"]) {
      const listing = await app.inject({ method: "GET", url });
      expect(listing.statusCode).toBe(200);
      expect(listing.body).not.toContain("Private topic");
      expect(listing.body).not.toContain("completedRounds");
    }
  });

  it("allows spectators joining during voting to receive voting-capable tokens", async () => {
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
      voteEligible: true,
    });
    expect(issueToken).toHaveBeenCalledWith(
      expect.objectContaining({ canVote: true }),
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
        roundId: "00000000-0000-4000-8000-000000000009",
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
                roundId: voting.roundId,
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
          roundId: voting.roundId,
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
      await debateResults.completeRound({
        lobbyId: id,
        roundId: voting.roundId,
        prompt: "Previous topic",
        sides: ["Yes", "No"],
        debaters: [
          { identity: null, name: "First", votes: 1 },
          { identity: null, name: "Second", votes: 0 },
        ],
        winningSide: 0,
        completedAt: new Date(0).toISOString(),
      });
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
      expect((await card()).sideAvailability).toEqual([false, false]);
      const prepared = await app.inject({
        method: "POST",
        url: `/api/topics/${id}/prepare-next-round`,
        payload: { lobbyId: id, token: "viewer", roundId: voting.roundId },
      });
      expect(prepared.statusCode).toBe(200);
      expect((await card()).sideAvailability).toEqual([true, true]);
      expect(await read()).toMatchObject({
        state: "WAITING",
        roundEndsAt: null,
        voting: null,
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
      await readyDebaters(app, id, id, "viewer");
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/topics/${id}/start`,
            payload: { lobbyId: id, token: "viewer", roundId: voting.roundId },
          })
        ).statusCode,
      ).toBe(200);
      expect((await read())?.voting).toBeNull();
      const startedRoundId = (await read())?.roundId;
      expect(startedRoundId).toEqual(expect.any(String));
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/topics/${id}/end-round`,
            payload: { lobbyId: id, token: "viewer", roundId: startedRoundId },
          })
        ).statusCode,
      ).toBe(200);
      const next = (await read())!.voting!;
      expect(next.roundId).not.toBe(voting.roundId);
      expect(next.roundId).toBe(startedRoundId);
      const staleVote = await app.inject({
        method: "POST",
        url: `/api/topics/${id}/vote`,
        payload: {
          lobbyId: id,
          token: "viewer",
          roundId: "00000000-0000-4000-8000-000000000001",
          choice: "1",
        },
      });
      expect(staleVote.statusCode).toBe(409);
      expect(next.votes).toEqual({});
      expect(next.eligible).toContain("viewer");
      await expire();
      await vi.advanceTimersByTimeAsync(30_000);
      expect((await read())?.state).toBe("ENDED");
      const history = await debateResults.roundsFor(id);
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({
        lobbyId: id,
        roundId: startedRoundId,
        prompt: next.prompt!.title,
        sides: next.prompt!.sides,
        winningSide: 0,
      });
      const savedStatus = await app.inject({
        method: "POST",
        url: `/api/topics/${id}/participants`,
        payload: { lobbyId: id, token: "viewer" },
      });
      expect(savedStatus.json().completedRounds).toEqual(history);
      await expect(
        debateResults.statisticsFor("a1000000-0000-4000-8000-000000000001"),
      ).resolves.toMatchObject({ totalDebates: 2, wins: 2 });
    });

    it("keeps an occupied ended lobby closed until the host prepares another round", async () => {
      const { id, app, livekit, card } = await completedLobby();
      livekit.active.set(`debate-${id}`, [
        {
          identity: "viewer",
          displayName: "Viewer",
          role: "spectator",
          sideIndex: null,
        },
      ]);
      expect((await card()).sideAvailability).toEqual([false, false]);
      const status = await app.inject({
        method: "POST",
        url: `/api/topics/${id}/participants`,
        payload: { lobbyId: id, token: "viewer" },
      });
      expect(status.json()).toMatchObject({
        state: "ENDED",
        results: { winningSide: 0 },
      });
    });
  },
);

describe.each(["starter", "public", "private"] as const)(
  "preparing %s lobby rounds",
  (kind) => {
    const initialRoundId = "e0000000-0000-4000-8000-000000000001";
    async function fixture() {
      const id =
        kind === "starter"
          ? "dream-cheating"
          : "e0000000-0000-4000-8000-000000000002";
      const title =
        kind === "starter" ? "Can you cheat in a dream?" : "Reusable topic";
      const voting = {
        roundId: initialRoundId,
        endsAt: new Date(0).toISOString(),
        eligible: ["host"],
        votes: {},
        debaterNames: { "0": "Ada", "1": "Grace" },
      };
      const privateStore = createMemoryPrivateLobbyStore(
        kind === "starter"
          ? []
          : [
              {
                id,
                topicId: id,
                name: title,
                side0: "Yes",
                side1: "No",
                category: "Society",
                visibility: kind,
                creatorIdentity: "host",
                codeHash: kind === "private" ? "preserved-code" : null,
                createdAt: new Date(),
                expiresAt: null,
                state: "ENDED",
                roundId: initialRoundId,
                voting,
              },
            ],
      );
      const publicStore = createMemoryPublicLobbyStateStore([
        {
          topicId: id,
          hostIdentity: "host",
          state: "ENDED",
          roundId: initialRoundId,
          voting,
        },
      ]);
      const store = kind === "starter" ? publicStore : privateStore;
      const read = () =>
        kind === "starter" ? publicStore.find(id) : privateStore.findById(id);
      const livekit = fakeLiveKit();
      const participants: RoomParticipant[] = [
        {
          identity: "host",
          displayName: "Host",
          role: "spectator",
          sideIndex: null,
        },
        { identity: "ada", displayName: "Ada", role: "debater", sideIndex: 0 },
        {
          identity: "grace",
          displayName: "Grace",
          role: "debater",
          sideIndex: 1,
        },
      ];
      livekit.active.set(`debate-${id}`, participants);
      const debateResults = createMemoryDebateResultStore();
      await debateResults.completeRound({
        lobbyId: id,
        roundId: initialRoundId,
        prompt: title,
        sides: ["Yes", "No"],
        debaters: [
          { identity: "ada", name: "Ada", votes: 0 },
          { identity: "grace", name: "Grace", votes: 0 },
        ],
        winningSide: null,
        completedAt: new Date(0).toISOString(),
      });
      const app = await testApp(livekit.gateway, privateStore, {
        publicLobbyState: publicStore,
        debateResults,
      });
      const prepare = (roundId = initialRoundId, token = "host") =>
        app.inject({
          method: "POST",
          url: `/api/topics/${id}/prepare-next-round`,
          payload: { lobbyId: id, token, roundId },
        });
      return {
        id,
        app,
        store,
        read,
        livekit,
        participants,
        debateResults,
        prepare,
      };
    }

    it("preserves lobby membership and history and recovers failed broadcasts idempotently", async () => {
      const { id, read, store, livekit, participants, debateResults, prepare } =
        await fixture();
      const before = (await read())!;
      const update = vi.spyOn(store, "updateState");
      vi.spyOn(livekit.gateway, "updateRoomMetadata").mockRejectedValueOnce(
        new Error("broadcast unavailable"),
      );
      expect((await prepare()).statusCode).toBe(503);
      expect(await read()).toEqual({
        ...before,
        state: "WAITING",
        roundEndsAt: null,
        voting: null,
        turns: null,
      });
      const retry = await prepare();
      expect(retry.statusCode).toBe(200);
      expect(retry.json()).toEqual({
        state: "WAITING",
        roundId: initialRoundId,
      });
      expect(update).toHaveBeenCalledTimes(1);
      expect(livekit.roomMetadata.get(`debate-${id}`)).toBe("WAITING");
      expect(livekit.active.get(`debate-${id}`)).toEqual(participants);
      expect(livekit.removed).toEqual([]);
      expect(livekit.issuedRooms).toEqual([]);
      expect(await debateResults.roundsFor(id)).toHaveLength(1);
      expect((await prepare()).statusCode).toBe(200);
    });

    it("requires a saved completed summary before leaving ENDED", async () => {
      const { read, prepare, debateResults } = await fixture();
      const before = structuredClone(await read());
      vi.spyOn(debateResults, "roundsFor").mockResolvedValueOnce([]);
      expect((await prepare()).statusCode).toBe(409);
      expect(await read()).toEqual(before);
    });

    it("rejects non-host, stale, and unfinished preparation without changing state", async () => {
      const { read, store, prepare } = await fixture();
      const before = structuredClone(await read());
      expect((await prepare(initialRoundId, "outsider")).statusCode).toBe(403);
      expect(
        (await prepare("e0000000-0000-4000-8000-000000000099")).statusCode,
      ).toBe(409);
      expect(await read()).toEqual(before);
      await store.updateState(
        kind === "starter"
          ? "dream-cheating"
          : "e0000000-0000-4000-8000-000000000002",
        "ENDED",
        "VOTING",
      );
      expect((await prepare()).statusCode).toBe(409);
      expect((await read())?.state).toBe("VOTING");
    });

    it("supports three further rounds and rejects delayed preparation and start requests", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const { id, app, store, read, prepare, debateResults } = await fixture();
      let previousRoundId = initialRoundId;
      for (let round = 0; round < 3; round++) {
        expect((await prepare(previousRoundId)).statusCode).toBe(200);
        const start = (roundId: string) =>
          app.inject({
            method: "POST",
            url: `/api/topics/${id}/start`,
            payload: {
              lobbyId: id,
              token: "host",
              roundId,
              durationSeconds: 60,
            },
          });
        const staleStartId =
          round === 0 ? "e0000000-0000-4000-8000-000000000099" : initialRoundId;
        expect((await start(staleStartId)).statusCode).toBe(409);
        expect((await start(previousRoundId)).statusCode).toBe(409);
        await readyDebaters(app, id, id, "host");
        expect((await start(previousRoundId)).statusCode).toBe(200);
        const started = (await read())!;
        expect(started.roundId).not.toBe(previousRoundId);
        expect(started.roundEndsAt).toBeInstanceOf(Date);
        expect((await start(previousRoundId)).statusCode).toBe(200);
        expect((await read())?.roundEndsAt).toEqual(started.roundEndsAt);
        expect((await prepare(previousRoundId)).statusCode).toBe(409);
        await store.updateState(
          id,
          "DEBATE_IN_PROGRESS",
          "DEBATE_IN_PROGRESS",
          new Date(0),
        );
        await vi.advanceTimersByTimeAsync(60_000);
        expect((await read())?.state).toBe("VOTING");
        const voting = (await read())!.voting!;
        expect(voting.votes).toEqual({});
        expect(voting.eligible).toContain("host");
        await store.updateState(id, "VOTING", "VOTING", undefined, {
          ...voting,
          endsAt: new Date(Date.now() - 1).toISOString(),
        });
        await vi.advanceTimersByTimeAsync(30_000);
        expect((await read())?.state).toBe("ENDED");
        previousRoundId = started.roundId!;
      }
      expect(await debateResults.roundsFor(id)).toHaveLength(4);
      await expect(debateResults.statisticsFor("ada")).resolves.toMatchObject({
        totalDebates: 4,
        wins: 0,
        losses: 0,
      });
    }, 12000);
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

describe.each(["starter", "public", "private", "legacy-private"] as const)(
  "%s round prompt changes",
  (kind) => {
    const host = "a0000000-0000-4000-8000-000000000001";
    const id =
      kind === "starter"
        ? "dream-cheating"
        : "a0000000-0000-4000-8000-000000000002";
    const topicId =
      kind === "starter" || kind === "legacy-private" ? "dream-cheating" : id;
    const roundId = "a0000000-0000-4000-8000-000000000003";
    const nextPrompt = {
      title: "Should cities ban cars?",
      sides: ["Yes, cleaner streets", "No, preserve access"] as [
        string,
        string,
      ],
      category: "Society" as const,
    };
    async function fixture(initialRoundId: string | null = roundId) {
      const privateLobbies = createMemoryPrivateLobbyStore(
        kind === "starter"
          ? []
          : [
              {
                id,
                topicId,
                name: "Original lobby",
                side0: kind === "legacy-private" ? null : "For",
                side1: kind === "legacy-private" ? null : "Against",
                category: "Music",
                visibility: kind === "public" ? "public" : "private",
                tags: ["Casual"],
                creatorIdentity: host,
                state: "WAITING",
                roundId: initialRoundId,
                codeHash: kind === "public" ? null : hashLobbyCode("ABC12345"),
                createdAt: new Date(0),
                expiresAt: null,
              },
            ],
      );
      const publicLobbyState = createMemoryPublicLobbyStateStore([
        {
          topicId: "dream-cheating",
          hostIdentity: host,
          state: "WAITING",
          roundId: initialRoundId,
        },
      ]);
      const livekit = fakeLiveKit();
      livekit.active.set(`debate-${id}`, [
        {
          identity: host,
          displayName: "Host",
          role: "spectator",
          sideIndex: null,
        },
        { identity: "ada", displayName: "Ada", role: "debater", sideIndex: 0 },
        {
          identity: "grace",
          displayName: "Grace",
          role: "debater",
          sideIndex: 1,
        },
      ]);
      const debateResults = createMemoryDebateResultStore();
      if (initialRoundId)
        await debateResults.completeRound({
          lobbyId: id,
          roundId,
          prompt: "Completed topic",
          sides: ["Old for", "Old against"],
          debaters: [
            { identity: "ada", name: "Ada", votes: 0 },
            { identity: "grace", name: "Grace", votes: 0 },
          ],
          winningSide: null,
          completedAt: new Date(0).toISOString(),
        });
      const app = await testApp(livekit.gateway, privateLobbies, {
        publicLobbyState,
        debateResults,
      });
      const store = kind === "starter" ? publicLobbyState : privateLobbies;
      const read = () =>
        kind === "starter"
          ? publicLobbyState.find(id)
          : privateLobbies.findById(id);
      const change = (body = {}) =>
        app.inject({
          method: "POST",
          url: `/api/topics/${topicId}/prompt`,
          payload: {
            lobbyId: id,
            token: host,
            roundId: initialRoundId,
            prompt: nextPrompt,
            ...body,
          },
        });
      const status = (token = host) =>
        app.inject({
          method: "POST",
          url: `/api/topics/${topicId}/participants`,
          payload: { lobbyId: id, token },
        });
      return {
        app,
        privateLobbies,
        publicLobbyState,
        livekit,
        debateResults,
        store,
        read,
        change,
        status,
      };
    }

    it("resolves the correct lobby prompt after editing a shared public preset", async () => {
      const { publicLobbyState, status } = await fixture();
      expect(
        await publicLobbyState.updatePrompt(
          "dream-cheating",
          roundId,
          host,
          nextPrompt,
        ),
      ).toBe(true);
      const preset = topicPresets.find(
        (topic) => topic.id === "dream-cheating",
      )!;
      const expected =
        kind === "starter"
          ? nextPrompt
          : kind === "legacy-private"
            ? {
                title: preset.title,
                sides: [...preset.sides],
                category: preset.category,
              }
            : {
                title: "Original lobby",
                sides: ["For", "Against"],
                category: "Music",
              };
      const response = await status();
      expect(response.json().currentPrompt).toEqual(expected);
    });

    it("allows selecting a prompt before the first round starts", async () => {
      const { change, read } = await fixture(null);
      expect((await change()).statusCode).toBe(200);
      expect((await read())?.currentPrompt).toEqual(nextPrompt);
    });

    it("updates the prompt for every participant while preserving identity, access, and completed history", async () => {
      const { app, livekit, read, change, status, debateResults } =
        await fixture();
      const before = structuredClone(await read());
      const history = await debateResults.roundsFor(id);
      expect((await change()).statusCode).toBe(200);
      expect(await read()).toEqual({ ...before, currentPrompt: nextPrompt });
      expect(livekit.roomMetadata.get(`debate-${id}`)).toBe("WAITING");
      for (const token of [host, "ada"]) {
        const response = await status(token);
        expect(response.statusCode).toBe(200);
        expect(response.json().currentPrompt).toEqual(nextPrompt);
      }
      expect(await debateResults.roundsFor(id)).toEqual(history);
      expect(livekit.removed).toEqual([]);
      expect(livekit.issuedRooms).toEqual([]);
      for (const path of [
        apiContract.topics.path,
        apiContract.publicLobbies.path,
      ]) {
        const listings = (
          await app.inject({ method: "GET", url: path })
        ).json();
        const listing = listings.find(
          (item: { id?: string; lobbyId?: string }) =>
            (item.id ?? item.lobbyId) === id,
        );
        const listedPrompt = listing
          ? {
              title: listing.title ?? listing.topicTitle,
              sides: listing.sides,
              category: listing.category,
            }
          : undefined;
        expect(listedPrompt).toEqual(
          kind === "starter" || kind === "public" ? nextPrompt : undefined,
        );
      }
    });

    it.runIf(kind === "private" || kind === "legacy-private")(
      "keeps the same private code and returns the selected prompt when previewing and joining",
      async () => {
        const { app, change } = await fixture();
        expect((await change()).statusCode).toBe(200);
        const preview = await app.inject({
          method: "POST",
          url: apiContract.privateLobbyLookup.path,
          payload: { code: "ABC12345" },
        });
        expect(preview.statusCode).toBe(200);
        expect(preview.json()).toMatchObject({
          lobbyId: id,
          title: nextPrompt.title,
          sides: nextPrompt.sides,
          category: nextPrompt.category,
        });
        const joined = await app.inject({
          method: "POST",
          url: apiContract.joinByCode.path,
          payload: {
            code: "ABC12345",
            displayName: "New viewer",
            intent: "spectator",
          },
        });
        expect(joined.statusCode).toBe(200);
        expect(joined.json()).toMatchObject({
          lobbyId: id,
          topicTitle: nextPrompt.title,
          sides: nextPrompt.sides,
        });
      },
    );

    it("uses creation field validation and rejects non-host, expired, stale, and active requests without mutations", async () => {
      const { change, read, store, livekit } = await fixture();
      const before = structuredClone(await read());
      expect((await change({ token: "non-host" })).statusCode).toBe(403);
      vi.spyOn(livekit.gateway, "verifyParticipantToken").mockResolvedValueOnce(
        undefined,
      );
      expect((await change()).statusCode).toBe(401);
      for (const prompt of [
        { ...nextPrompt, title: "   " },
        { ...nextPrompt, title: "x".repeat(81) },
        { ...nextPrompt, sides: ["", "Against"] },
        { ...nextPrompt, sides: ["For", "x".repeat(121)] },
        { ...nextPrompt, sides: ["For"] },
        { ...nextPrompt, category: "Unknown" },
      ])
        expect((await change({ prompt })).statusCode).toBe(400);
      expect((await change({ roundId: null })).statusCode).toBe(409);
      expect(await read()).toEqual(before);
      for (const phase of ["DEBATE_IN_PROGRESS", "VOTING", "ENDED"] as const) {
        await store.updateState(id, (await read())!.state, phase);
        const active = structuredClone(await read());
        expect((await change()).statusCode).toBe(409);
        expect(await read()).toEqual(active);
      }
    });

    it("checks phase and host atomically and permits recovery after a failed broadcast", async () => {
      const { change, read, store, livekit } = await fixture();
      vi.spyOn(livekit.gateway, "updateRoomMetadata").mockRejectedValueOnce(
        new Error("Offline"),
      );
      expect((await change()).statusCode).toBe(503);
      expect((await read())?.currentPrompt).toEqual(nextPrompt);
      expect((await change()).statusCode).toBe(200);
      const update = store.updatePrompt.bind(store);
      vi.spyOn(store, "updatePrompt").mockImplementationOnce(
        async (...args) => {
          await store.updateState(id, "WAITING", "DEBATE_IN_PROGRESS");
          return update(...args);
        },
      );
      expect(
        (await change({ prompt: { ...nextPrompt, title: "Too late" } }))
          .statusCode,
      ).toBe(409);
      expect((await read())?.currentPrompt).toEqual(nextPrompt);
    });

    it("restores the selected prompt after an API restart and snapshots it into the next completed round", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const {
        app,
        change,
        privateLobbies,
        publicLobbyState,
        livekit,
        debateResults,
        read,
      } = await fixture();
      expect((await change()).statusCode).toBe(200);
      await app.close();
      const restarted = await testApp(livekit.gateway, privateLobbies, {
        publicLobbyState,
        debateResults,
      });
      const restored = await restarted.inject({
        method: "POST",
        url: `/api/topics/${topicId}/participants`,
        payload: { lobbyId: id, token: host },
      });
      expect(restored.json().currentPrompt).toEqual(nextPrompt);
      await readyDebaters(restarted, topicId, id, host);
      const started = await restarted.inject({
        method: "POST",
        url: `/api/topics/${topicId}/start`,
        payload: { lobbyId: id, token: host, roundId },
      });
      expect(started.statusCode).toBe(200);
      const ended = await restarted.inject({
        method: "POST",
        url: `/api/topics/${topicId}/end-round`,
        payload: { lobbyId: id, token: host, roundId: (await read())!.roundId },
      });
      expect(ended.statusCode).toBe(200);
      await vi.advanceTimersByTimeAsync(30_000);
      const history = await debateResults.roundsFor(id);
      expect(history).toHaveLength(2);
      expect(history[0]!.prompt).toBe("Completed topic");
      expect(history[1]).toMatchObject({
        prompt: nextPrompt.title,
        sides: nextPrompt.sides,
      });
    });
  },
);

describe("built-in public room sessions", () => {
  const id = "dream-cheating";
  const host = "b0000000-0000-4000-8000-000000000001";
  const roundId = "b0000000-0000-4000-8000-000000000002";
  const savedRoundId = "b0000000-0000-4000-8000-000000000003";
  async function fixture(
    phase: "WAITING" | "DEBATE_IN_PROGRESS" | "VOTING" | "ENDED" = "ENDED",
  ) {
    const livekit = fakeLiveKit();
    const credentials = new Map<string, { room: string; identity: string }>([
      ["old-token", { room: `debate-${id}`, identity: host }],
    ]);
    let tokenNumber = 0;
    livekit.gateway.verifyParticipantToken = async (token, room) =>
      credentials.get(token)?.room === room
        ? credentials.get(token)?.identity
        : undefined;
    livekit.gateway.issueToken = async (input) => {
      const token = `session-token-${++tokenNumber}`;
      credentials.set(token, {
        room: input.roomName,
        identity: input.identity,
      });
      livekit.issuedRooms.push(input.roomName);
      return token;
    };
    livekit.active.set(`debate-${id}`, [
      {
        identity: host,
        displayName: "Host",
        role: phase === "DEBATE_IN_PROGRESS" ? "debater" : "spectator",
        sideIndex: phase === "DEBATE_IN_PROGRESS" ? 0 : null,
      },
    ]);
    const publicLobbyState = createMemoryPublicLobbyStateStore([
      {
        topicId: id,
        hostIdentity: host,
        state: phase,
        roundId,
        currentPrompt: {
          title: "Changed topic",
          sides: ["Changed yes", "Changed no"],
          category: "Society",
        },
        roundEndsAt:
          phase === "DEBATE_IN_PROGRESS" ? new Date(Date.now() + 60_000) : null,
        voting:
          phase === "VOTING"
            ? {
                roundId,
                endsAt: new Date(Date.now() + 5_000).toISOString(),
                eligible: [host],
                votes: { [host]: "0" },
                debaters: { "0": "ada", "1": "grace" },
              }
            : null,
      },
    ]);
    const debateResults = createMemoryDebateResultStore();
    await debateResults.completeRound({
      lobbyId: id,
      roundId: savedRoundId,
      prompt: "Saved topic",
      sides: ["Yes", "No"],
      completedAt: new Date(0).toISOString(),
      winningSide: 0,
      debaters: [
        { identity: "ada", name: "Ada", votes: 1 },
        { identity: "grace", name: "Grace", votes: 0 },
      ],
    });
    const privateLobbies = createMemoryPrivateLobbyStore();
    const app = await testApp(livekit.gateway, privateLobbies, {
      publicLobbyState,
      debateResults,
    });
    await app.ready();
    const leave = () =>
      app.inject({
        method: "POST",
        url: `/api/topics/${id}/leave`,
        payload: { lobbyId: id, token: "old-token" },
      });
    const join = () =>
      app.inject({
        method: "POST",
        url: `/api/topics/${id}/join`,
        payload: { intent: "spectator" },
      });
    return {
      app,
      livekit,
      publicLobbyState,
      debateResults,
      privateLobbies,
      leave,
      join,
    };
  }

  it.each(["WAITING", "DEBATE_IN_PROGRESS", "VOTING", "ENDED"] as const)(
    "clears an empty %s room and restores the original listing without deleting earned statistics",
    async (phase) => {
      const { app, leave, join, publicLobbyState, debateResults, livekit } =
        await fixture(phase);
      expect((await leave()).statusCode).toBe(200);
      expect(await publicLobbyState.find(id)).toMatchObject({
        state: "EMPTY",
        roundId: null,
        hostIdentity: null,
        voting: null,
        roundEndsAt: null,
        currentPrompt: null,
      });
      expect(await debateResults.roundsFor(id)).toEqual([]);
      expect(await debateResults.statisticsFor("ada")).toMatchObject({
        totalDebates: 1,
        wins: 1,
      });
      const listing = (
        await app.inject({ method: "GET", url: apiContract.publicLobbies.path })
      )
        .json()
        .find((lobby: { lobbyId: string }) => lobby.lobbyId === id);
      expect(listing).toMatchObject({
        lobbyId: id,
        state: "EMPTY",
        topicTitle: "Can you cheat in a dream?",
        category: "Philosophy",
        sideAvailability: [true, true],
      });
      const first = (await join()).json();
      expect(first).toMatchObject({
        lobbyId: id,
        state: "WAITING",
        topicTitle: "Can you cheat in a dream?",
        isCreator: true,
        hostIdentity: first.participantIdentity,
      });
      expect(first.sessionId).toEqual(expect.any(String));
      expect(livekit.issuedRooms.at(-1)).toBe(
        `debate-${id}-${first.sessionId}`,
      );
      const second = (await join()).json();
      expect(second.hostIdentity).toBe(first.participantIdentity);
      expect(second.sessionId).toBe(first.sessionId);
      const status = await app.inject({
        method: "POST",
        url: `/api/topics/${id}/participants`,
        payload: { lobbyId: id, token: first.token },
      });
      expect(status.json().completedRounds).toEqual([]);
    },
  );

  it("rejects every old-session action after reset, including a delayed leave and role change", async () => {
    const { app, leave, join, publicLobbyState } = await fixture();
    await leave();
    const current = (await join()).json();
    const before = structuredClone(await publicLobbyState.find(id));
    for (const [action, extra] of [
      ["start", { roundId: null }],
      ["readiness", { roundId: null, version: roundId, ready: true }],
      ["reaction", { emoji: "👏" }],
      ["end-round", { roundId }],
      ["prepare-next-round", { roundId }],
      [
        "prompt",
        {
          roundId,
          prompt: {
            title: "Old client topic",
            sides: ["For", "Against"],
            category: "Society",
          },
        },
      ],
      ["vote", { roundId, choice: "0" }],
      ["chat", { message: "Old chat" }],
      ["participants", {}],
      ["leave", {}],
    ] as const) {
      const response = await app.inject({
        method: "POST",
        url: `/api/topics/${id}/${action}`,
        payload: { lobbyId: id, token: "old-token", ...extra },
      });
      expect(response.statusCode).toBe(401);
    }
    const oldRole = await app.inject({
      method: "POST",
      url: `/api/topics/${id}/join`,
      payload: { intent: "spectator", previousToken: "old-token" },
    });
    expect(oldRole.statusCode).toBe(401);
    expect(await publicLobbyState.find(id)).toEqual(before);
    expect((await publicLobbyState.find(id))?.hostIdentity).toBe(
      current.participantIdentity,
    );
  });

  it("waits 30 seconds after an unexpected disconnect and discards unfinished voting without statistics", async () => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
      ],
    });
    const { livekit, publicLobbyState, debateResults } =
      await fixture("VOTING");
    livekit.active.set(`debate-${id}`, []);
    await vi.advanceTimersByTimeAsync(30_999);
    expect((await publicLobbyState.find(id))?.state).toBe("VOTING");
    await vi.advanceTimersByTimeAsync(1);
    expect((await publicLobbyState.find(id))?.state).toBe("EMPTY");
    expect(await debateResults.roundsFor(id)).toEqual([]);
    expect(await debateResults.statisticsFor("ada")).toMatchObject({
      totalDebates: 1,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await debateResults.roundsFor(id)).toEqual([]);
  });

  it("cancels the empty deadline on reconnect and recovers a later deadline after API restart", async () => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
      ],
    });
    const { app, livekit, publicLobbyState, debateResults, privateLobbies } =
      await fixture("WAITING");
    livekit.active.set(`debate-${id}`, []);
    await vi.advanceTimersByTimeAsync(20_000);
    livekit.active.set(`debate-${id}`, [
      {
        identity: host,
        displayName: "Host",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await publicLobbyState.find(id))?.emptySince).toBeNull();
    expect(await debateResults.roundsFor(id)).toHaveLength(1);
    livekit.active.set(`debate-${id}`, []);
    await vi.advanceTimersByTimeAsync(10_000);
    await app.close();
    const restarted = await testApp(livekit.gateway, privateLobbies, {
      publicLobbyState,
      debateResults,
    });
    await restarted.ready();
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await publicLobbyState.find(id))?.state).toBe("WAITING");
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await publicLobbyState.find(id))?.state).toBe("EMPTY");
  });

  it("serializes a new join with the last leave and cancels the old session's timer", async () => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
      ],
    });
    const { app, livekit, publicLobbyState, leave, join } =
      await fixture("DEBATE_IN_PROGRESS");
    let finishRemoval!: () => void;
    const remove = vi
      .spyOn(livekit.gateway, "removeParticipant")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRemoval = () => {
              livekit.active.set(`debate-${id}`, []);
              resolve();
            };
          }),
      );
    const leaving = Promise.resolve(leave());
    await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    const joining = Promise.resolve(join());
    finishRemoval();
    const [left, joined] = await Promise.all([leaving, joining]);
    expect(left.statusCode).toBe(200);
    expect(joined.statusCode).toBe(200);
    const current = joined.json();
    livekit.active.set(`debate-${id}-${current.sessionId}`, [
      {
        identity: current.participantIdentity,
        displayName: "New host",
        role: "spectator",
        sideIndex: null,
      },
      {
        identity: "new-ada",
        displayName: "New Ada",
        role: "debater",
        sideIndex: 0,
      },
      {
        identity: "new-grace",
        displayName: "New Grace",
        role: "debater",
        sideIndex: 1,
      },
    ]);
    const room = `debate-${id}-${current.sessionId}`;
    const readyTokens: Record<string, string> = {};
    for (const p of livekit.active
      .get(room)!
      .filter((participant) => participant.role === "debater")) {
      readyTokens[p.identity] = await livekit.gateway.issueToken({
        ...p,
        roomName: room,
      });
    }
    await readyDebaters(app, id, id, current.token, readyTokens);
    const started = await app.inject({
      method: "POST",
      url: `/api/topics/${id}/start`,
      payload: {
        lobbyId: id,
        token: current.token,
        roundId: null,
        durationSeconds: 120,
      },
    });
    expect(started.statusCode).toBe(200);
    await vi.advanceTimersByTimeAsync(61_000);
    expect((await publicLobbyState.find(id))?.state).toBe("DEBATE_IN_PROGRESS");
  });

  it.each(["public", "private"] as const)(
    "does not reset an empty user-created %s lobby",
    async (visibility) => {
      vi.useFakeTimers({
        toFake: [
          "Date",
          "setTimeout",
          "clearTimeout",
          "setInterval",
          "clearInterval",
        ],
      });
      const livekit = fakeLiveKit();
      const lobbyId = "b0000000-0000-4000-8000-000000000004";
      const store = createMemoryPrivateLobbyStore([
        {
          id: lobbyId,
          topicId: lobbyId,
          name: "User lobby",
          side0: "Yes",
          side1: "No",
          creatorIdentity: host,
          state: "WAITING",
          visibility,
          codeHash: visibility === "private" ? hashLobbyCode("ABC12345") : null,
          roundId,
          createdAt: new Date(),
          expiresAt: null,
        },
      ]);
      const debateResults = createMemoryDebateResultStore();
      await debateResults.completeRound({
        lobbyId,
        roundId,
        prompt: "User lobby",
        sides: ["Yes", "No"],
        completedAt: new Date(0).toISOString(),
        winningSide: null,
        debaters: [
          { identity: null, name: "Ada", votes: 0 },
          { identity: null, name: "Grace", votes: 0 },
        ],
      });
      const app = await testApp(livekit.gateway, store, { debateResults });
      const before = structuredClone(await store.findById(lobbyId));
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/api/topics/${lobbyId}/leave`,
            payload: { lobbyId, token: host },
          })
        ).statusCode,
      ).toBe(200);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await store.findById(lobbyId)).toEqual(before);
      expect(await debateResults.roundsFor(lobbyId)).toHaveLength(1);
    },
  );
});

describe("debater readiness", () => {
  const roundId = "c0000000-0000-4000-8000-000000000001";
  const otherRound = "c0000000-0000-4000-8000-000000000002";
  async function fixture(kind: "starter" | "private" = "starter") {
    const id =
      kind === "starter"
        ? "dream-cheating"
        : "c0000000-0000-4000-8000-000000000003";
    const livekit = fakeLiveKit();
    const publicLobbyState = createMemoryPublicLobbyStateStore(
      kind === "starter"
        ? [{ topicId: id, hostIdentity: "host", state: "WAITING", roundId }]
        : [],
    );
    const privateLobbies = createMemoryPrivateLobbyStore(
      kind === "starter"
        ? []
        : [
            {
              id,
              topicId: id,
              name: "Ready debate?",
              side0: "Yes",
              side1: "No",
              state: "WAITING",
              roundId,
              visibility: kind,
              creatorIdentity: "host",
              codeHash: "code-hash",
              createdAt: new Date(),
              expiresAt: null,
            },
          ],
    );
    const app = await testApp(livekit.gateway, privateLobbies, {
      publicLobbyState,
    });
    const room = `debate-${id}`;
    const roster: RoomParticipant[] = [
      {
        identity: "host",
        displayName: "Host",
        role: "spectator",
        sideIndex: null,
      },
      {
        identity: "c0000000-0000-4000-8000-000000000010",
        displayName: "Ada",
        role: "debater",
        sideIndex: 0,
        connectionId: "ada-1",
      },
      {
        identity: "c0000000-0000-4000-8000-000000000011",
        displayName: "Grace",
        role: "debater",
        sideIndex: 1,
        connectionId: "grace-1",
      },
    ];
    livekit.active.set(room, roster);
    const status = () =>
      app.inject({
        method: "POST",
        url: `/api/topics/${id}/participants`,
        payload: { lobbyId: id, token: "host" },
      });
    const initial = (await status()).json().readiness;
    const set = (
      token = "c0000000-0000-4000-8000-000000000010",
      ready = true,
      version = initial.version,
      targetRound: string | null = roundId,
    ) =>
      app.inject({
        method: "POST",
        url: `/api/topics/${id}/readiness`,
        payload: { lobbyId: id, token, version, roundId: targetRound, ready },
      });
    const start = (token = "host") =>
      app.inject({
        method: "POST",
        url: `/api/topics/${id}/start`,
        payload: { lobbyId: id, token, roundId },
      });
    return {
      app,
      id,
      livekit,
      room,
      roster,
      status,
      initial,
      set,
      start,
      publicLobbyState,
      privateLobbies,
    };
  }

  describe.each(["starter", "private"] as const)(
    "%s lobby readiness",
    (kind) => {
      it("synchronizes self-owned readiness, supports Not Ready, and keeps all start requirements", async () => {
        const { livekit, room, roster, initial, set, start, status } =
          await fixture(kind);
        expect((await start()).statusCode).toBe(409);
        expect((await set()).statusCode).toBe(200);
        expect((await start()).statusCode).toBe(409);
        expect(
          (await set("c0000000-0000-4000-8000-000000000011")).statusCode,
        ).toBe(200);
        expect(
          (await start("c0000000-0000-4000-8000-000000000010")).statusCode,
        ).toBe(403);
        expect(
          (await set("c0000000-0000-4000-8000-000000000010", false)).statusCode,
        ).toBe(200);
        expect((await start()).statusCode).toBe(409);
        expect(
          (await set("c0000000-0000-4000-8000-000000000010")).statusCode,
        ).toBe(200);
        livekit.active.set(room, [...roster].reverse());
        expect((await status()).json().readiness).toMatchObject({
          version: initial.version,
          debaters: [
            { identity: "c0000000-0000-4000-8000-000000000010", ready: true },
            { identity: "c0000000-0000-4000-8000-000000000011", ready: true },
          ],
        });
        livekit.active.set(
          room,
          roster.filter((p) => p.role === "debater"),
        );
        expect((await start()).statusCode).toBe(409);
        livekit.active.set(room, roster);
        expect((await start()).statusCode).toBe(200);
        expect((await set()).statusCode).toBe(409);
      });

      it("rejects spectators, absent identities, forged targets, stale rounds, and invalid sessions", async () => {
        const { app, id, initial, set, livekit } = await fixture(kind);
        vi.spyOn(
          livekit.gateway,
          "verifyParticipantToken",
        ).mockResolvedValueOnce(undefined);
        expect((await set("invalid-token")).statusCode).toBe(401);
        expect((await set("host")).statusCode).toBe(403);
        expect((await set("outsider")).statusCode).toBe(403);
        expect(
          (
            await set(
              "c0000000-0000-4000-8000-000000000010",
              true,
              initial.version,
              otherRound,
            )
          ).statusCode,
        ).toBe(409);
        expect(
          (
            await app.inject({
              method: "POST",
              url: `/api/topics/${id}/readiness`,
              payload: {
                lobbyId: id,
                token: "host",
                version: initial.version,
                roundId,
                ready: true,
                identity: "c0000000-0000-4000-8000-000000000010",
              },
            })
          ).statusCode,
        ).toBe(400);
      });

      it("clears both statuses on prompt edits and rejects delayed confirmations", async () => {
        const { app, id, set, status, initial, start } = await fixture(kind);
        await set();
        await set("c0000000-0000-4000-8000-000000000011");
        const changed = await app.inject({
          method: "POST",
          url: `/api/topics/${id}/prompt`,
          payload: {
            lobbyId: id,
            token: "host",
            roundId,
            prompt: {
              title: "A different question?",
              sides: ["Yes", "No"],
              category: "Society",
            },
          },
        });
        expect(changed.statusCode).toBe(200);
        expect((await set()).statusCode).toBe(409);
        const fresh = (await status()).json().readiness;
        expect(fresh.version).not.toBe(initial.version);
        expect(fresh.debaters.every((p: { ready: boolean }) => !p.ready)).toBe(
          true,
        );
        expect((await start()).statusCode).toBe(409);
      });

      it("clears confirmations immediately when a debater changes role or explicitly leaves", async () => {
        const { app, id, set, status } = await fixture(kind);
        await set();
        await set("c0000000-0000-4000-8000-000000000011");
        const changed = await app.inject({
          method: "POST",
          url: `/api/topics/${id}/join`,
          payload: {
            lobbyId: id,
            previousToken: "c0000000-0000-4000-8000-000000000011",
            intent: "spectator",
          },
        });
        expect(changed.statusCode).toBe(200);
        const fresh = (await status()).json().readiness;
        expect(fresh.debaters.every((p: { ready: boolean }) => !p.ready)).toBe(
          true,
        );
        expect(
          (
            await set(
              "c0000000-0000-4000-8000-000000000010",
              true,
              fresh.version,
            )
          ).statusCode,
        ).toBe(200);
        expect(
          (
            await app.inject({
              method: "POST",
              url: `/api/topics/${id}/leave`,
              payload: {
                lobbyId: id,
                token: "c0000000-0000-4000-8000-000000000010",
              },
            })
          ).statusCode,
        ).toBe(200);
        expect(
          (
            await set(
              "c0000000-0000-4000-8000-000000000010",
              true,
              fresh.version,
            )
          ).statusCode,
        ).toBe(403);
        expect((await status()).json().readiness.version).not.toBe(
          fresh.version,
        );
      });
    },
  );

  it.each(["disconnect", "reconnect", "replacement"])(
    "clears readiness after %s and rejects the old version",
    async (change) => {
      const { livekit, roster, room, set, status, start, initial } =
        await fixture();
      await set();
      await set("c0000000-0000-4000-8000-000000000011");
      livekit.active.set(
        room,
        roster.flatMap((p) => {
          if (p.identity !== "c0000000-0000-4000-8000-000000000011") return [p];
          if (change === "disconnect") return [];
          if (change === "reconnect")
            return [{ ...p, connectionId: "grace-2" }];
          return [{ ...p, identity: "new-debater" }];
        }),
      );
      expect((await start()).statusCode).toBe(409);
      const fresh = (await status()).json().readiness;
      expect(fresh.version).not.toBe(initial.version);
      expect(fresh.debaters.every((p: { ready: boolean }) => !p.ready)).toBe(
        true,
      );
      expect((await set()).statusCode).toBe(409);
    },
  );

  it("recovers from a failed readiness broadcast without changing the requested status", async () => {
    const { livekit, set, status } = await fixture();
    vi.spyOn(livekit.gateway, "broadcastData").mockRejectedValueOnce(
      new Error("offline"),
    );
    expect((await set()).statusCode).toBe(503);
    expect((await status()).json().readiness.debaters[0].ready).toBe(true);
    expect((await set()).statusCode).toBe(200);
  });

  it("requires fresh confirmations after API restart", async () => {
    const { app, id, livekit, privateLobbies, publicLobbyState, set, initial } =
      await fixture();
    await set();
    await set("c0000000-0000-4000-8000-000000000011");
    await app.close();
    const restarted = await testApp(livekit.gateway, privateLobbies, {
      publicLobbyState,
    });
    const result = await restarted.inject({
      method: "POST",
      url: `/api/topics/${id}/participants`,
      payload: { lobbyId: id, token: "host" },
    });
    expect(result.json().readiness.version).not.toBe(initial.version);
    expect(
      result
        .json()
        .readiness.debaters.every((p: { ready: boolean }) => !p.ready),
    ).toBe(true);
  });
});

describe("abandoned active lobbies", () => {
  for (const visibility of ["public", "private"] as const) {
    it(`closes a created ${visibility} lobby only after its last debater leaves`, async () => {
      const id = "a1000000-0000-4000-8000-000000000001";
      const roundId = "a1000000-0000-4000-8000-000000000002";
      const livekit = fakeLiveKit();
      livekit.active.set(`debate-${id}`, [
        {
          identity: "host",
          displayName: "Host",
          role: "spectator",
          sideIndex: null,
        },
        { identity: "ada", displayName: "Ada", role: "debater", sideIndex: 0 },
        {
          identity: "grace",
          displayName: "Grace",
          role: "debater",
          sideIndex: 1,
        },
      ]);
      const store = createMemoryPrivateLobbyStore([
        {
          id,
          topicId: id,
          name: "Can we leave safely?",
          side0: "Yes",
          side1: "No",
          visibility,
          state: "DEBATE_IN_PROGRESS",
          roundId,
          creatorIdentity: "host",
          codeHash: "code",
          createdAt: new Date(),
          expiresAt: null,
        },
      ]);
      const app = await testApp(livekit.gateway, store);
      await app.ready();
      const leave = (token: string) =>
        app.inject({
          method: "POST",
          url: `/api/topics/${id}/leave`,
          payload: { lobbyId: id, token },
        });
      expect((await leave("ada")).statusCode).toBe(200);
      expect((await store.findById(id))?.state).toBe("DEBATE_IN_PROGRESS");
      expect(livekit.active.get(`debate-${id}`)).toHaveLength(2);
      expect((await leave("grace")).statusCode).toBe(200);
      expect(await store.findById(id)).toBeUndefined();
      expect(livekit.active.get(`debate-${id}`)).toEqual([]);
      expect(
        livekit.broadcasts.some(
          (b) =>
            b.topic === "impromptu.lobby" &&
            JSON.parse(new TextDecoder().decode(b.data)).type ===
              "lobby-closed",
        ),
      ).toBe(true);
    });
  }

  it("recovers an orphaned public session on startup and invalidates its previous tokens", async () => {
    const id = "dream-cheating";
    const livekit = fakeLiveKit();
    livekit.active.set(`debate-${id}`, [
      {
        identity: "viewer",
        displayName: "Viewer",
        role: "spectator",
        sideIndex: null,
      },
    ]);
    const state = createMemoryPublicLobbyStateStore([
      {
        topicId: id,
        state: "DEBATE_IN_PROGRESS",
        hostIdentity: "gone",
        roundId: "a1000000-0000-4000-8000-000000000003",
      },
    ]);
    const app = await testApp(
      livekit.gateway,
      createMemoryPrivateLobbyStore(),
      { publicLobbyState: state },
    );
    await app.ready();
    expect((await state.find(id))?.state).toBe("EMPTY");
    expect((await state.find(id))?.sessionId).toBeTruthy();
    expect(livekit.active.get(`debate-${id}`)).toEqual([]);
    const topics = (
      await app.inject({ method: "GET", url: "/api/topics" })
    ).json();
    expect(topics.find((t: { id: string }) => t.id === id)).toMatchObject({
      state: "EMPTY",
      sideAvailability: [true, true],
    });
  });
});

describe.each(["starter", "private"] as const)(
  "late spectators in a %s lobby",
  (kind) => {
    it("admits a connected late spectator during voting and keeps debaters and absent identities excluded", async () => {
      const id =
        kind === "starter"
          ? "dream-cheating"
          : "c735c31a-7546-4f49-a0f4-e7036bfc8263";
      const roundId = "00000000-0000-4000-8000-000000000077";
      const voting = {
        roundId,
        endsAt: new Date(Date.now() + 30000).toISOString(),
        eligible: [],
        votes: {},
        debaters: { "0": "ada", "1": "grace" },
      };
      const privateStore = createMemoryPrivateLobbyStore(
        kind === "private"
          ? [
              {
                id,
                topicId: "dream-cheating",
                state: "VOTING",
                roundId,
                voting,
                creatorIdentity: "ada",
                codeHash: null,
                createdAt: new Date(),
                expiresAt: null,
              },
            ]
          : [],
      );
      const publicStore = createMemoryPublicLobbyStateStore(
        kind === "starter"
          ? [
              {
                topicId: id,
                state: "VOTING",
                hostIdentity: "ada",
                roundId,
                voting,
              },
            ]
          : [],
      );
      const livekit = fakeLiveKit();
      livekit.active.set(`debate-${id}`, [
        { identity: "ada", displayName: "Ada", role: "debater", sideIndex: 0 },
        {
          identity: "grace",
          displayName: "Grace",
          role: "debater",
          sideIndex: 1,
        },
        {
          identity: "late",
          displayName: "Late spectator",
          role: "spectator",
          sideIndex: null,
        },
      ]);
      const app = await testApp(livekit.gateway, privateStore, {
        publicLobbyState: publicStore,
      });
      const snapshot = await app.inject({
        method: "POST",
        url: "/api/topics/dream-cheating/participants",
        payload: { lobbyId: id, token: "late" },
      });
      expect(snapshot.statusCode).toBe(200);
      expect(snapshot.json().voteEligible).toBe(true);
      const vote = (identity: string, choice: "0" | "1" | null = "0") =>
        app.inject({
          method: "POST",
          url: "/api/topics/dream-cheating/vote",
          payload: { lobbyId: id, token: identity, roundId, choice },
        });
      expect((await vote("late")).statusCode).toBe(200);
      expect((await vote("late", "1")).json().voteCounts).toEqual([0, 1]);
      expect((await vote("late", null)).json().voteCounts).toEqual([0, 0]);
      expect((await vote("ada")).statusCode).toBe(409);
      expect((await vote("absent")).statusCode).toBe(409);
      // Even if a former debater's presence is now spectator-shaped, they cannot vote on their own round.
      livekit.active.get(`debate-${id}`)![0] = {
        identity: "ada",
        displayName: "Ada",
        role: "spectator",
        sideIndex: null,
      };
      expect((await vote("ada")).statusCode).toBe(409);
    });
  },
);
