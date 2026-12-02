import { randomUUID } from "node:crypto";
import { CompletedRoundEntity } from "./history-entity.js";
import type { MikroORM } from "@mikro-orm/postgresql";

import { PublicLobbyStateEntity } from "./public-state-entity.js";
import type {
  PublicLobbyState,
  PublicLobbyStateStore,
} from "./public-state.js";

export function createPostgresPublicLobbyStateStore(
  orm: MikroORM,
): PublicLobbyStateStore {
  return {
    async markEmpty(topicId, sessionId, since) {
      return (
        (await orm.em
          .fork()
          .nativeUpdate(
            PublicLobbyStateEntity,
            { topicId, sessionId, state: { $ne: "EMPTY" } },
            { emptySince: since },
          )) > 0
      );
    },
    async reset(topicId, sessionId) {
      return orm.em.fork().transactional(async (em) => {
        const updated = await em.nativeUpdate(
          PublicLobbyStateEntity,
          { topicId, sessionId, state: { $ne: "EMPTY" } },
          {
            state: "EMPTY",
            sessionId: randomUUID(),
            emptySince: null,
            hostIdentity: null,
            roundId: null,
            currentPrompt: null,
            roundEndsAt: null,
            voting: null,
            turns: null,
          },
        );
        if (!updated) return false;
        await em.nativeDelete(CompletedRoundEntity, { lobbyId: topicId });
        return true;
      });
    },
    async claimHost(topicId, identity) {
      const em = orm.em.fork();
      await em.getConnection().execute(
        `insert into "public_lobby_state" ("topic_id", "host_identity")
         values (?, ?)
         on conflict ("topic_id") do update
         set "host_identity" = coalesce("public_lobby_state"."host_identity", excluded."host_identity"),
             "state" = case when "public_lobby_state"."state" = 'EMPTY' then 'WAITING' else "public_lobby_state"."state" end,
             "empty_since" = null`,
        [topicId, identity],
      );
      const row = await em.findOneOrFail(PublicLobbyStateEntity, { topicId });
      return toRecord(row);
    },
    async find(topicId) {
      const row = await orm.em.fork().findOne(PublicLobbyStateEntity, {
        topicId,
      });
      return row ? toRecord(row) : undefined;
    },
    async list() {
      return (await orm.em.fork().find(PublicLobbyStateEntity, {})).map(
        toRecord,
      );
    },
    async delete(topicId) {
      await orm.em.fork().nativeDelete(PublicLobbyStateEntity, { topicId });
    },
    async updateHost(topicId, expectedIdentity, identity) {
      const updated = await orm.em
        .fork()
        .nativeUpdate(
          PublicLobbyStateEntity,
          { topicId, hostIdentity: expectedIdentity },
          { hostIdentity: identity },
        );
      return updated > 0;
    },
    async updatePrompt(id, roundId, host, prompt) {
      const updated = await orm.em
        .fork()
        .nativeUpdate(
          PublicLobbyStateEntity,
          { topicId: id, state: "WAITING", roundId, hostIdentity: host },
          { currentPrompt: prompt },
        );
      return updated > 0;
    },
    async updateState(
      topicId,
      expectedState,
      state,
      roundEndsAt,
      voting,
      roundId,
      expectedRoundId,
      turns,
    ) {
      const updated = await orm.em.fork().nativeUpdate(
        PublicLobbyStateEntity,
        {
          topicId,
          state: expectedState,
          ...(expectedRoundId !== undefined
            ? { roundId: expectedRoundId }
            : {}),
        },
        {
          state,
          ...(roundId !== undefined ? { roundId } : {}),
          ...(roundEndsAt !== undefined ? { roundEndsAt } : {}),
          ...(voting !== undefined ? { voting } : {}),
          ...(turns !== undefined ? { turns } : {}),
        },
      );
      return updated > 0;
    },
    async dueRounds(now) {
      return (
        await orm.em.fork().find(PublicLobbyStateEntity, {
          state: "DEBATE_IN_PROGRESS",
          roundEndsAt: { $lte: now },
        })
      ).map(toRecord);
    },
    async dueVotes(now) {
      return (
        await orm.em.fork().find(PublicLobbyStateEntity, { state: "VOTING" })
      )
        .map(toRecord)
        .filter(
          (lobby) =>
            lobby.voting && Date.parse(lobby.voting.endsAt) <= now.getTime(),
        );
    },
    async submitVote(id, identity, roundId, choice) {
      const rows: unknown[] = await orm.em
        .fork()
        .getConnection()
        .execute(
          `update "public_lobby_state" set voting = jsonb_set(voting, '{votes}', (voting->'votes') || jsonb_build_object(?::text, ?::text))
         where "topic_id" = ? and state = 'VOTING' and (voting->>'endsAt')::timestamptz > clock_timestamp()
         and voting->>'roundId' = ? and jsonb_exists(voting->'eligible', ?::text) returning "topic_id"`,
          [identity, choice, id, roundId, identity],
        );
      return rows.length > 0;
    },
    async close() {},
  };
}

function toRecord(entity: PublicLobbyStateEntity): PublicLobbyState {
  return {
    topicId: entity.topicId,
    sessionId: entity.sessionId,
    emptySince: entity.emptySince,
    hostIdentity: entity.hostIdentity,
    state: entity.state,
    roundId: entity.roundId,
    currentPrompt: entity.currentPrompt,
    roundEndsAt: entity.roundEndsAt,
    turns: entity.turns,
    voting: entity.voting,
  };
}
