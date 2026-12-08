import { demoResetContract } from "./demo-reset/contract.js";
export {
  demoResetEventSchema,
  type DemoResetEvent,
} from "./demo-reset/contract.js";
import { preparationContracts } from "./preparation/contract.js";
export {
  preparationCollectionSchema,
  preparationNoteSchema,
  preparationEvidenceSchema,
  type PreparationKind,
  type PreparationCollection,
} from "./preparation/contract.js";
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
  updateAvatarBodySchema,
  type UpdateAvatarInput,
  type Account,
  type AccountStatistics,
  type FormError,
  type LoginInput,
  type RegisterInput,
  type UpdateAccountInput,
} from "./accounts/contract.js";
export {
  AVATAR_ATTRIBUTE,
  avatarColors,
  avatarIcons,
  parseAvatar,
  type Avatar,
  type AvatarColor,
  type AvatarIcon,
} from "./accounts/avatar.js";
export {
  speakingTurnAt,
  turnLengthOptions,
  DEFAULT_TURN_SECONDS,
  type SpeakingTurn,
  type SpeakingTurns,
} from "./topics/turns.js";
export { type LobbyState } from "./lobbies/contract.js";
export { type CompletedRound } from "./lobbies/history.js";
export {
  errorSchema,
  chatMessageSchema,
  reactionEmojis,
  reactionSchema,
  type Reaction,
  type ReactionEmoji,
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
  roundPromptSchema,
  type RoundPrompt,
  type DebaterReadiness,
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
  demoReset: demoResetContract,
  ...accountContracts,
  ...preparationContracts,
  ...topicContracts,
  ...reportContracts,
} as const;
