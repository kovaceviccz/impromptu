import { EntitySchema } from "@mikro-orm/core";
import { AccountEntity } from "../accounts/entity.js";
import type { PreparationItems, PreparationKind } from "./contract.js";
export class PreparationEntity {
  account!: AccountEntity;
  kind!: PreparationKind;
  revision!: number;
  items!: PreparationItems;
}
export const PreparationSchema = new EntitySchema<PreparationEntity>({
  class: PreparationEntity,
  tableName: "preparation_library",
  properties: {
    account: {
      kind: "m:1",
      entity: () => AccountEntity,
      fieldName: "account_id",
      primary: true,
      deleteRule: "cascade",
      updateRule: "cascade",
    },
    kind: { type: "string", columnType: "text", primary: true },
    revision: { type: "integer" },
    items: { type: "json", columnType: "jsonb" },
  },
});
