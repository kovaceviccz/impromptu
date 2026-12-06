import { MikroORM } from "@mikro-orm/postgresql";
import { expect, it } from "vitest";
import { AccountSchema } from "../accounts/entity.js";
import { Migration20261202000000 } from "../migrations/Migration20261202000000.js";
import { PreparationSchema } from "./entity.js";

it("keeps the account foreign key consistent with the applied migration", async () => {
  const orm = await MikroORM.init({
    dbName: "preparation_schema_test",
    entities: [AccountSchema, PreparationSchema],
  });
  try {
    const migration = new Migration20261202000000(
      orm.em.getDriver(),
      orm.config,
    );
    migration.up();
    const foreignKey = migration
      .getQueries()
      .find(
        (sql) =>
          typeof sql === "string" && sql.includes('foreign key ("account_id")'),
      );
    expect(foreignKey).toBeDefined();
    const schema = await orm.schema.getCreateSchemaSQL();
    expect(schema).toContain(foreignKey);
  } finally {
    await orm.close(true);
  }
});
