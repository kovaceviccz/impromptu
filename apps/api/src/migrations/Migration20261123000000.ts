import { Migration } from "@mikro-orm/migrations";

import { topicPresets } from "../topics/data.js";

function quote(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

export class Migration20261123000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table "topic_prompt" (
      "id" text primary key,
      "title" text not null,
      "category" text not null check ("category" in ('Philosophy', 'Society', 'Sports', 'Music', 'Entertainment', 'Miscellaneous')),
      "sides" text[] not null check (cardinality("sides") = 2)
    );`);
    const values = topicPresets
      .map(
        ({ id, title, category, sides }) =>
          `(${quote(id)}, ${quote(title)}, ${quote(category)}, array[${quote(sides[0])}, ${quote(sides[1])}]::text[])`,
      )
      .join(",\n");
    this.addSql(
      `insert into "topic_prompt" ("id", "title", "category", "sides") values ${values};`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table "topic_prompt";`);
  }
}
