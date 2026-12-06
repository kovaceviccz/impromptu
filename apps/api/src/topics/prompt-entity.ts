import { EntitySchema } from "@mikro-orm/core";

import type { TopicCategory } from "./contract.js";

export class TopicPromptEntity {
  id!: string;
  title!: string;
  category!: TopicCategory;
  sides!: string[];
}

export const TopicPromptSchema = new EntitySchema<TopicPromptEntity>({
  class: TopicPromptEntity,
  tableName: "topic_prompt",
  checks: [
    {
      name: "topic_prompt_category_check",
      expression:
        "category in ('Philosophy', 'Society', 'Sports', 'Music', 'Entertainment', 'Miscellaneous')",
    },
    {
      name: "topic_prompt_sides_check",
      expression: "cardinality(sides) = 2",
    },
  ],
  properties: {
    id: { type: "string", primary: true, columnType: "text" },
    title: { type: "string", columnType: "text" },
    category: { type: "string", columnType: "text" },
    sides: { type: "string", array: true, columnType: "text[]" },
  },
});
