import { Migration } from "@mikro-orm/migrations";
export class Migration20261202000000 extends Migration {
  override up(): void {
    this.addSql(
      'create table "preparation_library" ("account_id" uuid not null, "kind" text not null, "revision" integer not null, "items" jsonb not null, constraint "preparation_library_pkey" primary key ("account_id", "kind"));',
    );
    this.addSql(
      'alter table "preparation_library" add constraint "preparation_library_account_id_foreign" foreign key ("account_id") references "account" ("id") on update cascade on delete cascade;',
    );
  }
  override down(): void {
    this.addSql('drop table "preparation_library";');
  }
}
