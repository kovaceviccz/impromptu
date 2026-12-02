import { UniqueConstraintViolationException } from "@mikro-orm/core";
import type { MikroORM } from "@mikro-orm/postgresql";

import { TopicPromptEntity } from "./prompt-entity.js";
import type {
  TopicPrompt,
  TopicPromptInput,
  TopicPromptStore,
} from "./prompt-store.js";

function toPrompt(entity: TopicPromptEntity): TopicPrompt {
  return {
    id: entity.id,
    title: entity.title,
    category: entity.category,
    sides: [entity.sides[0]!, entity.sides[1]!],
  };
}

export function createPostgresTopicPromptStore(
  orm: MikroORM,
): TopicPromptStore {
  return {
    async list() {
      const entities = await orm.em
        .fork()
        .find(
          TopicPromptEntity,
          {},
          { orderBy: { category: "asc", title: "asc" } },
        );
      return entities.map(toPrompt);
    },
    async find(id) {
      const entity = await orm.em.fork().findOne(TopicPromptEntity, { id });
      return entity ? toPrompt(entity) : undefined;
    },
    async create(prompt) {
      const em = orm.em.fork();
      em.create(TopicPromptEntity, {
        ...prompt,
        sides: [...prompt.sides],
      });
      try {
        await em.flush();
      } catch (error) {
        if (error instanceof UniqueConstraintViolationException)
          return undefined;
        throw error;
      }
      return prompt;
    },
    async update(id, input: TopicPromptInput) {
      const em = orm.em.fork();
      const entity = await em.findOne(TopicPromptEntity, { id });
      if (!entity) return undefined;
      entity.title = input.title;
      entity.category = input.category;
      entity.sides = [...input.sides];
      await em.flush();
      return toPrompt(entity);
    },
    async delete(id) {
      return (await orm.em.fork().nativeDelete(TopicPromptEntity, { id })) > 0;
    },
  };
}
