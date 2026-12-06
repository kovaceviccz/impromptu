import { PreparationSchema } from "./preparation/entity.js";
import { fileURLToPath } from "node:url";

import { Migrator } from "@mikro-orm/migrations";
import { MikroORM } from "@mikro-orm/postgresql";

import { AccountSchema, AccountSessionSchema } from "./accounts/entity.js";
import { CompletedRoundSchema } from "./lobbies/history-entity.js";
import { PrivateLobbySchema } from "./lobbies/entity.js";
import { PublicLobbyStateSchema } from "./lobbies/public-state-entity.js";
import { DebateResultSchema } from "./statistics/entity.js";
import { TopicPromptSchema } from "./topics/prompt-entity.js";
import { ReportSchema } from "./reports/entity.js";

/** Opens the PostgreSQL connection shared by every persistent feature. */
export async function openDatabase(databaseUrl: string) {
  const connectionUrl = new URL(databaseUrl);
  const sslMode = connectionUrl.searchParams.get("sslmode");
  return MikroORM.init({
    clientUrl: databaseUrl,
    driverOptions: {
      connectionTimeoutMillis: 5000,
      ssl:
        sslMode === "require" ||
        sslMode === "verify-ca" ||
        sslMode === "verify-full"
          ? { rejectUnauthorized: true }
          : false,
      enableChannelBinding:
        connectionUrl.searchParams.get("channel_binding") === "require",
    },
    entities: [
      AccountSchema,
      AccountSessionSchema,
      PrivateLobbySchema,
      PublicLobbyStateSchema,
      CompletedRoundSchema,
      DebateResultSchema,
      PreparationSchema,
      TopicPromptSchema,
      ReportSchema,
    ],
    extensions: [Migrator],
    migrations: {
      path: fileURLToPath(new URL("./migrations", import.meta.url)),
      snapshotOnMigrate: false,
      transactional: true,
    },
  });
}

export async function migrateDatabase(databaseUrl: string) {
  const orm = await openDatabase(databaseUrl);
  try {
    await orm.migrator.up();
  } finally {
    await orm.close(true);
  }
}
