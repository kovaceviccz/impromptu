import { Migration } from "@mikro-orm/migrations";

export class Migration20261206000000 extends Migration {
  override async up(): Promise<void> {
    // Freeze existing sessions before administrators can edit the prompt library.
    for (const [table, key] of [
      ["public_lobby_state", "topic_id"],
      ["private_lobby", "topic_id"],
    ]) {
      this
        .addSql(`update "${table}" as lobby set current_prompt = jsonb_build_object(
        'title', prompt.title, 'sides', to_jsonb(prompt.sides), 'category', prompt.category
      ) from topic_prompt as prompt where lobby."${key}" = prompt.id and lobby.current_prompt is null;`);
    }
  }
  override async down(): Promise<void> {
    // The snapshots are session data; rolling back must preserve them.
  }
}
