import {
  createLobbyRecovery,
  type RecoveryLobby,
} from "../lobbies/recovery.js";
import { createDebaterReadiness } from "../lobbies/readiness.js";
import { createPublicRoomSessions } from "../lobbies/public-sessions.js";
import type { ChatMessage } from "./contract.js";
import {
  linkEmail,
  SendingLimits,
  type MailDelivery,
} from "../mail/delivery.js";
import {
  createHmac,
  timingSafeEqual,
  randomBytes,
  randomUUID,
} from "node:crypto";

import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import type { FastifyRequest } from "fastify";
import { UniqueConstraintViolationException } from "@mikro-orm/core";
import { z } from "zod";

import { topicContracts } from "./contract.js";
import { createTopicLobby, findPrivateLobbyByCode } from "../lobbies/codes.js";
import {
  DuplicateTopicNameError,
  type PrivateLobbyRecord,
  type PrivateLobbyStore,
} from "../lobbies/store.js";
import type {
  PublicLobbyState,
  PublicLobbyStateStore,
} from "../lobbies/public-state.js";
import type { ChatPolicy } from "../chat/policy.js";
import { topics, findTopic } from "./data.js";
import {
  createRoleAllocator,
  type DebateRole,
  type DebateSide,
  type LiveKitGateway,
} from "./livekit.js";
import { votingSummary, type Voting } from "../lobbies/voting.js";
import type {
  JoinResult,
  TopicCategory,
  LobbyTag,
  RoundPrompt,
} from "./contract.js";
import { DEFAULT_TURN_SECONDS } from "./turns.js";
import type { Avatar } from "../accounts/avatar.js";
import type { AccountStore } from "../accounts/store.js";
import { SESSION_COOKIE } from "../accounts/routes.js";
import type { DebateResultStore } from "../statistics/store.js";
import { generatePromptId, type TopicPromptStore } from "./prompt-store.js";

export type TopicRoutesOptions = {
  maintenance?: { active: boolean };
  registerDemoReset?: (reset: () => Promise<void>) => void;
  invitationSecret?: string;
  mail?: MailDelivery;
  publicOrigin?: string;
  accounts: AccountStore;
  debateResults: DebateResultStore;
  livekit: LiveKitGateway;
  privateLobbies: PrivateLobbyStore;
  publicLobbyState: PublicLobbyStateStore;
  livekitPublicUrl: string;
  tokenTtlSeconds: number;
  chatPolicy: ChatPolicy;
  prompts: TopicPromptStore;
  adminEmails?: string[];
};

const CHAT_DATA_TOPIC = "impromptu.chat";
const REACTION_DATA_TOPIC = "impromptu.reaction";
const REACTION_INTERVAL_MS = 1000;

type ResolvedTopic = {
  id: string;
  title: string;
  sides: [string, string];
  category?: TopicCategory;
  tags?: LobbyTag[];
  record?: PrivateLobbyRecord;
};

const unavailableMessages = {
  full: "Both debater positions are taken. You can still join as a spectator.",
  taken: "That side was just taken. Choose another side or spectate instead.",
} as const;

function makeJoinResult(input: {
  lobbyId: string;
  state: JoinResult["state"];
  topicId: string;
  topicTitle: string;
  sides: [string, string];
  participantIdentity: string;
  displayName: string;
  role: DebateRole;
  sideIndex: DebateSide | null;
  isCreator: boolean;
  hostIdentity: string | null;
  avatar?: Avatar | null;
  lobbyName?: string;
  visibility?: "public" | "private";
  joinCode?: string;
  livekitUrl: string;
  token: string;
}): JoinResult {
  return {
    ...input,
    voteEligible: input.role === "spectator",
  };
}

export const topicRoutes: FastifyPluginAsyncZod<TopicRoutesOptions> = async (
  app,
  options,
) => {
  const readiness = createDebaterReadiness();
  // Chat is ephemeral, like the LiveKit audience stream. Keep a bounded ownership
  // ledger for the most recent messages; never trust ownership from the client.
  const messages = new Map<string, { roomName: string; value: ChatMessage }>();
  const mutations = new Set<string>();
  const adminEmails = new Set(
    options.adminEmails?.map((email) => email.trim().toLowerCase()),
  );
  async function requireAdmin(request: FastifyRequest) {
    const token = request.cookies[SESSION_COOKIE];
    const account = token
      ? await options.accounts.findSessionAccount(token)
      : undefined;
    return account && adminEmails.has(account.email.toLowerCase());
  }
  app.get(
    topicContracts.prompts.path,
    { schema: { response: { 200: topicContracts.prompts.response } } },
    () => options.prompts.list(),
  );
  app.post(
    topicContracts.createPrompt.path,
    {
      schema: {
        body: topicContracts.createPrompt.body,
        response: {
          200: topicContracts.createPrompt.response,
          401: topicContracts.createPrompt.errors[401],
          403: topicContracts.createPrompt.errors[403],
        },
      },
    },
    async (request, reply) => {
      const token = request.cookies[SESSION_COOKIE];
      const account = token
        ? await options.accounts.findSessionAccount(token)
        : undefined;
      if (!account)
        return reply.code(401).send({ message: "Log in to continue." });
      if (!adminEmails.has(account.email.toLowerCase()))
        return reply
          .code(403)
          .send({ message: "Administrator access required." });
      const existingIds = new Set(
        (await options.prompts.list()).map((prompt) => prompt.id),
      );
      let id = generatePromptId(request.body.title, existingIds);
      let prompt = await options.prompts.create({ ...request.body, id });
      while (!prompt) {
        existingIds.add(id);
        id = generatePromptId(request.body.title, existingIds);
        prompt = await options.prompts.create({ ...request.body, id });
      }
      publishPublicChange();
      return prompt;
    },
  );
  app.patch(
    topicContracts.updatePrompt.path,
    {
      schema: {
        params: topicContracts.updatePrompt.params,
        body: topicContracts.updatePrompt.body,
        response: {
          200: topicContracts.updatePrompt.response,
          401: topicContracts.updatePrompt.errors[401],
          403: topicContracts.updatePrompt.errors[403],
          404: topicContracts.updatePrompt.errors[404],
        },
      },
    },
    async (request, reply) => {
      const token = request.cookies[SESSION_COOKIE];
      const account = token
        ? await options.accounts.findSessionAccount(token)
        : undefined;
      if (!account)
        return reply.code(401).send({ message: "Log in to continue." });
      if (!adminEmails.has(account.email.toLowerCase()))
        return reply
          .code(403)
          .send({ message: "Administrator access required." });
      const prompt = await options.prompts.update(
        request.params.promptId,
        request.body,
      );
      if (!prompt)
        return reply.code(404).send({ message: "Prompt not found." });
      publishPublicChange();
      return prompt;
    },
  );
  app.delete(
    topicContracts.deletePrompt.path,
    {
      schema: {
        params: topicContracts.deletePrompt.params,
        response: {
          200: topicContracts.deletePrompt.response,
          401: topicContracts.deletePrompt.errors[401],
          403: topicContracts.deletePrompt.errors[403],
          404: topicContracts.deletePrompt.errors[404],
        },
      },
    },
    async (request, reply) => {
      const token = request.cookies[SESSION_COOKIE];
      const account = token
        ? await options.accounts.findSessionAccount(token)
        : undefined;
      if (!account)
        return reply.code(401).send({ message: "Log in to continue." });
      if (!adminEmails.has(account.email.toLowerCase()))
        return reply
          .code(403)
          .send({ message: "Administrator access required." });
      if (!(await options.prompts.delete(request.params.promptId)))
        return reply.code(404).send({ message: "Prompt not found." });
      publishPublicChange();
      return { status: "ok" as const };
    },
  );
  const allocation = createRoleAllocator(
    options.livekit,
    options.tokenTtlSeconds,
    (id) => publicSessions.roomName(id),
  );
  const publicSessions = createPublicRoomSessions({
    state: options.publicLobbyState,
    isReusable: async (id) =>
      Boolean(await options.prompts.find(id)) ||
      Boolean(await options.publicLobbyState.find(id)),
    results: options.debateResults,
    livekit: options.livekit,
    onChange: publishPublicChange,
    onParticipants(lobby, participants) {
      recovery.observe(
        {
          id: lobby.topicId,
          publicLobby: true,
          state: lobby.state,
          roundId: lobby.roundId ?? null,
        },
        participants,
      );
    },
    async onReset(id, previousRoom) {
      const key = `true:${id}`;
      deadlineVersions.set(key, (deadlineVersions.get(key) ?? 0) + 1);
      clearTimeout(deadlines.get(key));
      deadlines.delete(`true:${id}`);
      readiness.clear(id);
      await allocation.reset(id);
      options.chatPolicy.clearRoom(previousRoom);
      for (const [messageId, message] of messages)
        if (message.roomName === previousRoom) messages.delete(messageId);
    },
  });
  const invitationSecret =
    options.invitationSecret ?? randomBytes(32).toString("hex");
  const invitationLimits = new SendingLimits();
  function signInvitation(id: string, expires: string) {
    return createHmac("sha256", invitationSecret)
      .update(`invitation:${id}:${expires}`)
      .digest("base64url");
  }
  function validInvitation(id: string, token?: string) {
    if (!token) return false;
    const [expires, signature] = token.split(".");
    if (
      !expires ||
      !signature ||
      !/^\d+$/.test(expires) ||
      Number(expires) <= Date.now()
    )
      return false;
    const expected = Buffer.from(signInvitation(id, expires));
    const supplied = Buffer.from(signature);
    return (
      supplied.length === expected.length && timingSafeEqual(supplied, expected)
    );
  }
  app.post(
    topicContracts.invitation.path,
    {
      errorHandler(error, _request, reply) {
        if (error.validation)
          return reply
            .code(400)
            .send({ message: "Check the email address and lobby session." });
        throw error;
      },
      schema: {
        params: topicContracts.invitation.params,
        body: topicContracts.invitation.body,
        response: {
          200: topicContracts.invitation.response,
          ...topicContracts.invitation.errors,
        },
      },
    },
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      const { lobbyId, token, email } = request.body;
      if (!topic || lobbyId !== topic.id)
        return reply.code(404).send({ message: "Lobby not found" });
      const identity = await options.livekit.verifyParticipantToken(
        token,
        await publicSessions.roomName(lobbyId),
      );
      if (!identity)
        return reply.code(401).send({ message: "Your room session expired." });
      const participants = await options.livekit.listParticipants(
        await publicSessions.roomName(lobbyId),
      );
      if (!participants.some((p) => p.identity === identity))
        return reply
          .code(403)
          .send({ message: "Join the lobby before sharing invitations." });
      const expires = String(Date.now() + 7 * 86400000);
      const url = `${options.publicOrigin ?? "http://localhost:5173"}/invite/${encodeURIComponent(lobbyId)}#invitation=${expires}.${signInvitation(lobbyId, expires)}`;
      if (email) {
        const host =
          topic.record?.creatorIdentity ??
          (await options.publicLobbyState.find(lobbyId))?.hostIdentity;
        if (identity !== host)
          return reply
            .code(403)
            .send({ message: "Only the host can send invitations by email." });
        if (
          !invitationLimits.allow(identity, 10, 3600000) ||
          !invitationLimits.allow(
            `recipient:${email.toLowerCase()}`,
            3,
            3600000,
          )
        )
          return reply
            .code(429)
            .send({ message: "Invitation limit reached. Try again later." });
        if (!options.mail)
          return reply.code(503).send({
            message: "Email is unavailable. Copy the invitation link instead.",
          });
        try {
          await options.mail.send(
            linkEmail(
              email,
              "Join the debate",
              `You are invited to debate: ${topic.title}. Choose an available position or spectate. No account is required.`,
              url,
            ),
          );
        } catch {
          return reply.code(503).send({
            message: "The invitation could not be submitted. Try again.",
          });
        }
      }
      return { url, sent: Boolean(email) };
    },
  );
  app.get(
    topicContracts.adminLobbies.path,
    {
      schema: {
        response: {
          200: topicContracts.adminLobbies.response,
          401: topicContracts.adminLobbies.errors[401],
          403: topicContracts.adminLobbies.errors[403],
        },
      },
    },
    async (request, reply) => {
      const token = request.cookies[SESSION_COOKIE];
      if (!(await requireAdmin(request)))
        return reply.code(token ? 403 : 401).send({
          message: token
            ? "Administrator access required."
            : "Log in to continue.",
        });
      const privateLobbies = await options.privateLobbies.listAll();
      const adminLobbies = await Promise.all(
        privateLobbies
          .filter((lobby) => !lobby.expiresAt || lobby.expiresAt > new Date())
          .map(async (lobby) => ({
            id: lobby.id,
            title: lobby.name ?? lobby.topicId,
            visibility: lobby.visibility ?? "private",
            state: lobby.state,
            participantCount: (
              await options.livekit.listParticipants(`debate-${lobby.id}`)
            ).length,
          })),
      );
      const prompts = new Map(
        (await options.prompts.list()).map((prompt) => [prompt.id, prompt]),
      );
      const publicLobbies = await Promise.all(
        (await options.publicLobbyState.list()).map(async (lobby) => ({
          id: lobby.topicId,
          title:
            lobby.currentPrompt?.title ??
            prompts.get(lobby.topicId)?.title ??
            lobby.topicId,
          visibility: "public" as const,
          state: lobby.state,
          participantCount: (
            await options.livekit.listParticipants(
              await publicSessions.roomName(lobby.topicId),
            )
          ).length,
        })),
      );
      return [...adminLobbies, ...publicLobbies].filter(
        (lobby) => lobby.participantCount > 0,
      );
    },
  );
  app.post(
    topicContracts.closeAdminLobby.path,
    {
      schema: {
        params: topicContracts.closeAdminLobby.params,
        response: {
          200: topicContracts.closeAdminLobby.response,
          401: topicContracts.closeAdminLobby.errors[401],
          403: topicContracts.closeAdminLobby.errors[403],
          404: topicContracts.closeAdminLobby.errors[404],
          503: topicContracts.closeAdminLobby.errors[503],
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(request.params.lobbyId, async () => {
        const token = request.cookies[SESSION_COOKIE];
        if (!(await requireAdmin(request)))
          return reply.code(token ? 403 : 401).send({
            message: token
              ? "Administrator access required."
              : "Log in to continue.",
          });
        const lobbyId = request.params.lobbyId;
        const privateLobby = await findLobby(lobbyId);
        const publicLobby = privateLobby
          ? undefined
          : await options.publicLobbyState.find(lobbyId);
        if (!privateLobby && !publicLobby)
          return reply.code(404).send({ message: "Lobby not found." });

        const roomName = await publicSessions.roomName(lobbyId);
        const participants = await options.livekit.listParticipants(roomName);
        if (participants.length > 0) {
          try {
            await options.livekit.broadcastData(
              roomName,
              new TextEncoder().encode(
                JSON.stringify({ type: "lobby-closed" }),
              ),
              "impromptu.lobby",
            );
          } catch (error) {
            request.log.error(
              { err: error, lobbyId },
              "Could not notify lobby",
            );
            return reply
              .code(503)
              .send({ message: "The lobby could not be closed. Try again." });
          }
        }
        await Promise.all(
          participants.map(async ({ identity }) => {
            await allocation.leave(lobbyId, identity);
            await options.livekit.removeParticipant(roomName, identity);
          }),
        );
        if (privateLobby) {
          await options.privateLobbies.delete(lobbyId);
          if (privateLobby.visibility === "public") publishPublicChange();
        } else {
          await publicSessions.close(lobbyId);
          publishPublicChange();
        }
        return { status: "ok" as const };
      }),
  );
  app.post(
    topicContracts.invitationPreview.path,
    {
      schema: {
        params: topicContracts.invitationPreview.params,
        body: topicContracts.invitationPreview.body,
        response: {
          200: topicContracts.invitationPreview.response,
          ...topicContracts.invitationPreview.errors,
        },
      },
    },
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic || !validInvitation(topic.id, request.body.invitation))
        return reply.code(404).send({
          message:
            "This invitation is invalid, expired, or its lobby has closed.",
        });
      const status = await allocation.status(topic.id);
      const state =
        topic.record?.state ??
        (await options.publicLobbyState.find(topic.id))?.state ??
        "WAITING";
      return {
        id: topic.id,
        lobbyId: topic.id,
        title: topic.title,
        sides: topic.sides,
        state,
        category: topic.category,
        ...status,
        sideAvailability: [
          status.sideAvailability[0] &&
            (state === "WAITING" || state === "EMPTY"),
          status.sideAvailability[1] &&
            (state === "WAITING" || state === "EMPTY"),
        ] satisfies [boolean, boolean],
      };
    },
  );
  /** Signed-in users join as their account; guests get a fresh identity. */
  async function newParticipant(request: FastifyRequest) {
    const sessionToken = request.cookies[SESSION_COOKIE];
    const account = sessionToken
      ? await options.accounts.findSessionAccount(sessionToken)
      : undefined;
    return {
      accountId: account?.id,
      identity: account?.id ?? randomUUID(),
      avatar: account?.avatar ?? null,
    };
  }
  function findLobby(id: string) {
    return z.uuid().safeParse(id).success
      ? options.privateLobbies.findById(id)
      : Promise.resolve(undefined);
  }
  function lobbyPrompt(
    lobby: PrivateLobbyRecord | PublicLobbyState | undefined,
    topic: ResolvedTopic,
  ): RoundPrompt {
    if (lobby?.currentPrompt) return lobby.currentPrompt;
    // Legacy private rooms inherit the original preset, never another public
    // room's edited prompt, even when their topic IDs refer to the same preset.
    const preset =
      lobby && "creatorIdentity" in lobby
        ? findTopic(lobby.topicId)
        : undefined;
    return {
      title: preset?.title ?? topic.title,
      sides: preset ? [preset.sides[0], preset.sides[1]] : topic.sides,
      category: preset?.category ?? topic.category ?? "Miscellaneous",
    };
  }
  async function resolveTopic(
    id: string,
    reopen = true,
  ): Promise<ResolvedTopic | undefined> {
    const refresh = reopen
      ? refreshPublicTopic
      : async (topic: ResolvedTopic) => topic;
    const starter = await options.prompts.find(id);
    const state = await options.publicLobbyState.find(id);
    const prompt = state?.currentPrompt ?? starter;
    if (prompt) {
      return refresh({
        id,
        title: prompt.title,
        sides: [prompt.sides[0], prompt.sides[1]],
        category: prompt.category,
        tags: topics.find((topic) => topic.id === id)?.tags,
      });
    }
    const record = await findLobby(id);
    if (
      record?.topicId !== id ||
      !record.name ||
      !record.side0 ||
      !record.side1 ||
      (record.expiresAt && record.expiresAt <= new Date())
    )
      return undefined;
    return refresh({
      id,
      title: record.name,
      sides: [record.side0, record.side1],
      category: record.category ?? "Miscellaneous",
      tags: record.tags ?? [],
      record,
      ...record.currentPrompt,
    });
  }
  async function refreshPublicTopic(
    topic: ResolvedTopic,
  ): Promise<ResolvedTopic> {
    if (!topic.record || topic.record.visibility !== "public") return topic;
    const lobby = topic.record
      ? await findLobby(topic.id)
      : await options.publicLobbyState.find(topic.id);
    if (!lobby) return topic;
    if ("id" in lobby) topic = { ...topic, record: lobby };
    if (
      ("visibility" in lobby && lobby.visibility !== "public") ||
      lobby.state !== "ENDED"
    )
      return topic;
    if (
      (
        await options.livekit.listParticipants(
          await publicSessions.roomName(topic.id),
        )
      ).length !== 0
    )
      return topic;
    const store = topic.record
      ? options.privateLobbies
      : options.publicLobbyState;
    // Preserve the last results until a new round starts.
    if (
      !(await store.updateState(
        topic.id,
        "ENDED",
        "WAITING",
        null,
        undefined,
        undefined,
        lobby.roundId ?? null,
      ))
    ) {
      const latest = topic.record ? await findLobby(topic.id) : undefined;
      return latest ? { ...topic, record: latest } : topic;
    }
    publishPublicChange();
    try {
      await options.livekit.updateRoomMetadata(
        await publicSessions.roomName(topic.id),
        "WAITING",
      );
    } catch (err) {
      app.log.error(
        { err, lobbyId: topic.id },
        "Could not broadcast reopened lobby",
      );
    }
    return topic.record
      ? {
          ...topic,
          record: { ...topic.record, state: "WAITING", roundEndsAt: null },
        }
      : topic;
  }
  async function publicTopics(): Promise<ResolvedTopic[]> {
    const startedPrompts = await options.publicLobbyState.list();
    const order = new Map<string, number>(
      topics.map((topic, index) => [topic.id, index]),
    );
    startedPrompts.sort(
      (a, b) =>
        (order.get(a.topicId) ?? topics.length) -
          (order.get(b.topicId) ?? topics.length) ||
        a.topicId.localeCompare(b.topicId),
    );
    const created = await options.privateLobbies.listPublic();
    const resolved = await Promise.all([
      ...startedPrompts.map((lobby) => resolveTopic(lobby.topicId)),
      ...created
        .filter((record) => record.topicId === record.id)
        .map((record) => resolveTopic(record.id)),
    ]);
    return resolved.filter(
      (topic): topic is ResolvedTopic => topic !== undefined,
    );
  }
  const publicListeners = new Set<import("node:http").ServerResponse>();
  let publicRevision = 0;
  function publishPublicChange() {
    publicRevision += 1;
    for (const response of publicListeners) {
      response.write(`event: changed\ndata: ${publicRevision}\n\n`);
    }
  }
  const countRefresh = setInterval(() => {
    if (publicListeners.size > 0) publishPublicChange();
  }, 3000);
  countRefresh.unref();
  app.addHook("onClose", async () => {
    clearInterval(countRefresh);
    for (const response of publicListeners) response.end();
    publicListeners.clear();
  });

  app.get(topicContracts.publicLobbyEvents.path, async (_request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "content-type": "text/event-stream; charset=utf-8",
    });
    reply.raw.write(`event: changed\ndata: ${publicRevision}\n\n`);
    publicListeners.add(reply.raw);
    reply.raw.on("close", () => publicListeners.delete(reply.raw));
  });

  app.get(
    topicContracts.publicLobbies.path,
    { schema: { response: { 200: topicContracts.publicLobbies.response } } },
    async () => {
      return Promise.all(
        (await publicTopics()).map(async (topic) => {
          const status = await allocation.status(topic.id);
          const state =
            topic.record?.state ??
            (await options.publicLobbyState.find(topic.id))?.state ??
            "WAITING";
          return {
            lobbyId: topic.id,
            topicId: topic.id,
            name: topic.title,
            topicTitle: topic.title,
            sides: [topic.sides[0], topic.sides[1]] as [string, string],
            category: topic.category ?? "Miscellaneous",
            state,
            tags: topic.tags ?? [],
            debaterCount: status.debaterCount,
            spectatorCount: status.spectatorCount,
            sideAvailability: [
              (state === "WAITING" || state === "EMPTY") &&
                status.sideAvailability[0],
              (state === "WAITING" || state === "EMPTY") &&
                status.sideAvailability[1],
            ] as [boolean, boolean],
          };
        }),
      );
    },
  );

  async function publishDebateStarted(lobbyId: string) {
    try {
      await options.livekit.updateRoomMetadata(
        await publicSessions.roomName(lobbyId),
        "DEBATE_IN_PROGRESS",
      );
      return true;
    } catch (cause) {
      app.log.error(
        { err: cause, lobbyId },
        "Could not broadcast the debate start to lobby participants",
      );
      return false;
    }
  }

  async function finishRound(
    lobbyId: string,
    publicLobby: boolean,
    expectedRoundId: string | null,
  ) {
    return publicSessions.run(lobbyId, async () => {
      if (
        publicLobby &&
        !(
          await options.livekit.listParticipants(
            await publicSessions.roomName(lobbyId),
          )
        ).length
      )
        return false;
      const store = publicLobby
        ? options.publicLobbyState
        : options.privateLobbies;
      const participants = await options.livekit.listParticipants(
        await publicSessions.roomName(lobbyId),
      );
      const current = publicLobby
        ? await options.publicLobbyState.find(lobbyId)
        : await findLobby(lobbyId);
      if (
        !current ||
        current.state !== "DEBATE_IN_PROGRESS" ||
        (current.roundId ?? null) !== expectedRoundId
      )
        return false;
      const topic = await resolveTopic(
        "creatorIdentity" in current ? current.topicId : lobbyId,
      );
      if (!topic) return false;
      const votingEndsAt = Date.now() + 30_000;
      const updated = await store.updateState(
        lobbyId,
        "DEBATE_IN_PROGRESS",
        "VOTING",
        undefined,
        {
          roundId: current.roundId ?? randomUUID(),
          prompt: lobbyPrompt(current, topic),
          endsAt: new Date(votingEndsAt).toISOString(),
          eligible: participants
            .filter((p) => p.role === "spectator")
            .map((p) => p.identity),
          votes: {},
          debaterNames: Object.fromEntries(
            participants
              .filter((p) => p.role === "debater" && p.sideIndex !== null)
              .map((p) => [String(p.sideIndex), p.displayName]),
          ),
          debaters: Object.fromEntries(
            participants
              .filter(
                (participant) =>
                  participant.role === "debater" &&
                  participant.sideIndex !== null,
              )
              .map((participant) => [
                String(participant.sideIndex),
                participant.identity,
              ]),
          ),
        },
        undefined,
        expectedRoundId,
        null,
      );
      if (!updated) return false;
      scheduleDeadline(lobbyId, publicLobby, "VOTING", votingEndsAt);
      publishPublicChange();
      try {
        await options.livekit.updateRoomMetadata(
          await publicSessions.roomName(lobbyId),
          "VOTING",
        );
      } catch (cause) {
        app.log.error(
          { err: cause, lobbyId },
          "Could not broadcast voting phase",
        );
      }
      return true;
    });
  }

  async function finalizeVoting(
    lobbyId: string,
    publicLobby: boolean,
    voting: NonNullable<PrivateLobbyRecord["voting"]>,
  ) {
    return publicSessions.run(lobbyId, async () => {
      if (
        publicLobby &&
        !(
          await options.livekit.listParticipants(
            await publicSessions.roomName(lobbyId),
          )
        ).length
      )
        return false;
      const store = publicLobby
        ? options.publicLobbyState
        : options.privateLobbies;
      const current = publicLobby
        ? await options.publicLobbyState.find(lobbyId)
        : await findLobby(lobbyId);
      if (
        !current ||
        current.state !== "VOTING" ||
        current.voting?.roundId !== voting.roundId ||
        Date.now() < Date.parse(voting.endsAt)
      )
        return false;
      const resolved = voting.prompt
        ? undefined
        : await resolveTopic(
            "creatorIdentity" in current ? current.topicId : lobbyId,
          );
      const topic =
        voting.prompt ?? (resolved && lobbyPrompt(current, resolved));
      if (!topic) return false;
      const { voteCounts, results } = votingSummary(voting);
      if (!results) return false;
      // Summary and account statistics commit together. If the phase update fails,
      // the timer can safely retry this idempotent write after a restart.
      await options.debateResults.completeRound({
        lobbyId,
        roundId: voting.roundId ?? lobbyId,
        prompt: topic.title,
        sides: topic.sides,
        completedAt: new Date(voting.endsAt).toISOString(),
        debaters: [
          {
            identity: voting.debaters?.["0"] ?? null,
            name: results.debaters[0].name,
            votes: voteCounts[0],
          },
          {
            identity: voting.debaters?.["1"] ?? null,
            name: results.debaters[1].name,
            votes: voteCounts[1],
          },
        ],
        winningSide: results.winningSide,
      });
      if (
        !(await store.updateState(
          lobbyId,
          "VOTING",
          "ENDED",
          undefined,
          undefined,
          undefined,
          current.roundId ?? null,
        ))
      )
        return false;
      publishPublicChange();
      try {
        await options.livekit.updateRoomMetadata(
          await publicSessions.roomName(lobbyId),
          "ENDED",
        );
      } catch (cause) {
        app.log.error(
          { err: cause, lobbyId },
          "Could not broadcast the completed debate",
        );
      }
      return true;
    });
  }
  const deadlines = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingDeadlines = new Set<Promise<void>>();
  const deadlineVersions = new Map<string, number>();
  let closing = false;

  function scheduleDeadline(
    lobbyId: string,
    publicLobby: boolean,
    phase: "DEBATE_IN_PROGRESS" | "VOTING",
    deadline: number,
  ) {
    const key = `${publicLobby}:${lobbyId}`;
    const version = deadlineVersions.get(key) ?? 0;
    function reschedule(next: number) {
      if (version === (deadlineVersions.get(key) ?? 0))
        scheduleDeadline(lobbyId, publicLobby, phase, next);
    }
    clearTimeout(deadlines.get(key));
    if (closing || options.maintenance?.active) return;
    const timer = setTimeout(
      () => {
        if (
          options.maintenance?.active ||
          deadlines.get(key) !== timer ||
          version !== (deadlineVersions.get(key) ?? 0)
        )
          return;
        deadlines.delete(key);
        const task = (async () => {
          const lobby = publicLobby
            ? await options.publicLobbyState.find(lobbyId)
            : await options.privateLobbies.findById(lobbyId);
          if (!lobby || lobby.state !== phase) return;
          const savedDeadline =
            phase === "VOTING"
              ? lobby.voting && Date.parse(lobby.voting.endsAt)
              : lobby.roundEndsAt?.getTime();
          if (savedDeadline == null) return;
          if (savedDeadline > Date.now()) {
            reschedule(savedDeadline);
          } else if (phase === "DEBATE_IN_PROGRESS") {
            if (
              !(await finishRound(lobbyId, publicLobby, lobby.roundId ?? null))
            ) {
              reschedule(Date.now() + 5000);
            }
          } else if (lobby.voting) {
            if (!(await finalizeVoting(lobbyId, publicLobby, lobby.voting))) {
              reschedule(Date.now() + 5000);
            }
          }
        })()
          .catch((err: unknown) => {
            app.log.error(
              { err, lobbyId },
              "Could not process lobby deadline; retrying",
            );
            reschedule(Date.now() + 5000);
          })
          .finally(() => {
            pendingDeadlines.delete(task);
          });
        pendingDeadlines.add(task);
      },
      Math.min(2_147_483_647, Math.max(1, deadline - Date.now())),
    );
    timer.unref();
    deadlines.set(key, timer);
  }

  // Recover future and overdue work once on startup, including after a crash.
  app.addHook("onReady", async () => {
    const latest = new Date("9999-12-31T23:59:59.999Z");
    for (const lobby of await options.privateLobbies.dueRounds(latest))
      scheduleDeadline(
        lobby.id,
        false,
        "DEBATE_IN_PROGRESS",
        lobby.roundEndsAt!.getTime(),
      );
    for (const lobby of await options.publicLobbyState.dueRounds(latest))
      scheduleDeadline(
        lobby.topicId,
        true,
        "DEBATE_IN_PROGRESS",
        lobby.roundEndsAt!.getTime(),
      );
    for (const lobby of await options.privateLobbies.dueVotes(latest))
      if (lobby.voting)
        scheduleDeadline(
          lobby.id,
          false,
          "VOTING",
          Date.parse(lobby.voting.endsAt),
        );
    for (const lobby of await options.publicLobbyState.dueVotes(latest))
      if (lobby.voting)
        scheduleDeadline(
          lobby.topicId,
          true,
          "VOTING",
          Date.parse(lobby.voting.endsAt),
        );
  });
  app.addHook("onClose", async () => {
    closing = true;
    for (const timer of deadlines.values()) clearTimeout(timer);
    deadlines.clear();
    await Promise.all(pendingDeadlines);
  });

  function recoveryLobby(
    id: string,
    publicLobby: boolean,
    lobby: PublicLobbyState | PrivateLobbyRecord,
  ): RecoveryLobby {
    return {
      id,
      publicLobby,
      state: lobby.state,
      roundId: lobby.roundId ?? null,
    };
  }
  async function closeAbandonedLobby(expected: RecoveryLobby) {
    const { id, publicLobby } = expected;
    const current = publicLobby
      ? await options.publicLobbyState.find(id)
      : await options.privateLobbies.findById(id);
    if (
      !current ||
      current.state !== "DEBATE_IN_PROGRESS" ||
      (current.roundId ?? null) !== expected.roundId
    )
      return;
    const roomName = await publicSessions.roomName(id);
    const participants = await options.livekit.listParticipants(roomName);
    if (participants.some((p) => p.role === "debater")) return;
    if (participants.length)
      await options.livekit.broadcastData(
        roomName,
        new TextEncoder().encode(JSON.stringify({ type: "lobby-closed" })),
        "impromptu.lobby",
      );
    for (const participant of participants) {
      await allocation.leave(id, participant.identity);
      await options.livekit.removeParticipant(roomName, participant.identity);
    }
    const key = `${publicLobby}:${id}`;
    deadlineVersions.set(key, (deadlineVersions.get(key) ?? 0) + 1);
    clearTimeout(deadlines.get(key));
    deadlines.delete(key);
    readiness.clear(id);
    if (publicLobby) await publicSessions.close(id);
    else await options.privateLobbies.delete(id);
    options.chatPolicy.clearRoom(roomName);
    publishPublicChange();
  }
  const recovery = createLobbyRecovery({
    closeLobby: (lobby) =>
      publicSessions.run(lobby.id, () => closeAbandonedLobby(lobby)),
    onError: (err) => app.log.error({ err }, "Could not close abandoned lobby"),
  });
  app.addHook("onReady", async () => {
    for (const lobby of await options.privateLobbies.listAll()) {
      if (lobby.state !== "DEBATE_IN_PROGRESS") continue;
      recovery.observe(
        recoveryLobby(lobby.id, false, lobby),
        await options.livekit.listParticipants(
          await publicSessions.roomName(lobby.id),
        ),
      );
    }
  });
  app.addHook("onClose", () => recovery.close());

  let emptyCheck: Promise<void> | undefined;
  let emptyInterval: ReturnType<typeof setInterval> | undefined;
  function checkEmptyRooms() {
    if (!emptyCheck) {
      emptyCheck = publicSessions
        .reconcile()
        .catch((err: unknown) => {
          app.log.error({ err }, "Could not reconcile empty built-in rooms");
        })
        .finally(() => {
          emptyCheck = undefined;
        });
    }
    return emptyCheck;
  }
  app.addHook("onReady", async () => {
    await checkEmptyRooms();
    await recovery.idle();
    emptyInterval = setInterval(() => {
      if (!options.maintenance?.active) void checkEmptyRooms();
    }, 1000);
    emptyInterval.unref();
  });
  app.addHook("onClose", async () => {
    clearInterval(emptyInterval);
    await emptyCheck;
  });

  // Call only under the lobby lock after verifying connected spectator presence.
  async function includeVotingSpectator(
    lobbyId: string,
    publicLobby: boolean,
    identity: string,
  ): Promise<Voting | null | undefined> {
    const store = publicLobby
      ? options.publicLobbyState
      : options.privateLobbies;
    const lobby = publicLobby
      ? await options.publicLobbyState.find(lobbyId)
      : await findLobby(lobbyId);
    const voting = lobby?.voting;
    if (
      !lobby ||
      lobby.state !== "VOTING" ||
      !voting ||
      Date.now() >= Date.parse(voting.endsAt) ||
      Object.values(voting.debaters ?? {}).includes(identity) ||
      voting.eligible.includes(identity)
    )
      return voting;
    const updated = { ...voting, eligible: [...voting.eligible, identity] };
    const saved = await store.updateState(
      lobbyId,
      "VOTING",
      "VOTING",
      undefined,
      updated,
      undefined,
      lobby.roundId ?? null,
    );
    return saved ? updated : voting;
  }

  app.post(
    topicContracts.submitVote.path,
    {
      schema: {
        params: topicContracts.submitVote.params,
        body: topicContracts.submitVote.body,
        response: {
          200: topicContracts.submitVote.response,
          ...topicContracts.submitVote.errors,
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(request.body.lobbyId, async () => {
        const topic = await resolveTopic(request.params.topicId);
        if (!topic) return reply.code(404).send({ message: "Topic not found" });
        const { lobbyId, token, roundId, choice } = request.body;
        const identity = await options.livekit.verifyParticipantToken(
          token,
          await publicSessions.roomName(lobbyId),
        );
        if (!identity)
          return reply
            .code(401)
            .send({ message: "Your room session expired. Rejoin the lobby." });
        const publicLobby = !topic.record && lobbyId === topic.id;
        const store = publicLobby
          ? options.publicLobbyState
          : options.privateLobbies;
        const lobby = publicLobby
          ? await options.publicLobbyState.find(lobbyId)
          : await findLobby(lobbyId);
        if (
          !lobby ||
          ("topicId" in lobby && !publicLobby && lobby.topicId !== topic.id) ||
          ("expiresAt" in lobby &&
            lobby.expiresAt &&
            lobby.expiresAt <= new Date())
        )
          return reply.code(404).send({ message: "Lobby not found" });
        if (!lobby.voting?.eligible.includes(identity)) {
          const participants = await options.livekit.listParticipants(
            await publicSessions.roomName(lobbyId),
          );
          if (
            participants.some(
              (participant) =>
                participant.identity === identity &&
                participant.role === "spectator",
            )
          ) {
            await includeVotingSpectator(lobbyId, publicLobby, identity);
          }
        }
        if (!(await store.submitVote(lobbyId, identity, roundId, choice)))
          return reply.code(409).send({
            message:
              "Voting is closed or you are not eligible to vote this round.",
          });
        const current = publicLobby
          ? await options.publicLobbyState.find(lobbyId)
          : await findLobby(lobbyId);
        return votingSummary(current?.voting, identity);
      }),
  );

  function readinessContext(
    lobby: { state: string; roundId?: string | null; currentPrompt?: unknown },
    room: string,
  ) {
    return JSON.stringify([
      room,
      lobby.state,
      lobby.roundId ?? null,
      lobby.currentPrompt,
    ]);
  }

  app.post(
    topicContracts.setReadiness.path,
    {
      schema: {
        params: topicContracts.setReadiness.params,
        body: topicContracts.setReadiness.body,
        response: {
          200: topicContracts.setReadiness.response,
          ...topicContracts.setReadiness.errors,
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(request.body.lobbyId, async () => {
        const topic = await resolveTopic(request.params.topicId, false);
        const { lobbyId, token, roundId, version, ready } = request.body;
        if (!topic) return reply.code(404).send({ message: "Topic not found" });
        const room = await publicSessions.roomName(lobbyId);
        const identity = await options.livekit.verifyParticipantToken(
          token,
          room,
        );
        if (!identity)
          return reply
            .code(401)
            .send({ message: "Your room session expired. Rejoin the lobby." });
        const lobby =
          !topic.record && lobbyId === topic.id
            ? await options.publicLobbyState.find(lobbyId)
            : await findLobby(lobbyId);
        if (
          !lobby ||
          ("creatorIdentity" in lobby &&
            (lobby.topicId !== topic.id ||
              (topic.record && lobbyId !== topic.id) ||
              (lobby.expiresAt && lobby.expiresAt <= new Date())))
        )
          return reply.code(404).send({ message: "Lobby not found" });
        if (lobby.state !== "WAITING" || (lobby.roundId ?? null) !== roundId)
          return reply.code(409).send({
            message: "Readiness can only change for the current waiting round.",
          });
        try {
          const participants = await options.livekit.listParticipants(room);
          const participant = participants.find((p) => p.identity === identity);
          if (participant?.role !== "debater" || participant.sideIndex === null)
            return reply.code(403).send({
              message:
                "Only a connected debater can change their own readiness.",
            });
          readiness.snapshot(
            lobbyId,
            readinessContext(lobby, room),
            roundId,
            participants,
          );
          const status = readiness.set(lobbyId, version, identity, ready);
          if (!status)
            return reply.code(409).send({
              message:
                "The topic or debaters changed. Check the lobby and confirm readiness again.",
            });
          await options.livekit.broadcastData(
            room,
            new TextEncoder().encode("{}"),
            "impromptu.readiness",
          );
          return status;
        } catch (err) {
          app.log.error({ err, lobbyId }, "Could not share debater readiness");
          return reply.code(503).send({
            message:
              "Readiness could not be shared. Retry to confirm your status.",
          });
        }
      }),
  );

  app.post(
    topicContracts.changePrompt.path,
    {
      schema: {
        params: topicContracts.changePrompt.params,
        body: topicContracts.changePrompt.body,
        response: {
          200: topicContracts.changePrompt.response,
          ...topicContracts.changePrompt.errors,
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(request.body.lobbyId, async () => {
        const topic = await resolveTopic(request.params.topicId, false);
        if (!topic) return reply.code(404).send({ message: "Topic not found" });
        const { lobbyId, token, roundId, prompt } = request.body;
        const identity = await options.livekit.verifyParticipantToken(
          token,
          await publicSessions.roomName(lobbyId),
        );
        if (!identity)
          return reply
            .code(401)
            .send({ message: "Your room session expired. Rejoin the lobby." });
        const publicLobby = !topic.record && lobbyId === topic.id;
        const lobby = publicLobby
          ? await options.publicLobbyState.find(lobbyId)
          : await findLobby(lobbyId);
        if (
          !lobby ||
          ("creatorIdentity" in lobby &&
            (lobby.topicId !== topic.id ||
              (topic.record && lobbyId !== topic.id) ||
              (lobby.expiresAt && lobby.expiresAt <= new Date())))
        )
          return reply.code(404).send({ message: "Lobby not found" });
        const host =
          "creatorIdentity" in lobby
            ? lobby.creatorIdentity
            : lobby.hostIdentity;
        if (identity !== host)
          return reply
            .code(403)
            .send({ message: "Only the lobby host can change the prompt." });
        const store = publicLobby
          ? options.publicLobbyState
          : options.privateLobbies;
        if (!(await store.updatePrompt(lobbyId, roundId, identity, prompt))) {
          return reply.code(409).send({
            message:
              "Prompts can only change while waiting for this round. Refresh the lobby and try again.",
          });
        }
        if (JSON.stringify(lobby.currentPrompt) !== JSON.stringify(prompt))
          readiness.clear(lobbyId);
        if (
          publicLobby ||
          ("visibility" in lobby && lobby.visibility === "public")
        )
          publishPublicChange();
        try {
          await options.livekit.updateRoomMetadata(
            await publicSessions.roomName(lobbyId),
            "WAITING",
          );
        } catch (err) {
          app.log.error({ err, lobbyId }, "Could not broadcast the new prompt");
          return reply.code(503).send({
            message:
              "The prompt was saved, but its update could not be shared. Retry saving the prompt.",
          });
        }
        return prompt;
      }),
  );

  app.post(
    topicContracts.prepareNextRound.path,
    {
      schema: {
        params: topicContracts.prepareNextRound.params,
        body: topicContracts.prepareNextRound.body,
        response: {
          200: topicContracts.prepareNextRound.response,
          ...topicContracts.prepareNextRound.errors,
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(request.body.lobbyId, async () => {
        // Preparation must not trigger the public lobby's empty-room reopening path.
        const topic = await resolveTopic(request.params.topicId, false);
        if (!topic) return reply.code(404).send({ message: "Topic not found" });
        const { lobbyId, token, roundId } = request.body;
        const identity = await options.livekit.verifyParticipantToken(
          token,
          await publicSessions.roomName(lobbyId),
        );
        if (!identity)
          return reply
            .code(401)
            .send({ message: "Your room session expired. Rejoin the lobby." });
        const publicLobby = !topic.record && lobbyId === topic.id;
        const read = () =>
          publicLobby
            ? options.publicLobbyState.find(lobbyId)
            : findLobby(lobbyId);
        const lobby = await read();
        if (
          !lobby ||
          ("creatorIdentity" in lobby &&
            (lobby.topicId !== topic.id ||
              (topic.record && lobbyId !== topic.id) ||
              (lobby.expiresAt && lobby.expiresAt <= new Date())))
        )
          return reply.code(404).send({ message: "Lobby not found" });
        const host =
          "creatorIdentity" in lobby
            ? lobby.creatorIdentity
            : lobby.hostIdentity;
        if (identity !== host)
          return reply.code(403).send({
            message: "Only the lobby host can prepare the next round.",
          });
        if (
          lobby.roundId !== roundId ||
          (lobby.state !== "ENDED" && lobby.state !== "WAITING")
        )
          return reply.code(409).send({
            message:
              "This round is not ready for preparation. Refresh the lobby and try again.",
          });
        const history = await options.debateResults.roundsFor(lobbyId);
        if (!history.some((round) => round.roundId === roundId))
          return reply.code(409).send({
            message:
              "Results must be finalized before preparing the next round.",
          });
        const store = publicLobby
          ? options.publicLobbyState
          : options.privateLobbies;
        if (lobby.state === "ENDED") {
          const updated = await store.updateState(
            lobbyId,
            "ENDED",
            "WAITING",
            null,
            null,
            undefined,
            roundId,
            null,
          );
          if (!updated) {
            const latest = await read();
            if (latest?.state !== "WAITING" || latest.roundId !== roundId)
              return reply.code(409).send({
                message: "The lobby changed. Refresh it and try again.",
              });
          }
          readiness.clear(lobbyId);
          publishPublicChange();
        }
        const prepared = await read();
        if (prepared?.state !== "WAITING" || prepared.roundId !== roundId)
          return reply
            .code(409)
            .send({ message: "The lobby changed. Refresh it and try again." });
        try {
          await options.livekit.updateRoomMetadata(
            await publicSessions.roomName(lobbyId),
            "WAITING",
          );
        } catch (err) {
          app.log.error(
            { err, lobbyId },
            "Could not broadcast next-round preparation",
          );
          return reply.code(503).send({
            message:
              "The lobby is waiting, but its status could not be shared with everyone. Retry preparation.",
          });
        }
        return { state: "WAITING" as const, roundId };
      }),
  );

  app.post(
    topicContracts.endRound.path,
    {
      schema: {
        params: topicContracts.endRound.params,
        body: topicContracts.endRound.body,
        response: {
          200: topicContracts.endRound.response,
          ...topicContracts.endRound.errors,
        },
      },
    },
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic) return reply.code(404).send({ message: "Topic not found" });
      const { lobbyId, token } = request.body;
      const identity = await options.livekit.verifyParticipantToken(
        token,
        await publicSessions.roomName(lobbyId),
      );
      if (!identity)
        return reply
          .code(401)
          .send({ message: "Your room session expired. Rejoin the lobby." });
      const publicLobby = !topic.record && lobbyId === topic.id;
      const lobby = publicLobby
        ? await options.publicLobbyState.find(topic.id)
        : await findLobby(lobbyId);
      if (
        !lobby ||
        ("creatorIdentity" in lobby &&
          (lobby.topicId !== topic.id ||
            (lobby.expiresAt && lobby.expiresAt <= new Date())))
      )
        return reply.code(404).send({ message: "Lobby not found" });
      const creator =
        "creatorIdentity" in lobby ? lobby.creatorIdentity : lobby.hostIdentity;
      if (identity !== creator)
        return reply
          .code(403)
          .send({ message: "Only the lobby creator can end the round." });
      if (
        (lobby.roundId ?? null) !== request.body.roundId ||
        lobby.roundEndsAt ||
        lobby.state !== "DEBATE_IN_PROGRESS"
      )
        return reply
          .code(409)
          .send({ message: "This round cannot be ended manually." });
      if (!(await finishRound(lobbyId, publicLobby, request.body.roundId)))
        return reply
          .code(409)
          .send({ message: "This round has already ended." });
      return { state: "VOTING" as const };
    },
  );

  app.post(
    topicContracts.startDebate.path,
    {
      schema: {
        params: topicContracts.startDebate.params,
        body: topicContracts.startDebate.body,
        response: {
          200: topicContracts.startDebate.response,
          401: topicContracts.startDebate.errors[401],
          403: topicContracts.startDebate.errors[403],
          404: topicContracts.startDebate.errors[404],
          409: topicContracts.startDebate.errors[409],
          503: topicContracts.startDebate.errors[503],
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(request.body.lobbyId, async () => {
        const topic = await resolveTopic(request.params.topicId, false);
        if (!topic) {
          return reply.code(404).send({ message: "Topic not found" });
        }

        const { lobbyId, token } = request.body;
        const identity = await options.livekit.verifyParticipantToken(
          token,
          await publicSessions.roomName(lobbyId),
        );
        if (!identity) {
          return reply.code(401).send({
            message: "Your room session expired. Rejoin the lobby.",
          });
        }

        const isPublicLobby = !topic.record && lobbyId === topic.id;
        let hostIdentity: string | null;
        let state: JoinResult["state"];
        let currentRoundId: string | null;
        if (isPublicLobby) {
          const lobby = await options.publicLobbyState.find(topic.id);
          if (!lobby) {
            return reply.code(403).send({
              message: "Only the public lobby host can start the debate.",
            });
          }
          hostIdentity = lobby.hostIdentity;
          state = lobby.state;
          currentRoundId = lobby.roundId ?? null;
        } else {
          const lobby = await findLobby(lobbyId);
          if (
            !lobby ||
            lobby.topicId !== topic.id ||
            (lobby.expiresAt && lobby.expiresAt <= new Date())
          ) {
            return reply.code(404).send({ message: "Lobby not found" });
          }
          hostIdentity = lobby.creatorIdentity;
          state = lobby.state;
          currentRoundId = lobby.roundId ?? null;
        }

        if (identity !== hostIdentity) {
          return reply.code(403).send({
            message: isPublicLobby
              ? "Only the public lobby host can start the debate."
              : "Only the private lobby creator can start the debate.",
          });
        }

        const previousRoundId =
          (await options.debateResults.roundsFor(lobbyId)).at(-1)?.roundId ??
          null;
        if (
          request.body.roundId !==
          (state === "DEBATE_IN_PROGRESS" ? previousRoundId : currentRoundId)
        ) {
          return reply.code(409).send({
            message:
              "This start request targets a previous round. Refresh the lobby and try again.",
          });
        }
        if (state === "DEBATE_IN_PROGRESS") {
          if (!(await publishDebateStarted(lobbyId))) {
            return reply.code(503).send({
              message:
                "The debate started, but its status could not be shared with everyone. Please retry.",
            });
          }
          return { state };
        }
        if (state !== "WAITING") {
          return reply.code(409).send({
            message: "This lobby can no longer be started.",
          });
        }

        const participants = await options.livekit.listParticipants(
          await publicSessions.roomName(lobbyId),
        );
        const debaterSides = new Set(
          participants
            .filter(
              (participant) =>
                participant.role === "debater" &&
                participant.sideIndex !== null,
            )
            .map((participant) => participant.sideIndex),
        );
        if (
          !participants.some(
            (participant) => participant.identity === identity,
          ) ||
          debaterSides.size !== 2 ||
          !debaterSides.has(0) ||
          !debaterSides.has(1)
        ) {
          return reply.code(409).send({
            message: "Both debater positions must be filled to start.",
          });
        }

        const waitingLobby = isPublicLobby
          ? await options.publicLobbyState.find(lobbyId)
          : await findLobby(lobbyId);
        const ready = readiness.snapshot(
          lobbyId,
          readinessContext(
            waitingLobby!,
            await publicSessions.roomName(lobbyId),
          ),
          currentRoundId,
          participants,
        );
        if (
          ready.debaters.length !== 2 ||
          !ready.debaters.every((p) => p.ready)
        )
          return reply.code(409).send({
            message: "Both debaters must be ready before starting the round.",
          });

        const startedAt = new Date();
        const turns = {
          startedAt: startedAt.toISOString(),
          turnSeconds: request.body.turnSeconds ?? DEFAULT_TURN_SECONDS,
        };
        const roundEndsAt = request.body.durationSeconds
          ? new Date(startedAt.getTime() + request.body.durationSeconds * 1000)
          : null;
        const updated = isPublicLobby
          ? await options.publicLobbyState.updateState(
              topic.id,
              "WAITING",
              "DEBATE_IN_PROGRESS",
              roundEndsAt,
              null,
              randomUUID(),
              currentRoundId,
              turns,
            )
          : await options.privateLobbies.updateState(
              lobbyId,
              "WAITING",
              "DEBATE_IN_PROGRESS",
              roundEndsAt,
              null,
              randomUUID(),
              currentRoundId,
              turns,
            );
        if (!updated) {
          const latest = isPublicLobby
            ? await options.publicLobbyState.find(topic.id)
            : await findLobby(lobbyId);
          const latestState = latest?.state;
          const latestPreviousId =
            (await options.debateResults.roundsFor(lobbyId)).at(-1)?.roundId ??
            null;
          if (
            latestState === "DEBATE_IN_PROGRESS" &&
            latestPreviousId === request.body.roundId
          ) {
            if (!(await publishDebateStarted(lobbyId))) {
              return reply.code(503).send({
                message:
                  "The debate started, but its status could not be shared with everyone. Please retry.",
              });
            }
            return { state: latestState };
          }
          return reply.code(409).send({
            message: "This lobby can no longer be started.",
          });
        }

        readiness.clear(lobbyId);
        if (roundEndsAt)
          scheduleDeadline(
            lobbyId,
            isPublicLobby,
            "DEBATE_IN_PROGRESS",
            roundEndsAt.getTime(),
          );

        if (!(await publishDebateStarted(lobbyId))) {
          return reply.code(503).send({
            message:
              "The debate started, but its status could not be shared with everyone. Please retry.",
          });
        }

        if (!isPublicLobby) {
          const startedLobby = await findLobby(lobbyId);
          if (startedLobby?.visibility === "public") publishPublicChange();
        } else {
          publishPublicChange();
        }

        return { state: "DEBATE_IN_PROGRESS" as const };
      }),
  );

  app.get(
    topicContracts.topics.path,
    { schema: { response: { 200: topicContracts.topics.response } } },
    async () =>
      Promise.all(
        (await publicTopics()).map(async (topic) => {
          const {
            debaterCount,
            participants,
            sideAvailability,
            spectatorCount,
          } = await allocation.status(topic.id);
          const state =
            topic.record?.state ??
            (await options.publicLobbyState.find(topic.id))?.state ??
            "WAITING";
          const canDebate = state === "WAITING" || state === "EMPTY";
          return {
            id: topic.id,
            title: topic.title,
            state,
            sides: [topic.sides[0], topic.sides[1]] satisfies [string, string],
            category: topic.category ?? "Miscellaneous",
            tags: topic.tags ?? [],
            sideAvailability: [
              canDebate && sideAvailability[0],
              canDebate && sideAvailability[1],
            ] satisfies [boolean, boolean],
            debaterCount,
            spectatorCount,
            participants,
          };
        }),
      ),
  );

  app.post(
    topicContracts.privateLobbyLookup.path,
    {
      schema: {
        body: topicContracts.privateLobbyLookup.body,
        response: {
          200: topicContracts.privateLobbyLookup.response,
          404: topicContracts.privateLobbyLookup.errors[404],
        },
      },
    },
    async (request, reply) => {
      const lobby = await findPrivateLobbyByCode(
        options.privateLobbies,
        request.body.code,
      );
      if (
        !lobby ||
        lobby.visibility === "public" ||
        (lobby.expiresAt && lobby.expiresAt <= new Date())
      ) {
        return reply.code(404).send({ message: "Private lobby not found" });
      }

      let topic = await resolveTopic(lobby.topicId);
      if (!topic) {
        return reply.code(404).send({ message: "Topic not found" });
      }
      topic = { ...topic, ...lobbyPrompt(lobby, topic) };

      const { debaterCount, participants, sideAvailability, spectatorCount } =
        await allocation.status(lobby.id);
      const canDebate = lobby.state === "WAITING";
      return {
        id: topic.id,
        lobbyId: lobby.id,
        state: lobby.state,
        title: topic.title,
        sides: [topic.sides[0], topic.sides[1]] satisfies [string, string],
        category: topic.category ?? "Miscellaneous",
        sideAvailability: [
          canDebate && sideAvailability[0],
          canDebate && sideAvailability[1],
        ] satisfies [boolean, boolean],
        tags: lobby.tags ?? [],
        debaterCount,
        spectatorCount,
        participants,
      };
    },
  );

  app.post(
    topicContracts.joinByCode.path,
    {
      schema: {
        body: topicContracts.joinByCode.body,
        response: {
          200: topicContracts.joinByCode.response,
          404: topicContracts.joinByCode.errors[404],
          409: topicContracts.joinByCode.errors[409],
        },
      },
    },
    async (request, reply) => {
      const lobby = await findPrivateLobbyByCode(
        options.privateLobbies,
        request.body.code,
      );
      if (
        !lobby ||
        lobby.visibility === "public" ||
        (lobby.expiresAt && lobby.expiresAt <= new Date())
      ) {
        return reply.code(404).send({ message: "Private lobby not found" });
      }

      let topic = await resolveTopic(lobby.topicId);
      if (!topic) {
        return reply.code(404).send({ message: "Topic not found" });
      }
      topic = { ...topic, ...lobbyPrompt(lobby, topic) };

      if (lobby.state !== "WAITING" && request.body.intent === "debater") {
        return reply.code(409).send({
          code: "ROUND_ALREADY_STARTED",
          message: "Positions cannot change after the debate starts.",
        });
      }

      const { identity: participantIdentity, avatar } =
        await newParticipant(request);
      const role = request.body.intent satisfies DebateRole;
      const sideIndex =
        request.body.intent === "debater" ? request.body.sideIndex : null;
      const allocationResult = await allocation.join(
        lobby.id,
        participantIdentity,
        role,
        request.body.displayName,
        sideIndex,
        undefined,
        true,
        avatar,
      );

      if ("unavailable" in allocationResult) {
        return reply.code(409).send({
          code: "SIDE_UNAVAILABLE",
          message: unavailableMessages[allocationResult.unavailable],
          sideIndex:
            request.body.intent === "debater" ? request.body.sideIndex : 0,
          topicTitle: topic.title,
        });
      }

      return makeJoinResult({
        lobbyId: lobby.id,
        lobbyName: lobby.name,
        visibility: "private",
        state: lobby.state,
        topicId: topic.id,
        topicTitle: topic.title,
        sides: [topic.sides[0], topic.sides[1]] satisfies [string, string],
        participantIdentity,
        displayName: request.body.displayName,
        role,
        sideIndex: allocationResult.sideIndex,
        isCreator: participantIdentity === lobby.creatorIdentity,
        hostIdentity: lobby.creatorIdentity,
        avatar,
        livekitUrl: options.livekitPublicUrl,
        token: allocationResult.token,
      });
    },
  );

  app.post(
    topicContracts.createLobby.path,
    {
      schema: {
        body: topicContracts.createLobby.body,
        response: {
          200: topicContracts.createLobby.response,
          409: topicContracts.createLobby.errors[409],
        },
      },
    },
    async (request, reply) => {
      const { identity, avatar } = await newParticipant(request);
      const { name, sides, category, tags, visibility, displayName, intent } =
        request.body;
      if (await options.privateLobbies.hasCreatedName(name)) {
        return reply.code(409).send({ message: "This topic already exists." });
      }
      let lobby;
      try {
        lobby = await createTopicLobby(options.privateLobbies, {
          name,
          sides,
          category,
          tags,
          visibility,
          creatorIdentity: identity,
        });
      } catch (error) {
        if (
          error instanceof DuplicateTopicNameError ||
          error instanceof UniqueConstraintViolationException
        )
          return reply
            .code(409)
            .send({ message: "This topic already exists." });
        throw error;
      }
      const sideIndex = intent === "debater" ? request.body.sideIndex : null;
      let allocationResult;
      try {
        allocationResult = await allocation.join(
          lobby.id,
          identity,
          intent,
          displayName,
          sideIndex,
          undefined,
          true,
          avatar,
        );
      } catch (error) {
        await options.privateLobbies.delete(lobby.id);
        throw error;
      }
      if ("unavailable" in allocationResult) {
        await options.privateLobbies.delete(lobby.id);
        throw new Error("New topic side unexpectedly unavailable");
      }
      if (visibility === "public") publishPublicChange();

      return makeJoinResult({
        lobbyId: lobby.id,
        lobbyName: name,
        visibility,
        state: lobby.state,
        topicId: lobby.topicId,
        topicTitle: name,
        sides,
        participantIdentity: identity,
        displayName,
        role: intent,
        sideIndex: allocationResult.sideIndex,
        isCreator: true,
        hostIdentity: identity,
        avatar,
        joinCode:
          "code" in lobby && typeof lobby.code === "string"
            ? lobby.code
            : undefined,
        livekitUrl: options.livekitPublicUrl,
        token: allocationResult.token,
      });
    },
  );

  app.post(
    topicContracts.join.path,
    {
      schema: {
        params: topicContracts.join.params,
        body: topicContracts.join.body,
        response: {
          200: topicContracts.join.response,
          401: topicContracts.join.errors[401],
          403: topicContracts.join.errors[403],
          404: topicContracts.join.errors[404],
          409: topicContracts.join.errors[409],
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(
        request.body.lobbyId ?? request.params.topicId,
        async () => {
          await publicSessions.beforeJoin(
            request.body.lobbyId ?? request.params.topicId,
          );
          let topic = await resolveTopic(request.params.topicId);
          if (!topic) {
            return reply.code(404).send({ message: "Topic not found" });
          }

          let lobbyId: string = topic.id;
          let state: JoinResult["state"] = "WAITING";
          let hostIdentity: string | null = null;
          let lobbyName: string | undefined;
          let joinedVisibility: "public" | "private" | undefined;
          let sessionId: string | undefined;
          if (
            topic.record ||
            (request.body.lobbyId !== undefined &&
              request.body.lobbyId !== topic.id)
          ) {
            const privateLobby =
              topic.record ?? (await findLobby(request.body.lobbyId!));
            if (
              privateLobby?.topicId !== topic.id ||
              (topic.record &&
                request.body.lobbyId !== undefined &&
                request.body.lobbyId !== topic.id) ||
              (privateLobby.expiresAt && privateLobby.expiresAt <= new Date())
            ) {
              return reply.code(404).send({ message: "Lobby not found" });
            }
            if (
              privateLobby.visibility !== "public" &&
              !request.body.previousToken &&
              !validInvitation(privateLobby.id, request.body.invitation)
            ) {
              return reply.code(403).send({
                message: "Join this private lobby with its code.",
              });
            }
            topic = { ...topic, ...lobbyPrompt(privateLobby, topic) };
            lobbyId = privateLobby.id;
            state = privateLobby.state;
            hostIdentity = privateLobby.creatorIdentity;
            lobbyName = privateLobby.name;
            joinedVisibility = privateLobby.visibility ?? "private";
          } else {
            state =
              (await options.publicLobbyState.find(topic.id))?.state ??
              "WAITING";
            if (state === "EMPTY") state = "WAITING";
          }

          const participant = await newParticipant(request);
          let participantIdentity = participant.identity;
          if (request.body.previousToken) {
            const verifiedIdentity =
              await options.livekit.verifyParticipantToken(
                request.body.previousToken,
                await publicSessions.roomName(lobbyId),
              );
            if (!verifiedIdentity) {
              return reply.code(401).send({
                message:
                  "Your room session expired. Rejoin the lobby to change roles.",
              });
            }
            participantIdentity = verifiedIdentity;
          }
          const avatar =
            participantIdentity === participant.accountId
              ? participant.avatar
              : null;
          if (
            state !== "WAITING" &&
            (request.body.previousToken || request.body.intent === "debater")
          ) {
            return reply.code(409).send({
              code: "ROUND_ALREADY_STARTED",
              message: "Positions cannot change after the debate starts.",
            });
          }
          const displayName =
            request.body.intent === "debater"
              ? request.body.displayName
              : "Spectator";
          const allocationResult = await allocation.join(
            lobbyId,
            participantIdentity,
            request.body.intent,
            displayName,
            request.body.intent === "debater" ? request.body.sideIndex : null,
            request.body.previousToken ? participantIdentity : undefined,
            true,
            avatar,
          );
          if ("unavailable" in allocationResult) {
            if (request.body.intent === "spectator") {
              throw new Error("Spectator token allocation unexpectedly failed");
            }
            return reply.code(409).send({
              code: "SIDE_UNAVAILABLE",
              message: unavailableMessages[allocationResult.unavailable],
              sideIndex: request.body.sideIndex,
              topicTitle: topic.title,
            });
          }

          if (request.body.previousToken) readiness.clear(lobbyId);
          if (!topic.record && lobbyId === topic.id) {
            try {
              const publicLobby = await options.publicLobbyState.claimHost(
                topic.id,
                participantIdentity,
              );
              if (!publicLobby.currentPrompt && publicLobby.hostIdentity) {
                await options.publicLobbyState.updatePrompt(
                  topic.id,
                  publicLobby.roundId ?? null,
                  publicLobby.hostIdentity,
                  {
                    title: topic.title,
                    sides: topic.sides,
                    category: topic.category ?? "Miscellaneous",
                  },
                );
              }
              state = publicLobby.state;
              hostIdentity = publicLobby.hostIdentity;
              sessionId = publicLobby.sessionId ?? undefined;
              await publicSessions.joined(lobbyId, participantIdentity);
            } catch (cause) {
              await allocation.leave(lobbyId, participantIdentity);
              throw cause;
            }
          }
          if (
            (!topic.record && lobbyId === topic.id) ||
            joinedVisibility === "public"
          )
            publishPublicChange();

          return {
            sessionId,
            avatar,
            voteEligible: request.body.intent === "spectator",
            lobbyId,
            lobbyName,
            visibility: joinedVisibility ?? "public",
            state,
            topicId: topic.id,
            topicTitle: topic.title,
            sides: [topic.sides[0], topic.sides[1]] satisfies [string, string],
            participantIdentity,
            displayName,
            role: request.body.intent,
            sideIndex: allocationResult.sideIndex,
            isCreator: participantIdentity === hostIdentity,
            hostIdentity,
            livekitUrl: options.livekitPublicUrl,
            token: allocationResult.token,
          };
        },
      ),
  );

  app.post(
    topicContracts.roomParticipants.path,
    {
      schema: {
        params: topicContracts.roomParticipants.params,
        body: topicContracts.roomParticipants.body,
        response: {
          200: topicContracts.roomParticipants.response,
          401: topicContracts.roomParticipants.errors[401],
          404: topicContracts.roomParticipants.errors[404],
          503: topicContracts.roomParticipants.errors[503],
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(request.body.lobbyId, async () => {
        const topic = await resolveTopic(request.params.topicId);
        if (!topic) return reply.code(404).send({ message: "Topic not found" });
        const { lobbyId, token } = request.body;
        const identity = await options.livekit.verifyParticipantToken(
          token,
          await publicSessions.roomName(lobbyId),
        );
        if (!identity)
          return reply
            .code(401)
            .send({ message: "Your room session expired. Rejoin the lobby." });
        const lobby =
          !topic.record && lobbyId === topic.id
            ? await options.publicLobbyState.find(lobbyId)
            : await findLobby(lobbyId);
        if (
          (topic.record || lobbyId !== topic.id) &&
          (!lobby ||
            !("creatorIdentity" in lobby) ||
            lobby.topicId !== topic.id ||
            (topic.record && lobbyId !== topic.id) ||
            (lobby.expiresAt && lobby.expiresAt <= new Date()))
        ) {
          return reply.code(404).send({ message: "Lobby not found" });
        }
        try {
          const participants = await options.livekit.listParticipants(
            await publicSessions.roomName(lobbyId),
          );
          if (lobby)
            recovery.observe(
              recoveryLobby(
                lobbyId,
                !topic.record && lobbyId === topic.id,
                lobby,
              ),
              participants,
            );
          const viewerVoting =
            lobby?.state === "VOTING" &&
            participants.some(
              (participant) =>
                participant.identity === identity &&
                participant.role === "spectator",
            )
              ? await includeVotingSpectator(
                  lobbyId,
                  !topic.record && lobbyId === topic.id,
                  identity,
                )
              : lobby?.voting;
          return {
            readiness:
              lobby?.state === "WAITING"
                ? readiness.snapshot(
                    lobbyId,
                    readinessContext(
                      lobby,
                      await publicSessions.roomName(lobbyId),
                    ),
                    lobby.roundId ?? null,
                    participants,
                  )
                : undefined,
            ...votingSummary(viewerVoting, identity),
            roundId: lobby?.roundId ?? lobby?.voting?.roundId ?? null,
            completedRounds: await options.debateResults.roundsFor(lobbyId),
            currentPrompt: lobbyPrompt(lobby, topic),
            hostIdentity: lobby
              ? "creatorIdentity" in lobby
                ? lobby.creatorIdentity
                : lobby.hostIdentity
              : null,
            state: lobby?.state ?? "WAITING",
            roundEndsAt: lobby?.roundEndsAt?.toISOString() ?? null,
            turns: lobby?.turns ?? null,
            serverTime: Date.now(),
            participants: [
              ...new Map(
                participants.map((participant) => [
                  participant.identity,
                  {
                    identity: participant.identity,
                    displayName: participant.displayName,
                    role: participant.role,
                    sideIndex: participant.sideIndex,
                  },
                ]),
              ).values(),
            ],
          };
        } catch {
          return reply.code(503).send({
            message:
              "Participants could not be loaded. Your room connection is still available. Try again.",
          });
        }
      }),
  );

  app.post(
    topicContracts.sendChatMessage.path,
    {
      schema: {
        params: topicContracts.sendChatMessage.params,
        body: topicContracts.sendChatMessage.body,
        response: {
          200: topicContracts.sendChatMessage.response,
          400: topicContracts.sendChatMessage.errors[400],
          401: topicContracts.sendChatMessage.errors[401],
          403: topicContracts.sendChatMessage.errors[403],
          404: topicContracts.sendChatMessage.errors[404],
          409: topicContracts.sendChatMessage.errors[409],
          429: topicContracts.sendChatMessage.errors[429],
          503: topicContracts.sendChatMessage.errors[503],
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(request.body.lobbyId, async () => {
        const topic = await resolveTopic(request.params.topicId);
        if (!topic) return reply.code(404).send({ message: "Topic not found" });

        const { lobbyId, message, token } = request.body;
        if (lobbyId !== topic.id) {
          return reply.code(404).send({ message: "Lobby not found" });
        }
        const roomName = await publicSessions.roomName(lobbyId);
        const identity = await options.livekit.verifyParticipantToken(
          token,
          roomName,
        );
        if (!identity) {
          return reply.code(401).send({
            message: "Your room session expired. Rejoin the lobby.",
          });
        }

        let participant;
        try {
          participant = (await options.livekit.listParticipants(roomName)).find(
            (candidate) => candidate.identity === identity,
          );
        } catch {
          return reply.code(503).send({
            message:
              "The message service is temporarily unavailable. Try again.",
          });
        }
        if (!participant) {
          return reply.code(403).send({
            message: "You must be in this lobby to send a message.",
          });
        }
        if (participant.role !== "spectator") {
          return reply.code(403).send({
            message: "Only spectators can send audience messages.",
          });
        }

        const policy = options.chatPolicy.check(roomName, identity, message);
        if (!policy.allowed) {
          const payload = {
            code: policy.code,
            message: policy.message,
            ...(policy.retryAfterSeconds === undefined
              ? {}
              : { retryAfterSeconds: policy.retryAfterSeconds }),
          };
          if (policy.code === "INAPPROPRIATE_LANGUAGE") {
            return reply.code(400).send(payload);
          }
          if (policy.code === "DUPLICATE_MESSAGE") {
            return reply.code(409).send(payload);
          }
          return reply.code(429).send(payload);
        }

        const chatMessage = {
          id: randomUUID(),
          message,
          senderIdentity: identity,
          senderName: participant.displayName,
          senderAvatar: participant.avatar ?? null,
          timestamp: Date.now(),
        };
        try {
          await options.livekit.broadcastData(
            roomName,
            new TextEncoder().encode(JSON.stringify(chatMessage)),
            CHAT_DATA_TOPIC,
          );
        } catch {
          return reply.code(503).send({
            message: "Message could not be sent. Try again.",
          });
        }
        messages.set(chatMessage.id, { roomName, value: chatMessage });
        if (messages.size > 10_000) {
          const oldest = messages.keys().next().value;
          if (oldest) messages.delete(oldest);
        }
        return chatMessage;
      }),
  );

  const lastReactionAt = new Map<string, number>();
  function allowReaction(key: string, now: number) {
    const previous = lastReactionAt.get(key);
    if (previous !== undefined && now - previous < REACTION_INTERVAL_MS)
      return false;
    if (lastReactionAt.size > 10_000) {
      for (const [entry, at] of lastReactionAt)
        if (now - at >= REACTION_INTERVAL_MS) lastReactionAt.delete(entry);
    }
    lastReactionAt.set(key, now);
    return true;
  }

  app.post(
    topicContracts.sendReaction.path,
    {
      schema: {
        params: topicContracts.sendReaction.params,
        body: topicContracts.sendReaction.body,
        response: {
          200: topicContracts.sendReaction.response,
          ...topicContracts.sendReaction.errors,
        },
      },
    },
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic) return reply.code(404).send({ message: "Topic not found" });

      const { emoji, lobbyId, token } = request.body;
      if (lobbyId !== topic.id) {
        return reply.code(404).send({ message: "Lobby not found" });
      }
      const roomName = await publicSessions.roomName(lobbyId);
      const identity = await options.livekit.verifyParticipantToken(
        token,
        roomName,
      );
      if (!identity) {
        return reply.code(401).send({
          message: "Your room session expired. Rejoin the lobby.",
        });
      }

      let participant;
      try {
        participant = (await options.livekit.listParticipants(roomName)).find(
          (candidate) => candidate.identity === identity,
        );
      } catch {
        return reply.code(503).send({
          message: "Reactions are temporarily unavailable. Try again.",
        });
      }
      if (participant?.role !== "spectator") {
        return reply.code(403).send({
          message: "Only spectators in this lobby can send reactions.",
        });
      }
      if (!allowReaction(`${roomName}:${identity}`, Date.now())) {
        return reply
          .code(429)
          .send({ message: "You can send one reaction per second." });
      }

      const reaction = { id: randomUUID(), emoji, senderIdentity: identity };
      try {
        await options.livekit.broadcastData(
          roomName,
          new TextEncoder().encode(JSON.stringify(reaction)),
          REACTION_DATA_TOPIC,
        );
      } catch {
        return reply.code(503).send({
          message: "Your reaction could not be sent. Try again.",
        });
      }
      return reaction;
    },
  );

  app.post(
    topicContracts.updateChatMessage.path,
    {
      errorHandler(error, _request, reply) {
        if (error.validation)
          return reply.code(400).send({
            message:
              "Enter a valid message of 1–500 characters and a valid lobby session.",
          });
        throw error;
      },
      schema: {
        params: topicContracts.updateChatMessage.params,
        body: topicContracts.updateChatMessage.body,
        response: {
          200: topicContracts.updateChatMessage.response,
          ...topicContracts.updateChatMessage.errors,
        },
      },
    },
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      const { lobbyId, token, action, message } = request.body;
      if (!topic || topic.id !== lobbyId)
        return reply.code(404).send({ message: "Lobby not found" });
      const roomName = await publicSessions.roomName(lobbyId);
      const identity = await options.livekit.verifyParticipantToken(
        token,
        roomName,
      );
      if (!identity)
        return reply
          .code(401)
          .send({ message: "Your room session expired. Rejoin the lobby." });
      try {
        const active = await options.livekit.listParticipants(roomName);
        if (!active.some((participant) => participant.identity === identity)) {
          return reply.code(403).send({
            message: "You must be in this lobby to change a message.",
          });
        }
      } catch {
        return reply.code(503).send({
          message: "The message service is temporarily unavailable. Try again.",
        });
      }
      const stored = messages.get(request.params.messageId);
      if (!stored || stored.roomName !== roomName || stored.value.deleted) {
        return reply
          .code(404)
          .send({ message: "This message is no longer available." });
      }
      if (stored.value.senderIdentity !== identity) {
        return reply
          .code(403)
          .send({ message: "You can only change your own messages." });
      }
      if (mutations.has(stored.value.id)) {
        return reply
          .code(409)
          .send({ message: "This message is being updated. Try again." });
      }
      if (action === "edit") {
        if (!message)
          return reply.code(400).send({ message: "Enter a message." });
        const policy = options.chatPolicy.check(roomName, identity, message);
        if (!policy.allowed)
          return reply
            .code(policy.code === "RATE_LIMITED" ? 429 : 400)
            .send({ message: policy.message });
      }
      const updated: ChatMessage = {
        ...stored.value,
        message: action === "delete" ? "[deleted]" : message!,
        revision: (stored.value.revision ?? 0) + 1,
        ...(action === "delete" ? { deleted: true } : { edited: true }),
      };
      mutations.add(updated.id);
      try {
        await options.livekit.broadcastData(
          roomName,
          new TextEncoder().encode(JSON.stringify(updated)),
          CHAT_DATA_TOPIC,
        );
        stored.value = updated;
        return updated;
      } catch {
        return reply
          .code(503)
          .send({ message: "Message could not be updated. Try again." });
      } finally {
        mutations.delete(updated.id);
      }
    },
  );

  app.post(
    topicContracts.closeLobby.path,
    {
      schema: {
        params: topicContracts.closeLobby.params,
        body: topicContracts.closeLobby.body,
        response: {
          200: topicContracts.closeLobby.response,
          401: topicContracts.closeLobby.errors[401],
          403: topicContracts.closeLobby.errors[403],
          404: topicContracts.closeLobby.errors[404],
        },
      },
    },
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic) {
        return reply.code(404).send({ message: "Topic not found" });
      }

      const identity = await options.livekit.verifyParticipantToken(
        request.body.token,
        await publicSessions.roomName(request.body.lobbyId),
      );
      if (!identity) {
        return reply.code(401).send({ message: "Your room session expired." });
      }

      const privateLobby = await findLobby(request.body.lobbyId);
      if (!privateLobby || privateLobby.topicId !== topic.id) {
        return reply.code(404).send({ message: "Lobby not found" });
      }
      if (privateLobby.creatorIdentity !== identity) {
        return reply.code(403).send({
          message: "Only the lobby creator can close it.",
        });
      }

      const participants = await options.livekit.listParticipants(
        await publicSessions.roomName(request.body.lobbyId),
      );
      await Promise.all(
        participants.map(async (participant) => {
          await allocation.leave(request.body.lobbyId, participant.identity);
          await options.livekit.removeParticipant(
            await publicSessions.roomName(request.body.lobbyId),
            participant.identity,
          );
        }),
      );
      readiness.clear(request.body.lobbyId);
      await options.privateLobbies.delete(request.body.lobbyId);
      if (privateLobby.visibility === "public") publishPublicChange();
      return { status: "ok" as const };
    },
  );

  app.post(
    topicContracts.leave.path,
    {
      schema: {
        params: topicContracts.leave.params,
        body: topicContracts.leave.body,
        response: {
          200: topicContracts.leave.response,
          401: topicContracts.leave.errors[401],
          404: topicContracts.leave.errors[404],
        },
      },
    },
    async (request, reply) =>
      publicSessions.run(request.body.lobbyId, async () => {
        const topic = await resolveTopic(request.params.topicId);
        if (!topic) {
          return reply.code(404).send({ message: "Topic not found" });
        }

        const identity = await options.livekit.verifyParticipantToken(
          request.body.token,
          await publicSessions.roomName(request.body.lobbyId),
        );
        if (!identity) {
          return reply
            .code(401)
            .send({ message: "Your room session expired." });
        }

        if (topic.record || request.body.lobbyId !== topic.id) {
          const privateLobby = await findLobby(request.body.lobbyId);
          if (privateLobby?.topicId !== topic.id) {
            return reply.code(404).send({ message: "Lobby not found" });
          }
        }

        readiness.departed(request.body.lobbyId, identity);
        await allocation.leave(request.body.lobbyId, identity);
        await options.livekit.removeParticipant(
          await publicSessions.roomName(request.body.lobbyId),
          identity,
        );
        if (topic.record || request.body.lobbyId !== topic.id) {
          const lobby = await findLobby(request.body.lobbyId);
          if (lobby?.visibility === "public") publishPublicChange();
        }
        if (!topic.record && request.body.lobbyId === topic.id) {
          await publicSessions.left(topic.id, identity);
          const publicLobby = await options.publicLobbyState.find(topic.id);
          if (publicLobby?.hostIdentity === identity) {
            const remaining = await options.livekit.listParticipants(
              await publicSessions.roomName(topic.id),
            );
            await options.publicLobbyState.updateHost(
              topic.id,
              identity,
              remaining[0]?.identity ??
                publicSessions.pending(topic.id)[0] ??
                null,
            );
          }
          publishPublicChange();
        }
        const remainingLobby =
          !topic.record && request.body.lobbyId === topic.id
            ? await options.publicLobbyState.find(topic.id)
            : await findLobby(request.body.lobbyId);
        if (remainingLobby)
          await closeAbandonedLobby(
            recoveryLobby(
              request.body.lobbyId,
              !topic.record && request.body.lobbyId === topic.id,
              remainingLobby,
            ),
          );
        await refreshPublicTopic(topic);
        return { status: "ok" as const };
      }),
  );
  options.registerDemoReset?.(async () => {
    for (const timer of deadlines.values()) clearTimeout(timer);
    deadlines.clear();
    deadlineVersions.clear();
    await Promise.all(pendingDeadlines);
    await emptyCheck;
    await recovery.idle();
    const ids = new Set([
      ...(await options.publicLobbyState.list()).map((lobby) => lobby.topicId),
      ...(await options.privateLobbies.listAll()).map((lobby) => lobby.id),
    ]);
    for (const id of ids)
      await publicSessions.run(id, async () => {
        await allocation.reset(id);
        readiness.clear(id);
        publicSessions.forget(id);
      });
    messages.clear();
    mutations.clear();
    lastReactionAt.clear();
    options.chatPolicy.clear();
    publishPublicChange();
  });
};
