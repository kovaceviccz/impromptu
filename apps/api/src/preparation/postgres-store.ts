import type { MikroORM } from "@mikro-orm/postgresql";
import type { PreparationStore, StoredPreparation } from "./store.js";
export function createPostgresPreparationStore(
  orm: MikroORM,
): PreparationStore {
  return {
    async read(accountId, kind) {
      const rows: StoredPreparation[] = await orm.em
        .fork()
        .getConnection()
        .execute(
          'select "revision", "items" from "preparation_library" where "account_id" = ? and "kind" = ?',
          [accountId, kind],
        );
      return rows[0] ?? { revision: 0, items: [] };
    },
    async save(accountId, kind, revision, items) {
      // The revision predicate is checked by PostgreSQL in the same atomic write.
      // Updates cannot recreate deleted rows or overwrite another device's work.
      const connection = orm.em.fork().getConnection();
      const rows: StoredPreparation[] =
        revision === 0
          ? await connection.execute(
              'insert into "preparation_library" ("account_id", "kind", "revision", "items") values (?, ?, 1, ?::jsonb) on conflict do nothing returning "revision", "items"',
              [accountId, kind, JSON.stringify(items)],
            )
          : await connection.execute(
              'update "preparation_library" set "items" = ?::jsonb, "revision" = "revision" + 1 where "account_id" = ? and "kind" = ? and "revision" = ? returning "revision", "items"',
              [JSON.stringify(items), accountId, kind, revision],
            );
      return rows[0];
    },
  };
}
