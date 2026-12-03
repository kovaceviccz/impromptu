import { EntitySchema } from "@mikro-orm/core";

import type { CompletedRound } from "./history.js";

export class CompletedRoundEntity {
  roundId!: string;
  lobbyId!: string;
  completedAt!: Date;
  summary!: CompletedRound;
}

export const CompletedRoundSchema = new EntitySchema<CompletedRoundEntity>({
  class: CompletedRoundEntity,
  tableName: "lobby_round_history",
  indexes: [
    {
      name: "lobby_round_history_lobby_order",
      properties: ["lobbyId", "completedAt", "roundId"],
    },
  ],
  properties: {
    roundId: {
      type: "string",
      columnType: "text",
      fieldName: "round_id",
      primary: true,
    },
    lobbyId: { type: "string", columnType: "text", fieldName: "lobby_id" },
    completedAt: {
      type: Date,
      columnType: "timestamptz",
      fieldName: "completed_at",
    },
    summary: { type: "json", columnType: "jsonb" },
  },
});
