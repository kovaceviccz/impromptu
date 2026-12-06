import type { CompletedRound } from "../lobbies/history.js";

import { randomUUID } from "node:crypto";

import type { MikroORM } from "@mikro-orm/postgresql";

import { calculateStatistics, type DebateResultStore } from "./store.js";

export function createPostgresDebateResultStore(
  orm: MikroORM,
): DebateResultStore {
  return {
    async clearHistory(lobbyId) {
      await orm.em
        .fork()
        .getConnection()
        .execute('delete from "lobby_round_history" where "lobby_id" = ?', [
          lobbyId,
        ]);
    },
    async completeRound(summary) {
      await orm.em.fork().transactional(async (em) => {
        const inserted: unknown[] = await em.execute(
          `insert into "lobby_round_history" ("round_id", "lobby_id", "completed_at", "summary")
           values (?, ?, ?::timestamptz, ?::jsonb) on conflict ("round_id") do nothing returning "round_id"`,
          [
            summary.roundId,
            summary.lobbyId,
            summary.completedAt,
            JSON.stringify(summary),
          ],
        );
        if (inserted.length === 0) return;
        for (const [sideIndex, debater] of summary.debaters.entries()) {
          if (!debater.identity) continue;
          const outcome =
            summary.winningSide === null
              ? "draw"
              : summary.winningSide === sideIndex
                ? "win"
                : "loss";
          await em.execute(
            `insert into "debate_result" ("id", "lobby_id", "account_id", "outcome")
             select ?, ?, "id", ? from "account" where "id" = ?
             on conflict ("lobby_id", "account_id") do nothing`,
            [randomUUID(), summary.roundId, outcome, debater.identity],
          );
        }
      });
    },
    async roundsFor(lobbyId) {
      const rows: { summary: CompletedRound }[] = await orm.em
        .fork()
        .getConnection()
        .execute(
          `select "summary" from "lobby_round_history" where "lobby_id" = ? order by "completed_at", "round_id"`,
          [lobbyId],
        );
      return rows.map((row) => row.summary);
    },
    async recordResults(lobbyId, participants, winningSide) {
      const connection = orm.em.fork().getConnection();
      for (const participant of participants) {
        const outcome =
          winningSide === null
            ? "draw"
            : participant.sideIndex === winningSide
              ? "win"
              : "loss";
        await connection.execute(
          `insert into "debate_result" ("id", "lobby_id", "account_id", "outcome")
           select ?, ?, "id", ? from "account" where "id" = ?
           on conflict ("lobby_id", "account_id") do nothing`,
          [randomUUID(), lobbyId, outcome, participant.accountId],
        );
      }
    },
    async statisticsFor(accountId) {
      const rows: { outcome: "win" | "loss" | "draw" }[] = await orm.em
        .fork()
        .getConnection()
        .execute(
          `select "outcome" from "debate_result" where "account_id" = ?`,
          [accountId],
        );
      return calculateStatistics(rows.map(({ outcome }) => outcome));
    },
  };
}
