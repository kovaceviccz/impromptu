import { Migration } from "@mikro-orm/migrations";

export class Migration20261117000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table "lobby_round_history" (
      "round_id" text primary key,
      "lobby_id" text not null,
      "completed_at" timestamptz not null,
      "summary" jsonb not null
    );`);
    this.addSql(
      'create index "lobby_round_history_lobby_order" on "lobby_round_history" ("lobby_id", "completed_at", "round_id");',
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop table "lobby_round_history";');
  }
}
