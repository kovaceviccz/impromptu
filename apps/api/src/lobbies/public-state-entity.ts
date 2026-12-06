import type { RoundPrompt } from "../topics/contract.js";
import type { Voting } from "./voting.js";
import { EntitySchema } from "@mikro-orm/core";

import type { LobbyState } from "./contract.js";
import type { SpeakingTurns } from "../topics/turns.js";

export class PublicLobbyStateEntity {
  topicId!: string;
  sessionId!: string | null;
  emptySince!: Date | null;
  hostIdentity!: string | null;
  state!: LobbyState;
  roundId!: string | null;
  currentPrompt!: RoundPrompt | null;
  roundEndsAt!: Date | null;
  turns!: SpeakingTurns | null;
  voting!: Voting | null;
}

export const PublicLobbyStateSchema = new EntitySchema<PublicLobbyStateEntity>({
  class: PublicLobbyStateEntity,
  tableName: "public_lobby_state",
  checks: [
    {
      name: "public_lobby_state_state_check",
      expression:
        "state in ('EMPTY', 'WAITING', 'DEBATE_IN_PROGRESS', 'VOTING', 'ENDED')",
    },
  ],
  properties: {
    topicId: {
      type: "string",
      fieldName: "topic_id",
      columnType: "text",
      primary: true,
    },
    sessionId: { type: "uuid", fieldName: "session_id", nullable: true },
    emptySince: { type: Date, fieldName: "empty_since", nullable: true },
    hostIdentity: {
      type: "uuid",
      fieldName: "host_identity",
      nullable: true,
    },
    currentPrompt: {
      type: "json",
      columnType: "jsonb",
      fieldName: "current_prompt",
      nullable: true,
    },
    voting: { type: "json", columnType: "jsonb", nullable: true },
    roundId: { type: "uuid", fieldName: "round_id", nullable: true },
    roundEndsAt: { type: Date, fieldName: "round_ends_at", nullable: true },
    turns: { type: "json", columnType: "jsonb", nullable: true },
    state: {
      type: "string",
      columnType: "text",
      defaultRaw: "'WAITING'",
    },
  },
});
