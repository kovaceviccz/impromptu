import { Migration } from "@mikro-orm/migrations";

export class Migration20261116000000 extends Migration {
  override async up(): Promise<void> {
    for (const table of ["private_lobby", "public_lobby_state"]) {
      this.addSql(`alter table "${table}" add column "round_id" uuid null;`);
      // Preserve IDs already used by account statistics; assign an ID to legacy active rounds.
      this.addSql(
        `update "${table}" set "round_id" = coalesce((voting->>'roundId')::uuid, gen_random_uuid()) where state <> 'WAITING';`,
      );
      this.addSql(
        `update "${table}" set voting = jsonb_set(voting, '{roundId}', to_jsonb(round_id::text)) where voting is not null and round_id is not null;`,
      );
    }
  }

  override async down(): Promise<void> {
    this.addSql('alter table "private_lobby" drop column "round_id";');
    this.addSql('alter table "public_lobby_state" drop column "round_id";');
  }
}
