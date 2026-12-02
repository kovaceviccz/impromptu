import { DEMO_HOST_ID, seedDemoAccounts } from "../accounts/seed-demo.js";
import { pathToFileURL } from "node:url";

import { PrivateLobbyEntity } from "../lobbies/entity.js";
import { openDatabase } from "../database.js";
import { hashLobbyCode } from "../lobbies/codes.js";
import { createPostgresPrivateLobbyStore } from "../lobbies/postgres-store.js";
import type { PrivateLobbyRecord } from "../lobbies/store.js";

const removedPublicDemoId = "b9f857ae-9aa5-43d8-a285-75f2c8ff3c17";
const privateId = "611d53c8-b130-4cf4-bb73-3b3375101224";

export const demoTopicDefinitions = [
  {
    id: privateId,
    name: "Demo: Should public transit be free?",
    side0: "Yes: everyone benefits from access",
    side1: "No: riders should share the cost",
    category: "Society",
    tags: ["Serious"],
    visibility: "private",
  },
] satisfies Pick<
  PrivateLobbyRecord,
  "id" | "name" | "side0" | "side1" | "category" | "tags" | "visibility"
>[];

export async function seedDemoTopics(databaseUrl: string, privateCode: string) {
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(privateCode)) {
    throw new Error("DEMO_PRIVATE_CODE must be eight unambiguous characters.");
  }
  const orm = await openDatabase(databaseUrl);
  try {
    await seedDemoAccounts(orm);
    const store = createPostgresPrivateLobbyStore(orm);
    const removedPublicDemo = await store.findById(removedPublicDemoId);
    if (removedPublicDemo) {
      if (
        removedPublicDemo.topicId !== removedPublicDemoId ||
        removedPublicDemo.name !== "Demo: Should AI judge debates?"
      ) {
        throw new Error(
          `Existing lobby ${removedPublicDemoId} does not match the removed demo topic.`,
        );
      }
      await store.delete(removedPublicDemoId);
    }
    const topics: (PrivateLobbyRecord & { name: string })[] =
      demoTopicDefinitions.map((topic) => ({
        ...topic,
        topicId: topic.id,
        state: "WAITING",
        codeHash:
          topic.visibility === "private" ? hashLobbyCode(privateCode) : null,
        creatorIdentity: DEMO_HOST_ID,
        createdAt: new Date(),
        expiresAt: null,
      }));
    for (const topic of topics) {
      const existing = await store.findById(topic.id);
      if (existing) {
        if (
          existing.topicId !== topic.topicId ||
          existing.name !== topic.name ||
          existing.visibility !== topic.visibility ||
          existing.codeHash !== topic.codeHash
        ) {
          throw new Error(`Existing demo topic ${topic.id} does not match.`);
        }
        if (
          existing.creatorIdentity !== topic.creatorIdentity ||
          existing.category !== topic.category ||
          JSON.stringify(existing.tags ?? []) !== JSON.stringify(topic.tags)
        ) {
          await orm.em.fork().nativeUpdate(
            PrivateLobbyEntity,
            { id: topic.id },
            {
              creatorIdentity: topic.creatorIdentity,
              category: topic.category,
              tags: topic.tags,
            },
          );
        }
        continue;
      }
      if (await store.hasCreatedName(topic.name)) {
        throw new Error(`Topic ${topic.name} already exists with another ID.`);
      }
      await store.create(topic);
    }
  } finally {
    await orm.close(true);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const databaseUrl = process.env.DATABASE_URL;
  const privateCode = process.env.DEMO_PRIVATE_CODE;
  if (!databaseUrl || !privateCode) {
    throw new Error("DATABASE_URL and DEMO_PRIVATE_CODE are required.");
  }
  await seedDemoTopics(databaseUrl, privateCode);
}
