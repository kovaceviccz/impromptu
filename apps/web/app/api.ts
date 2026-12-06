import {
  apiContract,
  chatMessageSchema,
  errorSchema,
  formErrorSchema,
  type JoinByCodeInput,
  type JoinInput,
  type LoginInput,
  type LobbyCreateInput,
  type AdminLobby,
  type Report,
  type RegisterInput,
  type RoundPrompt,
  type StartDebateInput,
  type TopicPrompt,
  type UpdateAccountInput,
  type UpdateAvatarInput,
  type ReactionEmoji,
} from "@impromptu/api/contracts";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fieldErrors: Record<string, string> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function readResponse<T>(
  response: Response,
  schema: { parse(value: unknown): T },
): Promise<T> {
  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const formError = formErrorSchema.safeParse(payload);
    if (formError.success) {
      throw new ApiError(
        formError.data.message,
        response.status,
        formError.data.fieldErrors,
      );
    }
    const error = errorSchema.safeParse(payload);
    throw new ApiError(
      error.success ? error.data.message : "The request failed",
      response.status,
    );
  }

  return schema.parse(payload);
}

function postJson(path: string, body?: unknown) {
  return fetch(path, {
    method: "POST",
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function getTopics() {
  const response = await fetch(apiContract.topics.path, {
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.topics.response);
}

export async function getPrompts(signal?: AbortSignal) {
  const response = await fetch(apiContract.prompts.path, {
    signal,
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.prompts.response);
}

export async function submitReport(input: {
  targetType: "lobby" | "user";
  targetId: string;
  targetName: string;
  reason: string;
  details: string;
}) {
  return readResponse(
    await postJson(apiContract.submitReport.path, input),
    apiContract.submitReport.response,
  );
}

export async function getAdminReports(): Promise<Report[]> {
  const response = await fetch(apiContract.adminReports.path, {
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.adminReports.response);
}

export async function archiveReport(reportId: string) {
  const path = apiContract.archiveReport.path.replace(
    ":reportId",
    encodeURIComponent(reportId),
  );
  return readResponse(await postJson(path), apiContract.archiveReport.response);
}

export async function getAdminAccounts() {
  const response = await fetch(apiContract.adminAccounts.path, {
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.adminAccounts.response);
}

export async function disableAccount(accountId: string) {
  const path = apiContract.disableAccount.path.replace(
    ":accountId",
    encodeURIComponent(accountId),
  );
  return readResponse(
    await postJson(path),
    apiContract.disableAccount.response,
  );
}

export async function enableAccount(accountId: string) {
  const path = apiContract.enableAccount.path.replace(
    ":accountId",
    encodeURIComponent(accountId),
  );
  return readResponse(await postJson(path), apiContract.enableAccount.response);
}

export async function getAdminLobbies(): Promise<AdminLobby[]> {
  const response = await fetch(apiContract.adminLobbies.path, {
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.adminLobbies.response);
}

export async function closeAdminLobby(lobbyId: string) {
  const path = apiContract.closeAdminLobby.path.replace(
    ":lobbyId",
    encodeURIComponent(lobbyId),
  );
  return readResponse(
    await postJson(path),
    apiContract.closeAdminLobby.response,
  );
}

export async function createPrompt(input: Omit<TopicPrompt, "id">) {
  return readResponse(
    await postJson(apiContract.createPrompt.path, input),
    apiContract.createPrompt.response,
  );
}

export async function updatePrompt(
  promptId: string,
  input: Omit<TopicPrompt, "id">,
) {
  const path = apiContract.updatePrompt.path.replace(
    ":promptId",
    encodeURIComponent(promptId),
  );
  return readResponse(
    await fetch(path, {
      method: apiContract.updatePrompt.method,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    }),
    apiContract.updatePrompt.response,
  );
}

export async function deletePrompt(promptId: string) {
  const path = apiContract.deletePrompt.path.replace(
    ":promptId",
    encodeURIComponent(promptId),
  );
  return readResponse(
    await fetch(path, {
      method: apiContract.deletePrompt.method,
      headers: { accept: "application/json" },
    }),
    apiContract.deletePrompt.response,
  );
}

export async function getPublicLobbies() {
  const response = await fetch(apiContract.publicLobbies.path, {
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.publicLobbies.response);
}

export async function createLobby(input: LobbyCreateInput) {
  const response = await postJson(apiContract.createLobby.path, input);
  return readResponse(response, apiContract.createLobby.response);
}

export async function lookupPrivateLobby(code: string) {
  const response = await postJson(apiContract.privateLobbyLookup.path, {
    code,
  });
  return readResponse(response, apiContract.privateLobbyLookup.response);
}

export async function joinTopicByCode(input: JoinByCodeInput) {
  const response = await postJson(apiContract.joinByCode.path, input);
  if (response.status === 409) {
    const payload: unknown = await response.json().catch(() => null);
    return apiContract.joinByCode.errors[409].parse(payload);
  }
  return readResponse(response, apiContract.joinByCode.response);
}

export async function joinTopic(topicId: string, input: JoinInput) {
  const path = apiContract.join.path.replace(
    ":topicId",
    encodeURIComponent(topicId),
  );
  const response = await postJson(path, input);
  if (response.status === 409) {
    const payload: unknown = await response.json().catch(() => null);
    return apiContract.join.errors[409].parse(payload);
  }
  return readResponse(response, apiContract.join.response);
}

export async function setDebaterReadiness(
  topicId: string,
  input: {
    lobbyId: string;
    token: string;
    roundId: string | null;
    version: string;
    ready: boolean;
  },
) {
  return readResponse(
    await postJson(
      apiContract.setReadiness.path.replace(
        ":topicId",
        encodeURIComponent(topicId),
      ),
      input,
    ),
    apiContract.setReadiness.response,
  );
}

export async function changeRoundPrompt(
  topicId: string,
  input: {
    lobbyId: string;
    token: string;
    roundId: string | null;
    prompt: RoundPrompt;
  },
) {
  return readResponse(
    await postJson(
      apiContract.changePrompt.path.replace(
        ":topicId",
        encodeURIComponent(topicId),
      ),
      input,
    ),
    apiContract.changePrompt.response,
  );
}

export async function prepareNextRound(
  topicId: string,
  input: { lobbyId: string; token: string; roundId: string },
) {
  return readResponse(
    await postJson(
      apiContract.prepareNextRound.path.replace(
        ":topicId",
        encodeURIComponent(topicId),
      ),
      input,
    ),
    apiContract.prepareNextRound.response,
  );
}

export async function endRound(
  topicId: string,
  input: { lobbyId: string; token: string; roundId: string },
) {
  const response = await postJson(
    apiContract.endRound.path.replace(":topicId", encodeURIComponent(topicId)),
    input,
  );
  return readResponse(response, apiContract.endRound.response);
}

export async function startDebate(topicId: string, input: StartDebateInput) {
  const path = apiContract.startDebate.path.replace(
    ":topicId",
    encodeURIComponent(topicId),
  );
  const response = await postJson(path, input);
  return readResponse(response, apiContract.startDebate.response);
}

export async function closeLobby(
  topicId: string,
  lobbyId: string,
  token: string,
) {
  const path = apiContract.closeLobby.path.replace(
    ":topicId",
    encodeURIComponent(topicId),
  );
  const response = await postJson(path, { lobbyId, token });
  return readResponse(response, apiContract.closeLobby.response);
}

export async function leaveTopic(
  topicId: string,
  lobbyId: string,
  token: string,
) {
  const path = apiContract.leave.path.replace(
    ":topicId",
    encodeURIComponent(topicId),
  );
  const response = await postJson(path, { lobbyId, token });
  return readResponse(response, apiContract.leave.response);
}

export async function register(input: RegisterInput) {
  const response = await postJson(apiContract.register.path, input);
  return readResponse(response, apiContract.register.response);
}

export async function login(input: LoginInput) {
  const response = await postJson(apiContract.login.path, input);
  return readResponse(response, apiContract.login.response);
}

export async function logout() {
  const response = await postJson(apiContract.logout.path);
  return readResponse(response, apiContract.logout.response);
}

export async function getSession() {
  const response = await fetch(apiContract.session.path, {
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.session.response);
}

export async function getAccount() {
  const response = await fetch(apiContract.account.path, {
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.account.response);
}

export async function getAccountStatistics() {
  const response = await fetch(apiContract.accountStatistics.path, {
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.accountStatistics.response);
}

export async function updateAccount(input: UpdateAccountInput) {
  const response = await fetch(apiContract.updateAccount.path, {
    method: apiContract.updateAccount.method,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(input),
  });
  return readResponse(response, apiContract.updateAccount.response);
}

export async function updateAvatar(input: UpdateAvatarInput) {
  const response = await fetch(apiContract.updateAvatar.path, {
    method: apiContract.updateAvatar.method,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(input),
  });
  return readResponse(response, apiContract.updateAvatar.response);
}

export async function deleteAccount() {
  const response = await fetch(apiContract.deleteAccount.path, {
    method: apiContract.deleteAccount.method,
    headers: { accept: "application/json" },
  });
  return readResponse(response, apiContract.deleteAccount.response);
}

export async function getRoomParticipants(join: {
  topicId: string;
  lobbyId: string;
  token: string;
}) {
  const path = apiContract.roomParticipants.path.replace(
    ":topicId",
    encodeURIComponent(join.topicId),
  );
  const response = await postJson(path, {
    lobbyId: join.lobbyId,
    token: join.token,
  });
  return readResponse(response, apiContract.roomParticipants.response);
}

export async function sendRoomChatMessage(input: {
  topicId: string;
  lobbyId: string;
  token: string;
  message: string;
}) {
  const path = apiContract.sendChatMessage.path.replace(
    ":topicId",
    encodeURIComponent(input.topicId),
  );
  const response = await postJson(path, {
    lobbyId: input.lobbyId,
    token: input.token,
    message: input.message,
  });
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const moderationError =
      apiContract.sendChatMessage.errors[400].safeParse(payload);
    if (moderationError.success) {
      throw new ApiError(moderationError.data.message, response.status);
    }
    const error = errorSchema.safeParse(payload);
    throw new ApiError(
      error.success ? error.data.message : "Message could not be sent.",
      response.status,
    );
  }
  return chatMessageSchema.parse(await response.json());
}

export async function sendRoomReaction(input: {
  topicId: string;
  lobbyId: string;
  token: string;
  emoji: ReactionEmoji;
}) {
  const path = apiContract.sendReaction.path.replace(
    ":topicId",
    encodeURIComponent(input.topicId),
  );
  const response = await postJson(path, {
    lobbyId: input.lobbyId,
    token: input.token,
    emoji: input.emoji,
  });
  return readResponse(response, apiContract.sendReaction.response);
}

export async function submitVote(
  topicId: string,
  input: {
    lobbyId: string;
    token: string;
    roundId: string;
    choice: "0" | "1" | null;
  },
) {
  return readResponse(
    await postJson(
      apiContract.submitVote.path.replace(
        ":topicId",
        encodeURIComponent(topicId),
      ),
      input,
    ),
    apiContract.submitVote.response,
  );
}

export async function contractPost<T>(
  contract: { path: string; response: { parse(value: unknown): T } },
  body: unknown,
  topicId?: string,
) {
  return readResponse(
    await postJson(
      contract.path.replace(":topicId", encodeURIComponent(topicId ?? "")),
      body,
    ),
    contract.response,
  );
}

export async function updateRoomChatMessage(input: {
  topicId: string;
  lobbyId: string;
  token: string;
  messageId: string;
  action: "edit" | "delete";
  message?: string;
}) {
  const path = apiContract.updateChatMessage.path
    .replace(":topicId", encodeURIComponent(input.topicId))
    .replace(":messageId", encodeURIComponent(input.messageId));
  return readResponse(
    await postJson(path, {
      lobbyId: input.lobbyId,
      token: input.token,
      action: input.action,
      ...(input.message === undefined ? {} : { message: input.message }),
    }),
    chatMessageSchema,
  );
}

export async function getPreparation(
  kind: import("@impromptu/api/contracts").PreparationKind,
) {
  const response = await fetch(
    apiContract.preparation.path.replace(":kind", kind),
    { cache: "no-store" },
  );
  if (response.status === 401) return null;
  return readResponse(response, apiContract.preparation.response);
}

export async function savePreparation(
  kind: import("@impromptu/api/contracts").PreparationKind,
  input: unknown,
) {
  const body = apiContract.savePreparation.body.parse(input);
  return readResponse(
    await postJson(
      apiContract.savePreparation.path.replace(":kind", kind),
      body,
    ),
    apiContract.savePreparation.response,
  );
}
