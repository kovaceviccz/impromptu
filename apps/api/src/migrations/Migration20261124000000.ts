import { Migration } from "@mikro-orm/migrations";

export class Migration20261124000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table "account" add column "disabled_at" timestamptz;');
    this.addSql(`
      create table "user_report" (
        "id" uuid not null,
        "target_type" text not null check ("target_type" in ('lobby', 'user')),
        "target_id" text not null,
        "target_name" text not null,
        "reason" text not null,
        "details" text not null default '',
        "reporter_id" uuid,
        "created_at" timestamptz not null default now(),
        "archived_at" timestamptz,
        primary key ("id"),
        constraint "user_report_reporter_id_foreign"
          foreign key ("reporter_id") references "account" ("id") on delete set null
      );
    `);
    this.addSql(
      'create index "user_report_archived_at_created_at_idx" on "user_report" ("archived_at", "created_at");',
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists "user_report" cascade;');
    this.addSql('alter table "account" drop column "disabled_at";');
  }
}
