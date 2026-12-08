import { completedRoundSchema } from "../lobbies/history.js";
import { z } from "zod";

import { avatarSchema } from "../accounts/avatar.js";
import { healthSchema } from "../health/contract.js";
import { lobbyStateSchema } from "../lobbies/contract.js";
import { speakingTurnsSchema } from "./turns.js";

export { topicPresets, type TopicPreset } from "./data.js";
export type { TopicPrompt } from "./prompt-store.js";

export const debateSideSchema = z.union([z.literal(0), z.literal(1)]);
export const debateRoleSchema = z.enum(["debater", "spectator"]);
export const topicVisibilitySchema = z.enum(["public", "private"]);
export const topicCategories = [
  "Philosophy",
  "Society",
  "Sports",
  "Music",
  "Entertainment",
  "Miscellaneous",
] as const;
export type TopicCategory = (typeof topicCategories)[number];
export const topicCategorySchema = z.enum(topicCategories);
export const topicPromptSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(80),
  title: z.string().trim().min(1).max(80),
  category: topicCategorySchema,
  sides: z.tuple([
    z.string().trim().min(1).max(120),
    z.string().trim().min(1).max(120),
  ]),
});
export const topicPromptInputSchema = topicPromptSchema.omit({ id: true });
export const lobbyTags = [
  "Casual",
  "Serious",
  "Beginner-friendly",
  "Competitive",
  "Educational",
  "Open-minded",
] as const;
export type LobbyTag = (typeof lobbyTags)[number];
export const lobbyTagSchema = z.enum(lobbyTags);
export const lobbyTagsSchema = z
  .array(lobbyTagSchema)
  .max(lobbyTags.length)
  .refine((tags) => new Set(tags).size === tags.length);

export const lobbyParticipantSchema = z.strictObject({
  displayName: z.string().min(1),
  role: debateRoleSchema,
  sideIndex: debateSideSchema.nullable(),
});

export const topicStatusSchema = z.strictObject({
  state: lobbyStateSchema.optional(),
  id: z.string().min(1),
  title: z.string().min(1),
  sides: z.tuple([z.string().min(1), z.string().min(1)]),
  category: topicCategorySchema.optional(),
  tags: lobbyTagsSchema.optional(),
  sideAvailability: z.tuple([z.boolean(), z.boolean()]),
  debaterCount: z.number().int().min(0).max(2),
  spectatorCount: z.number().int().min(0),
  participants: z.array(lobbyParticipantSchema),
});

export const privateLobbyPreviewSchema = topicStatusSchema.extend({
  lobbyId: z.string().min(1),
  state: lobbyStateSchema,
  tags: lobbyTagsSchema.optional(),
});

export const topicsSchema = z.array(topicStatusSchema);

export const publicLobbySchema = z.strictObject({
  lobbyId: z.string().min(1),
  topicId: z.string().min(1),
  name: z.string().min(1),
  topicTitle: z.string().min(1),
  sides: z.tuple([z.string().min(1), z.string().min(1)]),
  category: topicCategorySchema.optional(),
  state: lobbyStateSchema,
  tags: lobbyTagsSchema.optional(),
  debaterCount: z.number().int().min(0).max(2),
  spectatorCount: z.number().int().min(0),
  sideAvailability: z.tuple([z.boolean(), z.boolean()]),
});

export const publicLobbiesSchema = z.array(publicLobbySchema);

export const adminLobbySchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  visibility: topicVisibilitySchema,
  state: lobbyStateSchema,
  participantCount: z.number().int().nonnegative(),
});

export const topicParamsSchema = z.strictObject({
  topicId: z.string().min(1),
});

// The lobby ID identifies the same room as its topic ID.
const joinLobbySchema = z.string().min(1).optional();

export const joinBodySchema = z.discriminatedUnion("intent", [
  z.strictObject({
    displayName: z.string().trim().min(1).max(40),
    intent: z.literal("debater"),
    lobbyId: joinLobbySchema,
    invitation: z.string().max(256).optional(),
    previousToken: z.string().min(1).optional(),
    sideIndex: debateSideSchema,
  }),
  z.strictObject({
    intent: z.literal("spectator"),
    lobbyId: joinLobbySchema,
    invitation: z.string().max(256).optional(),
    previousToken: z.string().min(1).optional(),
  }),
]);

// Shared by lobby creation and changing the current round's prompt.
export const roundPromptSchema = z.strictObject({
  title: z.string().trim().min(1).max(80),
  sides: z.tuple([
    z.string().trim().min(1).max(120),
    z.string().trim().min(1).max(120),
  ]),
  category: topicCategorySchema,
});
export type RoundPrompt = z.output<typeof roundPromptSchema>;

export const lobbyCreateBodySchema = z.discriminatedUnion("intent", [
  z.strictObject({
    name: roundPromptSchema.shape.title,
    sides: roundPromptSchema.shape.sides,
    category: roundPromptSchema.shape.category,
    tags: lobbyTagsSchema.default([]),
    visibility: topicVisibilitySchema,
    displayName: z.string().trim().min(1).max(40),
    intent: z.literal("debater"),
    sideIndex: debateSideSchema,
  }),
  z.strictObject({
    name: roundPromptSchema.shape.title,
    sides: roundPromptSchema.shape.sides,
    category: roundPromptSchema.shape.category,
    tags: lobbyTagsSchema.default([]),
    visibility: topicVisibilitySchema,
    displayName: z.string().trim().min(1).max(40),
    intent: z.literal("spectator"),
  }),
]);

export const leaveBodySchema = z.strictObject({
  lobbyId: z.string().min(1),
  token: z.string().min(1),
});

export const closeLobbyBodySchema = leaveBodySchema;

export const privateLobbyLookupBodySchema = z.strictObject({
  code: z
    .string()
    .trim()
    .min(6)
    .max(8)
    .regex(/^[A-Z0-9]+$/),
});

export const joinCodeBodySchema = z.discriminatedUnion("intent", [
  z.strictObject({
    code: z
      .string()
      .trim()
      .min(6)
      .max(8)
      .regex(/^[A-Z0-9]+$/),
    displayName: z.string().trim().min(1).max(40),
    intent: z.literal("debater"),
    sideIndex: debateSideSchema,
  }),
  z.strictObject({
    code: z
      .string()
      .trim()
      .min(6)
      .max(8)
      .regex(/^[A-Z0-9]+$/),
    displayName: z.string().trim().min(1).max(40),
    intent: z.literal("spectator"),
  }),
]);

export const joinResultSchema = z.strictObject({
  sessionId: z.uuid().optional(),
  voteEligible: z.boolean().optional(),
  lobbyId: z.string().min(1),
  lobbyName: z.string().min(1).optional(),
  visibility: topicVisibilitySchema.optional(),
  state: lobbyStateSchema,
  topicId: z.string().min(1),
  topicTitle: z.string().min(1),
  sides: z.tuple([z.string().min(1), z.string().min(1)]),
  participantIdentity: z.string().uuid(),
  displayName: z.string().min(1).max(40),
  role: debateRoleSchema,
  sideIndex: debateSideSchema.nullable(),
  isCreator: z.boolean(),
  hostIdentity: z.string().min(1).nullable(),
  avatar: avatarSchema.nullable().optional(),
  joinCode: z.string().min(1).optional(),
  livekitUrl: z.string().min(1),
  token: z.string().min(1),
});

export const errorSchema = z.strictObject({ message: z.string().min(1) });

export const sideUnavailableErrorSchema = z.strictObject({
  code: z.literal("SIDE_UNAVAILABLE"),
  message: z.string().min(1),
  sideIndex: debateSideSchema,
  topicTitle: z.string().min(1),
});

export const roundAlreadyStartedErrorSchema = z.strictObject({
  code: z.literal("ROUND_ALREADY_STARTED"),
  message: z.string().min(1),
});

export const roomParticipantsRequestSchema = z.strictObject({
  lobbyId: z.string().min(1),
  token: z.string().min(1),
});

export const sendChatMessageBodySchema = roomParticipantsRequestSchema.extend({
  message: z.string().trim().min(1).max(500),
});

export const chatMessageSchema = z.strictObject({
  id: z.string().uuid(),
  message: z.string().min(1).max(500),
  senderIdentity: z.string().min(1),
  senderName: z.string().min(1),
  senderAvatar: avatarSchema.nullable().optional(),
  timestamp: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative().optional(),
  edited: z.boolean().optional(),
  deleted: z.boolean().optional(),
});

export const reactionEmojis = ["👏", "🔥", "😂", "🤔"] as const;
export type ReactionEmoji = (typeof reactionEmojis)[number];

export const sendReactionBodySchema = roomParticipantsRequestSchema.extend({
  emoji: z.enum(reactionEmojis),
});

export const reactionSchema = z.strictObject({
  id: z.string().uuid(),
  emoji: z.enum(reactionEmojis),
  senderIdentity: z.string().min(1),
});

export const chatModerationErrorSchema = z.strictObject({
  code: z.enum(["DUPLICATE_MESSAGE", "INAPPROPRIATE_LANGUAGE", "RATE_LIMITED"]),
  message: z.string().min(1),
  retryAfterSeconds: z.number().int().positive().optional(),
});

export const startDebateBodySchema = z.strictObject({
  // The waiting lobby's last round ID, or null for its first start. Reuse on retries.
  roundId: z.uuid().nullable(),
  durationSeconds: z.number().int().min(60).max(3600).optional(),
  turnSeconds: speakingTurnsSchema.shape.turnSeconds.optional(),
  lobbyId: z.string().min(1),
  token: z.string().min(1),
});

export const startDebateResultSchema = z.strictObject({
  state: lobbyStateSchema,
});

export const roundResultsSchema = z.strictObject({
  debaters: z.tuple([
    z.strictObject({ name: z.string(), votes: z.number().int().nonnegative() }),
    z.strictObject({ name: z.string(), votes: z.number().int().nonnegative() }),
  ]),
  winningSide: z.union([z.literal(0), z.literal(1)]).nullable(),
});
export type RoundResults = z.output<typeof roundResultsSchema>;

export const votingSummarySchema = z.strictObject({
  roundId: z.string().nullable(),
  voteEligible: z.boolean().optional(),
  results: roundResultsSchema.nullable().optional(),
  votingEndsAt: z.string().nullable(),
  voteCounts: z.tuple([
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
  ]),
  selectedVote: z.enum(["0", "1"]).nullable(),
});

export const debaterReadinessSchema = z.strictObject({
  version: z.uuid(),
  roundId: z.uuid().nullable(),
  debaters: z.array(
    z.strictObject({
      identity: z.string().min(1),
      displayName: z.string().min(1),
      sideIndex: debateSideSchema,
      ready: z.boolean(),
    }),
  ),
});
export type DebaterReadiness = z.output<typeof debaterReadinessSchema>;

export const roomParticipantsResultSchema = z.strictObject({
  readiness: debaterReadinessSchema.optional(),
  completedRounds: z.array(completedRoundSchema).optional(),
  currentPrompt: roundPromptSchema.optional(),
  ...votingSummarySchema.partial().shape,
  roundEndsAt: z.string().nullable().optional(),
  turns: speakingTurnsSchema.nullable().optional(),
  serverTime: z.number().int().nonnegative().optional(),
  hostIdentity: z.string().nullable(),
  state: lobbyStateSchema,
  participants: z.array(
    z.strictObject({
      identity: z.string().min(1),
      displayName: z.string().min(1),
      role: debateRoleSchema,
      sideIndex: debateSideSchema.nullable(),
    }),
  ),
});

export const topicContracts = {
  setReadiness: {
    method: "POST",
    path: "/api/topics/:topicId/readiness",
    params: topicParamsSchema,
    body: roomParticipantsRequestSchema.extend({
      roundId: z.uuid().nullable(),
      version: z.uuid(),
      ready: z.boolean(),
    }),
    response: debaterReadinessSchema,
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      409: errorSchema,
      503: errorSchema,
    },
  },
  invitation: {
    method: "POST",
    path: "/api/topics/:topicId/invitation",
    params: topicParamsSchema,
    body: roomParticipantsRequestSchema.extend({
      email: z.email().max(254).optional(),
    }),
    response: z.strictObject({ url: z.string(), sent: z.boolean() }),
    errors: {
      400: errorSchema,
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      429: errorSchema,
      503: errorSchema,
    },
  },
  invitationPreview: {
    method: "POST",
    path: "/api/topics/:topicId/invitation-preview",
    params: topicParamsSchema,
    body: z.strictObject({ invitation: z.string().max(256) }),
    response: privateLobbyPreviewSchema,
    errors: { 404: errorSchema },
  },

  submitVote: {
    method: "POST",
    path: "/api/topics/:topicId/vote",
    params: topicParamsSchema,
    body: z.strictObject({
      lobbyId: z.string().min(1),
      token: z.string().min(1),
      roundId: z.uuid(),
      choice: z.enum(["0", "1"]).nullable(),
    }),
    response: votingSummarySchema,
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      409: errorSchema,
    },
  },
  publicLobbies: {
    method: "GET",
    path: "/api/lobbies/public",
    response: publicLobbiesSchema,
  },
  publicLobbyEvents: {
    method: "GET",
    path: "/api/lobbies/public/events",
  },
  createLobby: {
    method: "POST",
    path: "/api/topics",
    body: lobbyCreateBodySchema,
    response: joinResultSchema,
    errors: { 409: errorSchema },
  },
  changePrompt: {
    method: "POST",
    path: "/api/topics/:topicId/prompt",
    params: topicParamsSchema,
    body: leaveBodySchema.extend({
      roundId: z.uuid().nullable(),
      prompt: roundPromptSchema,
    }),
    response: roundPromptSchema,
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      409: errorSchema,
      503: errorSchema,
    },
  },
  prepareNextRound: {
    method: "POST",
    path: "/api/topics/:topicId/prepare-next-round",
    params: topicParamsSchema,
    body: leaveBodySchema.extend({ roundId: z.uuid() }),
    response: z.strictObject({
      state: z.literal("WAITING"),
      roundId: z.uuid(),
    }),
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      409: errorSchema,
      503: errorSchema,
    },
  },
  endRound: {
    method: "POST",
    path: "/api/topics/:topicId/end-round",
    params: topicParamsSchema,
    body: leaveBodySchema.extend({ roundId: z.uuid() }),
    response: startDebateResultSchema,
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      409: errorSchema,
    },
  },
  startDebate: {
    method: "POST",
    path: "/api/topics/:topicId/start",
    params: topicParamsSchema,
    body: startDebateBodySchema,
    response: startDebateResultSchema,
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      409: errorSchema,
      503: errorSchema,
    },
  },
  roomParticipants: {
    method: "POST",
    path: "/api/topics/:topicId/participants",
    params: topicParamsSchema,
    body: roomParticipantsRequestSchema,
    response: roomParticipantsResultSchema,
    errors: { 401: errorSchema, 404: errorSchema, 503: errorSchema },
  },
  sendChatMessage: {
    method: "POST",
    path: "/api/topics/:topicId/chat",
    params: topicParamsSchema,
    body: sendChatMessageBodySchema,
    response: chatMessageSchema,
    errors: {
      400: chatModerationErrorSchema,
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      409: chatModerationErrorSchema,
      429: chatModerationErrorSchema,
      503: errorSchema,
    },
  },
  updateChatMessage: {
    method: "POST",
    path: "/api/topics/:topicId/chat/:messageId",
    params: topicParamsSchema.extend({ messageId: z.string().uuid() }),
    body: roomParticipantsRequestSchema.extend({
      action: z.enum(["edit", "delete"]),
      message: z.string().trim().min(1).max(500).optional(),
    }),
    response: chatMessageSchema,
    errors: {
      400: errorSchema,
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      409: errorSchema,
      429: errorSchema,
      503: errorSchema,
    },
  },
  sendReaction: {
    method: "POST",
    path: "/api/topics/:topicId/reaction",
    params: topicParamsSchema,
    body: sendReactionBodySchema,
    response: reactionSchema,
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      429: errorSchema,
      503: errorSchema,
    },
  },
  topics: {
    method: "GET",
    path: "/api/topics",
    response: topicsSchema,
  },
  prompts: {
    method: "GET",
    path: "/api/prompts",
    response: z.array(topicPromptSchema),
  },
  createPrompt: {
    method: "POST",
    path: "/api/admin/prompts",
    body: topicPromptInputSchema,
    response: topicPromptSchema,
    errors: { 401: errorSchema, 403: errorSchema },
  },
  updatePrompt: {
    method: "PATCH",
    path: "/api/admin/prompts/:promptId",
    params: z.strictObject({ promptId: z.string().min(1) }),
    body: topicPromptInputSchema,
    response: topicPromptSchema,
    errors: { 401: errorSchema, 403: errorSchema, 404: errorSchema },
  },
  deletePrompt: {
    method: "DELETE",
    path: "/api/admin/prompts/:promptId",
    params: z.strictObject({ promptId: z.string().min(1) }),
    response: healthSchema,
    errors: { 401: errorSchema, 403: errorSchema, 404: errorSchema },
  },
  adminLobbies: {
    method: "GET",
    path: "/api/admin/lobbies",
    response: z.array(adminLobbySchema),
    errors: { 401: errorSchema, 403: errorSchema },
  },
  closeAdminLobby: {
    method: "POST",
    path: "/api/admin/lobbies/:lobbyId/close",
    params: z.strictObject({ lobbyId: z.string().min(1).max(200) }),
    response: healthSchema,
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      503: errorSchema,
    },
  },
  privateLobbyLookup: {
    method: "POST",
    path: "/api/topics/private/lookup",
    body: privateLobbyLookupBodySchema,
    response: privateLobbyPreviewSchema,
    errors: { 404: errorSchema },
  },
  joinByCode: {
    method: "POST",
    path: "/api/topics/join-code",
    body: joinCodeBodySchema,
    response: joinResultSchema,
    errors: {
      404: errorSchema,
      409: z.union([
        sideUnavailableErrorSchema,
        roundAlreadyStartedErrorSchema,
      ]),
    },
  },
  join: {
    method: "POST",
    path: "/api/topics/:topicId/join",
    params: topicParamsSchema,
    body: joinBodySchema,
    response: joinResultSchema,
    errors: {
      401: errorSchema,
      403: errorSchema,
      404: errorSchema,
      409: z.union([
        sideUnavailableErrorSchema,
        roundAlreadyStartedErrorSchema,
      ]),
    },
  },
  closeLobby: {
    method: "POST",
    path: "/api/topics/:topicId/close",
    params: topicParamsSchema,
    body: closeLobbyBodySchema,
    response: healthSchema,
    errors: { 401: errorSchema, 403: errorSchema, 404: errorSchema },
  },
  leave: {
    method: "POST",
    path: "/api/topics/:topicId/leave",
    params: topicParamsSchema,
    body: leaveBodySchema,
    response: healthSchema,
    errors: { 401: errorSchema, 404: errorSchema },
  },
} as const;

export type TopicStatus = z.output<typeof topicStatusSchema>;
export type PublicLobby = z.output<typeof publicLobbySchema>;
export type AdminLobby = z.output<typeof adminLobbySchema>;
export type LobbyCreateInput = z.output<typeof lobbyCreateBodySchema>;
export type LobbyParticipant = z.output<typeof lobbyParticipantSchema>;
export type JoinInput = z.output<typeof joinBodySchema>;
export type StartDebateInput = z.output<typeof startDebateBodySchema>;
export type StartDebateResult = z.output<typeof startDebateResultSchema>;
export type PrivateLobbyPreview = z.output<typeof privateLobbyPreviewSchema>;
export type JoinByCodeInput = z.output<typeof joinCodeBodySchema>;
export type JoinResult = z.output<typeof joinResultSchema>;
export type SideUnavailableError = z.output<typeof sideUnavailableErrorSchema>;
export type ChatMessage = z.output<typeof chatMessageSchema>;
export type Reaction = z.output<typeof reactionSchema>;
export type SendChatMessageInput = z.output<typeof sendChatMessageBodySchema>;
