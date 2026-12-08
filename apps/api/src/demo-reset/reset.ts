import { randomUUID } from "node:crypto";
import type { MikroORM } from "@mikro-orm/postgresql";
import { DataPacket_Kind, RoomServiceClient } from "livekit-server-sdk";
import { AccountEntity } from "../accounts/entity.js";
import { DEMO_HOST_ID, seedDemoAccounts } from "../accounts/seed-demo.js";
import { hashLobbyCode } from "../lobbies/codes.js";
import { PrivateLobbyEntity } from "../lobbies/entity.js";
import { PublicLobbyStateEntity } from "../lobbies/public-state-entity.js";
import { TopicPromptEntity } from "../topics/prompt-entity.js";
import { topics, topicPresets } from "../topics/data.js";
import { demoTopicDefinitions } from "../topics/seed-demo.js";

export function createDemoReset(options: {
  orm: MikroORM;
  livekitUrl: string;
  livekitKey: string;
  livekitSecret: string;
  mailpitUrl: string;
  adminEmails: string[];
  mailboxAccountIds: string[];
  includeAdmin: boolean;
}) {
  const rooms = new RoomServiceClient(
    options.livekitUrl,
    options.livekitKey,
    options.livekitSecret,
  );
  return async (
    report: (message: string) => void,
    resetRuntime: () => Promise<void>,
  ) => {
    report("Stopping old round timers and releasing room reservations…");
    await resetRuntime();
    report("Disconnecting LiveKit debate rooms…");
    for (const room of await rooms.listRooms()) {
      if (!room.name.startsWith("debate-")) continue;
      await rooms.sendData(
        room.name,
        Buffer.from(JSON.stringify({ type: "lobby-closed" })),
        DataPacket_Kind.RELIABLE,
        { topic: "impromptu.lobby" },
      );
      await rooms.deleteRoom(room.name);
    }
    report("Restoring demo accounts, prompts, and lobbies in PostgreSQL…");
    await options.orm.em.fork().transactional(async (em) => {
      // Keep migration history and the configured operator/mailbox identities.
      await em.execute(
        "truncate account_session, preparation_library, user_report, debate_result, lobby_round_history, private_lobby, public_lobby_state, topic_prompt",
      );
      await em.nativeDelete(AccountEntity, {
        id: { $nin: options.mailboxAccountIds },
        email: { $nin: options.adminEmails },
      });
      await seedDemoAccounts(em, options.includeAdmin);
      await em.nativeUpdate(
        AccountEntity,
        { id: { $in: [DEMO_HOST_ID, "d3000000-0000-4000-8000-000000000002"] } },
        {
          disabledAt: null,
          resetHash: null,
          resetExpiresAt: null,
          avatarIcon: null,
          avatarColor: null,
        },
      );
      await em.insertMany(
        TopicPromptEntity,
        topicPresets.map((prompt) => ({ ...prompt, sides: [...prompt.sides] })),
      );
      await em.insertMany(
        PublicLobbyStateEntity,
        topics.map((topic) => ({
          topicId: topic.id,
          sessionId: randomUUID(),
          emptySince: null,
          hostIdentity: null,
          state: "WAITING" as const,
          roundId: null,
          currentPrompt: {
            title: topic.title,
            sides: [...topic.sides] as [string, string],
            category: topic.category,
          },
          roundEndsAt: null,
          turns: null,
          voting: null,
        })),
      );
      await em.insertMany(
        PrivateLobbyEntity,
        demoTopicDefinitions.map((topic) => {
          // Fresh IDs stop a saved pre-reset room URL from reopening a demo session.
          const id = randomUUID();
          return {
            ...topic,
            id,
            topicId: id,
            state: "WAITING" as const,
            roundId: null,
            currentPrompt: null,
            roundEndsAt: null,
            turns: null,
            voting: null,
            codeHash:
              topic.visibility === "private" ? hashLobbyCode("DEBATE26") : null,
            creatorIdentity: DEMO_HOST_ID,
            createdAt: new Date(),
            expiresAt: null,
          };
        }),
      );
    });
    report("Clearing the captured email inbox…");
    const mailbox = new URL("/mail/api/v1/messages", options.mailpitUrl);
    const cleared = await fetch(mailbox, {
      method: "DELETE",
      signal: AbortSignal.timeout(10000),
    });
    if (!cleared.ok)
      throw new Error(`Mailbox cleanup returned HTTP ${cleared.status}`);
    const check = await fetch(mailbox, { signal: AbortSignal.timeout(10000) });
    if (!check.ok)
      throw new Error(`Mailbox check returned HTTP ${check.status}`);
    const inbox: unknown = await check.json();
    if (
      !inbox ||
      typeof inbox !== "object" ||
      !("total" in inbox) ||
      inbox.total !== 0
    )
      throw new Error("Mailbox is not empty after reset");
    report("Checking PostgreSQL and the fresh demo rooms…");
    const [row] = await options.orm.em
      .getConnection()
      .execute<{ count: string }[]>(
        "select count(*)::text as count from public_lobby_state",
      );
    if (Number(row?.count) !== topics.length)
      throw new Error("Demo lobby verification failed");
    if (
      (await rooms.listRooms()).some((room) => room.name.startsWith("debate-"))
    )
      throw new Error("An old LiveKit room remains");
    await resetRuntime();
    report("Demo accounts and rooms are ready; no captured messages remain.");
  };
}
