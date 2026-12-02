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
import type { PublicLobbyStateStore } from "../lobbies/public-state.js";
import type { ChatPolicy } from "../chat/policy.js";
import { topics } from "./data.js";
import {
  createRoleAllocator,
  type DebateRole,
  type DebateSide,
  type LiveKitGateway,
} from "./livekit.js";
import { votingSummary } from "../lobbies/voting.js";
import type { JoinResult, TopicCategory, LobbyTag } from "./contract.js";
import type { AccountStore } from "../accounts/store.js";
import { SESSION_COOKIE } from "../accounts/routes.js";
import type { DebateResultStore } from "../statistics/store.js";
import { generatePromptId, type TopicPromptStore } from "./prompt-store.js";

export type TopicRoutesOptions = {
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
  lobbyName?: string;
  visibility?: "public" | "private";
  joinCode?: string;
  livekitUrl: string;
  token: string;
}): JoinResult {
  return {
    ...input,
    voteEligible: input.role === "spectator" && input.state !== "VOTING",
  };
}

export const topicRoutes: FastifyPluginAsyncZod<TopicRoutesOptions> = async (
  app,
  options,
) => {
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
      return { status: "ok" as const };
    },
  );
  const allocation = createRoleAllocator(
    options.livekit,
    options.tokenTtlSeconds,
  );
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
        `debate-${lobbyId}`,
      );
      if (!identity)
        return reply.code(401).send({ message: "Your room session expired." });
      const participants = await options.livekit.listParticipants(
        `debate-${lobbyId}`,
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
        (await options.publicLobbyState.list())
          .filter((lobby) => prompts.has(lobby.topicId))
          .map(async (lobby) => ({
            id: lobby.topicId,
            title: prompts.get(lobby.topicId)!.title,
            visibility: "public" as const,
            state: lobby.state,
            participantCount: (
              await options.livekit.listParticipants(`debate-${lobby.topicId}`)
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
    async (request, reply) => {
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
      if (
        !privateLobby &&
        (!publicLobby || !(await options.prompts.find(lobbyId)))
      )
        return reply.code(404).send({ message: "Lobby not found." });

      const roomName = `debate-${lobbyId}`;
      const participants = await options.livekit.listParticipants(roomName);
      if (participants.length > 0) {
        try {
          await options.livekit.broadcastData(
            roomName,
            new TextEncoder().encode(JSON.stringify({ type: "lobby-closed" })),
            "impromptu.lobby",
          );
        } catch (error) {
          request.log.error({ err: error, lobbyId }, "Could not notify lobby");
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
        await options.publicLobbyState.delete(lobbyId);
        publishPublicChange();
      }
      return { status: "ok" as const };
    },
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
          status.sideAvailability[0] && state === "WAITING",
          status.sideAvailability[1] && state === "WAITING",
        ] satisfies [boolean, boolean],
      };
    },
  );
  async function newParticipantIdentity(request: FastifyRequest) {
    const sessionToken = request.cookies[SESSION_COOKIE];
    const account = sessionToken
      ? await options.accounts.findSessionAccount(sessionToken)
      : undefined;
    return account?.id ?? randomUUID();
  }
  function findLobby(id: string) {
    return z.uuid().safeParse(id).success
      ? options.privateLobbies.findById(id)
      : Promise.resolve(undefined);
  }
  async function resolveTopic(id: string): Promise<ResolvedTopic | undefined> {
    const starter = await options.prompts.find(id);
    if (starter) {
      const featured = topics.find((topic) => topic.id === starter.id);
      return refreshPublicTopic({
        id: starter.id,
        title: starter.title,
        sides: [starter.sides[0], starter.sides[1]],
        category: starter.category,
        tags: featured?.tags,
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
    return refreshPublicTopic({
      id,
      title: record.name,
      sides: [record.side0, record.side1],
      category: record.category ?? "Miscellaneous",
      tags: record.tags ?? [],
      record,
    });
  }
  async function refreshPublicTopic(
    topic: ResolvedTopic,
  ): Promise<ResolvedTopic> {
    if (topic.record && topic.record.visibility !== "public") return topic;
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
    if ((await allocation.status(topic.id)).debaterCount !== 0) return topic;
    const store = topic.record
      ? options.privateLobbies
      : options.publicLobbyState;
    // Preserve the last results until a new round starts.
    if (!(await store.updateState(topic.id, "ENDED", "WAITING", null))) {
      const latest = topic.record ? await findLobby(topic.id) : undefined;
      return latest ? { ...topic, record: latest } : topic;
    }
    publishPublicChange();
    try {
      await options.livekit.updateRoomMetadata(`debate-${topic.id}`, "WAITING");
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
    const prompts = await options.prompts.list();
    const startedPrompts = await Promise.all(
      prompts.map(async (prompt) => {
        if (!(await options.publicLobbyState.find(prompt.id))) return undefined;
        const featured = topics.find((topic) => topic.id === prompt.id);
        return {
          id: prompt.id,
          title: prompt.title,
          sides: [prompt.sides[0], prompt.sides[1]] as [string, string],
          category: prompt.category,
          tags: featured?.tags,
        };
      }),
    );
    const created = await options.privateLobbies.listPublic();
    return Promise.all(
      [
        ...startedPrompts.filter((topic) => topic !== undefined),
        ...created
          .filter(
            (record) =>
              record.topicId === record.id &&
              record.name &&
              record.side0 &&
              record.side1 &&
              (!record.expiresAt || record.expiresAt > new Date()),
          )
          .map((record) => ({
            id: record.id,
            title: record.name!,
            sides: [record.side0!, record.side1!] as [string, string],
            category: record.category ?? "Miscellaneous",
            tags: record.tags ?? [],
            record,
          })),
      ].map(refreshPublicTopic),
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
              state === "WAITING" && status.sideAvailability[0],
              state === "WAITING" && status.sideAvailability[1],
            ] as [boolean, boolean],
          };
        }),
      );
    },
  );

  async function publishDebateStarted(lobbyId: string) {
    try {
      await options.livekit.updateRoomMetadata(
        `debate-${lobbyId}`,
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

  async function finishRound(lobbyId: string, publicLobby: boolean) {
    const store = publicLobby
      ? options.publicLobbyState
      : options.privateLobbies;
    const participants = await options.livekit.listParticipants(
      `debate-${lobbyId}`,
    );
    const votingEndsAt = Date.now() + 30_000;
    const updated = await store.updateState(
      lobbyId,
      "DEBATE_IN_PROGRESS",
      "VOTING",
      undefined,
      {
        roundId: randomUUID(),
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
    );
    if (!updated) return false;
    scheduleDeadline(lobbyId, publicLobby, "VOTING", votingEndsAt);
    publishPublicChange();
    try {
      await options.livekit.updateRoomMetadata(`debate-${lobbyId}`, "VOTING");
    } catch (cause) {
      app.log.error(
        { err: cause, lobbyId },
        "Could not broadcast voting phase",
      );
    }
    return true;
  }

  async function finalizeVoting(
    lobbyId: string,
    publicLobby: boolean,
    voting: NonNullable<PrivateLobbyRecord["voting"]>,
  ) {
    const [side0Votes, side1Votes] = votingSummary(voting).voteCounts;
    const winningSide =
      side0Votes === side1Votes ? null : side0Votes > side1Votes ? 0 : 1;
    await options.debateResults.recordResults(
      voting.roundId ?? lobbyId,
      Object.entries(voting.debaters ?? {}).flatMap(([side, accountId]) =>
        accountId && (side === "0" || side === "1")
          ? [{ accountId, sideIndex: side === "0" ? 0 : 1 }]
          : [],
      ),
      winningSide,
    );
    const store = publicLobby
      ? options.publicLobbyState
      : options.privateLobbies;
    if (!(await store.updateState(lobbyId, "VOTING", "ENDED"))) return false;
    publishPublicChange();
    try {
      await options.livekit.updateRoomMetadata(`debate-${lobbyId}`, "ENDED");
    } catch (cause) {
      app.log.error(
        { err: cause, lobbyId },
        "Could not broadcast the completed debate",
      );
    }
    return true;
  }
  const deadlines = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingDeadlines = new Set<Promise<void>>();
  let closing = false;

  function scheduleDeadline(
    lobbyId: string,
    publicLobby: boolean,
    phase: "DEBATE_IN_PROGRESS" | "VOTING",
    deadline: number,
  ) {
    const key = `${publicLobby}:${lobbyId}`;
    clearTimeout(deadlines.get(key));
    if (closing) return;
    const timer = setTimeout(
      () => {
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
            scheduleDeadline(lobbyId, publicLobby, phase, savedDeadline);
          } else if (phase === "DEBATE_IN_PROGRESS") {
            await finishRound(lobbyId, publicLobby);
          } else if (lobby.voting) {
            await finalizeVoting(lobbyId, publicLobby, lobby.voting);
          }
        })()
          .catch((err: unknown) => {
            app.log.error(
              { err, lobbyId },
              "Could not process lobby deadline; retrying",
            );
            scheduleDeadline(lobbyId, publicLobby, phase, Date.now() + 5000);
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
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic) return reply.code(404).send({ message: "Topic not found" });
      const { lobbyId, token, choice } = request.body;
      const identity = await options.livekit.verifyParticipantToken(
        token,
        `debate-${lobbyId}`,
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
      if (!(await store.submitVote(lobbyId, identity, choice)))
        return reply.code(409).send({
          message:
            "Voting is closed or you are not eligible to vote this round.",
        });
      const current = publicLobby
        ? await options.publicLobbyState.find(lobbyId)
        : await findLobby(lobbyId);
      return votingSummary(current?.voting, identity);
    },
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
        `debate-${lobbyId}`,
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
      if (lobby.roundEndsAt || lobby.state !== "DEBATE_IN_PROGRESS")
        return reply
          .code(409)
          .send({ message: "This round cannot be ended manually." });
      if (!(await finishRound(lobbyId, publicLobby)))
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
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic) {
        return reply.code(404).send({ message: "Topic not found" });
      }

      const { lobbyId, token } = request.body;
      const identity = await options.livekit.verifyParticipantToken(
        token,
        `debate-${lobbyId}`,
      );
      if (!identity) {
        return reply.code(401).send({
          message: "Your room session expired. Rejoin the lobby.",
        });
      }

      const isPublicLobby = !topic.record && lobbyId === topic.id;
      let hostIdentity: string | null;
      let state: JoinResult["state"];
      if (isPublicLobby) {
        const lobby = await options.publicLobbyState.find(topic.id);
        if (!lobby) {
          return reply.code(403).send({
            message: "Only the public lobby host can start the debate.",
          });
        }
        hostIdentity = lobby.hostIdentity;
        state = lobby.state;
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
      }

      if (identity !== hostIdentity) {
        return reply.code(403).send({
          message: isPublicLobby
            ? "Only the public lobby host can start the debate."
            : "Only the private lobby creator can start the debate.",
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
        `debate-${lobbyId}`,
      );
      const debaterSides = new Set(
        participants
          .filter(
            (participant) =>
              participant.role === "debater" && participant.sideIndex !== null,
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
          message: "Both debater positions must be in the lobby to start.",
        });
      }

      const roundEndsAt = request.body.durationSeconds
        ? new Date(Date.now() + request.body.durationSeconds * 1000)
        : null;
      const updated = isPublicLobby
        ? await options.publicLobbyState.updateState(
            topic.id,
            "WAITING",
            "DEBATE_IN_PROGRESS",
            roundEndsAt,
            null,
          )
        : await options.privateLobbies.updateState(
            lobbyId,
            "WAITING",
            "DEBATE_IN_PROGRESS",
            roundEndsAt,
            null,
          );
      if (!updated) {
        const latestState = isPublicLobby
          ? (await options.publicLobbyState.find(topic.id))?.state
          : (await findLobby(lobbyId))?.state;
        if (latestState === "DEBATE_IN_PROGRESS") {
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
    },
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
          const canDebate = state === "WAITING";
          return {
            id: topic.id,
            title: topic.title,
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

      const topic = await resolveTopic(lobby.topicId);
      if (!topic) {
        return reply.code(404).send({ message: "Topic not found" });
      }

      const { debaterCount, participants, sideAvailability, spectatorCount } =
        await allocation.status(lobby.id);
      const canDebate = lobby.state === "WAITING";
      return {
        id: topic.id,
        lobbyId: lobby.id,
        state: lobby.state,
        title: lobby.name ?? topic.title,
        sides: [topic.sides[0], topic.sides[1]] satisfies [string, string],
        category: lobby.category ?? "Miscellaneous",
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

      const topic = await resolveTopic(lobby.topicId);
      if (!topic) {
        return reply.code(404).send({ message: "Topic not found" });
      }

      if (lobby.state !== "WAITING" && request.body.intent === "debater") {
        return reply.code(409).send({
          code: "ROUND_ALREADY_STARTED",
          message: "Positions cannot change after the debate starts.",
        });
      }

      const participantIdentity = await newParticipantIdentity(request);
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
        lobby.state !== "VOTING",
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
      const identity = await newParticipantIdentity(request);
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
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic) {
        return reply.code(404).send({ message: "Topic not found" });
      }

      let lobbyId: string = topic.id;
      let state: JoinResult["state"] = "WAITING";
      let hostIdentity: string | null = null;
      let lobbyName: string | undefined;
      let joinedVisibility: "public" | "private" | undefined;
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
        lobbyId = privateLobby.id;
        state = privateLobby.state;
        hostIdentity = privateLobby.creatorIdentity;
        lobbyName = privateLobby.name;
        joinedVisibility = privateLobby.visibility ?? "private";
      } else {
        state =
          (await options.publicLobbyState.find(topic.id))?.state ?? "WAITING";
      }

      let participantIdentity = await newParticipantIdentity(request);
      if (request.body.previousToken) {
        const verifiedIdentity = await options.livekit.verifyParticipantToken(
          request.body.previousToken,
          `debate-${lobbyId}`,
        );
        if (!verifiedIdentity) {
          return reply.code(401).send({
            message:
              "Your room session expired. Rejoin the lobby to change roles.",
          });
        }
        participantIdentity = verifiedIdentity;
      }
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
        state !== "VOTING",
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

      if (!topic.record && lobbyId === topic.id) {
        try {
          const publicLobby = await options.publicLobbyState.claimHost(
            topic.id,
            participantIdentity,
          );
          state = publicLobby.state;
          hostIdentity = publicLobby.hostIdentity;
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
        voteEligible: request.body.intent === "spectator" && state !== "VOTING",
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
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic) return reply.code(404).send({ message: "Topic not found" });
      const { lobbyId, token } = request.body;
      const identity = await options.livekit.verifyParticipantToken(
        token,
        `debate-${lobbyId}`,
      );
      if (!identity)
        return reply
          .code(401)
          .send({ message: "Your room session expired. Rejoin the lobby." });
      let hostIdentity: string | null = null;
      let state: JoinResult["state"] = "WAITING";
      if (topic.record || lobbyId !== topic.id) {
        const lobby = topic.record ?? (await findLobby(lobbyId));
        if (
          lobby?.topicId !== topic.id ||
          (topic.record && lobbyId !== topic.id) ||
          (lobby.expiresAt && lobby.expiresAt <= new Date())
        ) {
          return reply.code(404).send({ message: "Lobby not found" });
        }
        hostIdentity = lobby.creatorIdentity;
        state = lobby.state;
      } else {
        const lobby = await options.publicLobbyState.find(topic.id);
        hostIdentity = lobby?.hostIdentity ?? null;
        state = lobby?.state ?? "WAITING";
      }
      try {
        const participants = await options.livekit.listParticipants(
          `debate-${lobbyId}`,
        );
        return {
          ...votingSummary(
            (lobbyId === topic.id && !topic.record
              ? await options.publicLobbyState.find(topic.id)
              : await findLobby(lobbyId)
            )?.voting,
            identity,
          ),
          hostIdentity,
          state,
          roundEndsAt:
            (lobbyId === topic.id && !topic.record
              ? (await options.publicLobbyState.find(topic.id))?.roundEndsAt
              : (await findLobby(lobbyId))?.roundEndsAt
            )?.toISOString() ?? null,
          participants: [
            ...new Map(
              participants.map((participant) => [
                participant.identity,
                participant,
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
    },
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
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic) return reply.code(404).send({ message: "Topic not found" });

      const { lobbyId, message, token } = request.body;
      if (lobbyId !== topic.id) {
        return reply.code(404).send({ message: "Lobby not found" });
      }
      const roomName = `debate-${lobbyId}`;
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
          message: "The message service is temporarily unavailable. Try again.",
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
      return chatMessage;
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
        `debate-${request.body.lobbyId}`,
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
        `debate-${request.body.lobbyId}`,
      );
      await Promise.all(
        participants.map(async (participant) => {
          await allocation.leave(request.body.lobbyId, participant.identity);
          await options.livekit.removeParticipant(
            `debate-${request.body.lobbyId}`,
            participant.identity,
          );
        }),
      );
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
    async (request, reply) => {
      const topic = await resolveTopic(request.params.topicId);
      if (!topic) {
        return reply.code(404).send({ message: "Topic not found" });
      }

      const identity = await options.livekit.verifyParticipantToken(
        request.body.token,
        `debate-${request.body.lobbyId}`,
      );
      if (!identity) {
        return reply.code(401).send({ message: "Your room session expired." });
      }

      if (topic.record || request.body.lobbyId !== topic.id) {
        const privateLobby = await findLobby(request.body.lobbyId);
        if (privateLobby?.topicId !== topic.id) {
          return reply.code(404).send({ message: "Lobby not found" });
        }
      }

      await allocation.leave(request.body.lobbyId, identity);
      await options.livekit.removeParticipant(
        `debate-${request.body.lobbyId}`,
        identity,
      );
      if (topic.record || request.body.lobbyId !== topic.id) {
        const lobby = await findLobby(request.body.lobbyId);
        if (lobby?.visibility === "public") publishPublicChange();
      }
      if (!topic.record && request.body.lobbyId === topic.id) {
        const publicLobby = await options.publicLobbyState.find(topic.id);
        if (publicLobby?.hostIdentity === identity) {
          const remaining = await options.livekit.listParticipants(
            `debate-${topic.id}`,
          );
          await options.publicLobbyState.updateHost(
            topic.id,
            identity,
            remaining[0]?.identity ?? null,
          );
        }
        publishPublicChange();
      }
      await refreshPublicTopic(topic);
      return { status: "ok" as const };
    },
  );
};
