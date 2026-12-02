import { accountContracts } from "./accounts/contract.js";
import { healthContract } from "./health/contract.js";
import { topicContracts } from "./topics/contract.js";
import { reportContracts } from "./reports/contract.js";

export {
  forgotPasswordBodySchema,
  resetPasswordBodySchema,
  firstFieldErrors,
  accountStatisticsSchema,
  formErrorSchema,
  loginBodySchema,
  registerBodySchema,
  updateAccountBodySchema,
  type Account,
  type AccountStatistics,
  type FormError,
  type LoginInput,
  type RegisterInput,
  type UpdateAccountInput,
} from "./accounts/contract.js";
export { type LobbyState } from "./lobbies/contract.js";
export {
  errorSchema,
  chatMessageSchema,
  joinBodySchema,
  joinResultSchema,
  lobbyCreateBodySchema,
  startDebateBodySchema,
  startDebateResultSchema,
  sideUnavailableErrorSchema,
  type JoinInput,
  type JoinByCodeInput,
  type JoinResult,
  type RoundResults,
  lobbyTags,
  type LobbyCreateInput,
  type LobbyTag,
  topicCategories,
  type TopicCategory,
  type LobbyParticipant,
  type PublicLobby,
  type AdminLobby,
  type PrivateLobbyPreview,
  type SideUnavailableError,
  type StartDebateInput,
  type StartDebateResult,
  topicPresets,
  topicPromptSchema,
  topicPromptInputSchema,
  type TopicPrompt,
  type TopicPreset,
  type TopicStatus,
  type ChatMessage,
  type SendChatMessageInput,
} from "./topics/contract.js";
export {
  reportSchema,
  submitReportBodySchema,
  type Report,
  type SubmitReportInput,
} from "./reports/contract.js";

export const PRODUCT = {
  name: "impromptu",
  domain: "impromptu.social",
} as const;

export const apiContract = {
  health: healthContract,
  ...accountContracts,
  ...topicContracts,
  ...reportContracts,
} as const;
