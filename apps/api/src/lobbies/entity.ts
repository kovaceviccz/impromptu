import type { RoundPrompt } from "../topics/contract.js";
import type { Voting } from "./voting.js";
import { EntitySchema } from "@mikro-orm/core";

import type { LobbyTag, TopicCategory } from "../topics/contract.js";
import type { LobbyState } from "./contract.js";
import type { SpeakingTurns } from "../topics/turns.js";

export class PrivateLobbyEntity {
  id!: string;
  topicId!: string;
  name!: string;
  side0!: string | null;
  side1!: string | null;
  category!: TopicCategory;
  tags!: LobbyTag[];
  visibility!: "public" | "private";
  state!: LobbyState;
  roundId!: string | null;
  currentPrompt!: RoundPrompt | null;
  roundEndsAt!: Date | null;
  turns!: SpeakingTurns | null;
  voting!: Voting | null;
  codeHash!: string | null;
  creatorIdentity!: string;
  createdAt!: Date;
  expiresAt!: Date | null;
}

export const PrivateLobbySchema = new EntitySchema<PrivateLobbyEntity>({
  class: PrivateLobbyEntity,
  tableName: "private_lobby",
  checks: [
    {
      name: "private_lobby_state_check",
      expression:
        "state in ('WAITING', 'DEBATE_IN_PROGRESS', 'VOTING', 'ENDED')",
    },
    {
      name: "private_lobby_visibility_check",
      expression: "visibility in ('public', 'private')",
    },
    {
      name: "private_lobby_code_visibility_check",
      expression:
        "(visibility = 'private' and code_hash is not null) or (visibility = 'public' and code_hash is null)",
    },
    {
      name: "private_lobby_tags_check",
      expression: `tags <@ array['Casual', 'Serious', 'Beginner-friendly', 'Competitive', 'Educational', 'Open-minded']::text[]`,
    },
    {
      name: "private_lobby_category_check",
      expression: `category in ('Philosophy', 'Society', 'Sports', 'Music', 'Entertainment', 'Miscellaneous')`,
    },
  ],
  indexes: [
    {
      name: "private_lobby_expires_at_idx",
      properties: ["expiresAt"],
      where: "expires_at is not null",
    },
  ],
  uniques: [
    {
      name: "private_lobby_created_topic_name_key",
      expression:
        'create unique index "private_lobby_created_topic_name_key" on "private_lobby" (lower("name")) where "topic_id" = "id"::text',
    },
  ],
  properties: {
    id: { type: "uuid", primary: true },
    topicId: { type: "string", fieldName: "topic_id", columnType: "text" },
    name: { type: "string", columnType: "text" },
    side0: {
      type: "string",
      fieldName: "side_0",
      columnType: "text",
      nullable: true,
    },
    side1: {
      type: "string",
      fieldName: "side_1",
      columnType: "text",
      nullable: true,
    },
    category: {
      type: "string",
      columnType: "text",
      defaultRaw: "'Miscellaneous'",
    },
    tags: {
      type: "string",
      array: true,
      columnType: "text[]",
      defaultRaw: "'{}'",
    },
    visibility: { type: "string", columnType: "text", defaultRaw: "'private'" },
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
    codeHash: {
      type: "string",
      fieldName: "code_hash",
      columnType: "char(64)",
      unique: "private_lobby_code_hash_key",
      nullable: true,
    },
    creatorIdentity: { type: "uuid", fieldName: "creator_identity" },
    createdAt: {
      type: Date,
      fieldName: "created_at",
      defaultRaw: "now()",
    },
    expiresAt: {
      type: Date,
      fieldName: "expires_at",
      nullable: true,
    },
  },
});
