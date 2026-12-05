import { Migration } from "@mikro-orm/migrations";

export class Migration20261126000000 extends Migration {
  override up(): void {
    this.addSql(
      'alter table "account" add column "avatar_icon" text null, add column "avatar_color" text null;',
    );
    this.addSql('alter table "private_lobby" add column "turns" jsonb null;');
    this.addSql(
      'alter table "public_lobby_state" add column "turns" jsonb null;',
    );
  }

  override down(): void {
    this.addSql(
      'alter table "account" drop column "avatar_icon", drop column "avatar_color";',
    );
    this.addSql('alter table "private_lobby" drop column "turns";');
    this.addSql('alter table "public_lobby_state" drop column "turns";');
  }
}
