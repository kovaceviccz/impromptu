import { EntitySchema } from "@mikro-orm/core";

import { AccountEntity } from "../accounts/entity.js";

export class ReportEntity {
  id!: string;
  targetType!: "lobby" | "user";
  targetId!: string;
  targetName!: string;
  reason!: string;
  details!: string;
  reporter!: AccountEntity | null;
  createdAt!: Date;
  archivedAt!: Date | null;
}

export const ReportSchema = new EntitySchema<ReportEntity>({
  class: ReportEntity,
  tableName: "user_report",
  checks: [
    {
      name: "user_report_target_type_check",
      expression: "target_type in ('lobby', 'user')",
    },
  ],
  indexes: [
    {
      name: "user_report_archived_at_created_at_idx",
      properties: ["archivedAt", "createdAt"],
    },
  ],
  properties: {
    id: { type: "uuid", primary: true },
    targetType: {
      type: "string",
      fieldName: "target_type",
      columnType: "text",
    },
    targetId: { type: "string", fieldName: "target_id", columnType: "text" },
    targetName: {
      type: "string",
      fieldName: "target_name",
      columnType: "text",
    },
    reason: { type: "string", columnType: "text" },
    details: {
      type: "string",
      columnType: "text",
      defaultRaw: "''",
    },
    reporter: {
      kind: "m:1",
      entity: () => AccountEntity,
      fieldName: "reporter_id",
      nullable: true,
      deleteRule: "set null",
      foreignKeyName: "user_report_reporter_id_foreign",
    },
    createdAt: { type: Date, fieldName: "created_at", defaultRaw: "now()" },
    archivedAt: { type: Date, fieldName: "archived_at", nullable: true },
  },
});
