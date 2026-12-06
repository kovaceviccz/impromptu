import { Migration } from "@mikro-orm/migrations";

export class Migration20261203000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      'alter table "private_lobby" add column "current_prompt" jsonb null;',
    );
    this.addSql(
      'alter table "public_lobby_state" add column "current_prompt" jsonb null;',
    );
    // Created lobbies used their original name/sides as their prompt. Keep the
    // original columns as lobby identity and copy the prompt into its own field.
    // Legacy preset rooms with no stored sides continue to use their preset
    // until the host selects a prompt, without changing their IDs or join codes.
    this
      .addSql(`update "private_lobby" set "current_prompt" = jsonb_build_object(
      'title', "name", 'sides', jsonb_build_array("side_0", "side_1"), 'category', "category"
    ) where "side_0" is not null and "side_1" is not null;`);
  }

  override async down(): Promise<void> {
    this.addSql('alter table "private_lobby" drop column "current_prompt";');
    this.addSql(
      'alter table "public_lobby_state" drop column "current_prompt";',
    );
  }
}
