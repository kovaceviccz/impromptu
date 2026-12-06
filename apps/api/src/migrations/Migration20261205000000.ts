import { Migration } from "@mikro-orm/migrations";

export class Migration20261205000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      'alter table "public_lobby_state" add column "session_id" uuid null, add column "empty_since" timestamptz null;',
    );
    this.addSql(
      'alter table "public_lobby_state" drop constraint "public_lobby_state_state_check";',
    );
    this.addSql(
      `alter table "public_lobby_state" add constraint "public_lobby_state_state_check" check (state in ('EMPTY', 'WAITING', 'DEBATE_IN_PROGRESS', 'VOTING', 'ENDED'));`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(
      `update "public_lobby_state" set state = 'WAITING' where state = 'EMPTY';`,
    );
    this.addSql(
      'alter table "public_lobby_state" drop constraint "public_lobby_state_state_check";',
    );
    this.addSql(
      `alter table "public_lobby_state" add constraint "public_lobby_state_state_check" check (state in ('WAITING', 'DEBATE_IN_PROGRESS', 'VOTING', 'ENDED'));`,
    );
    this.addSql(
      'alter table "public_lobby_state" drop column "session_id", drop column "empty_since";',
    );
  }
}
