import type { TopicCategory } from "./contract.js";
import { topicPresets } from "./data.js";

export type TopicPrompt = {
  id: string;
  title: string;
  category: TopicCategory;
  sides: [string, string];
};

export type TopicPromptInput = Omit<TopicPrompt, "id">;

export function generatePromptId(
  title: string,
  existingIds: ReadonlySet<string>,
) {
  const base =
    title
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80)
      .replace(/-+$/g, "") || "prompt";
  let id = base;
  let suffix = 2;
  while (existingIds.has(id)) {
    const tail = `-${suffix++}`;
    id = `${base.slice(0, 80 - tail.length).replace(/-+$/g, "")}${tail}`;
  }
  return id;
}

export interface TopicPromptStore {
  list(): Promise<TopicPrompt[]>;
  find(id: string): Promise<TopicPrompt | undefined>;
  create(prompt: TopicPrompt): Promise<TopicPrompt | undefined>;
  update(
    id: string,
    prompt: TopicPromptInput,
  ): Promise<TopicPrompt | undefined>;
  delete(id: string): Promise<boolean>;
}

export function createMemoryTopicPromptStore(
  initial: readonly (Omit<TopicPrompt, "sides"> & {
    sides: readonly [string, string];
  })[] = topicPresets,
): TopicPromptStore {
  const prompts = new Map(
    initial.map((prompt) => [
      prompt.id,
      {
        ...prompt,
        sides: [prompt.sides[0], prompt.sides[1]] as [string, string],
      },
    ]),
  );
  const copy = (prompt: TopicPrompt) => ({
    ...prompt,
    sides: [prompt.sides[0], prompt.sides[1]] as [string, string],
  });

  return {
    async list() {
      return [...prompts.values()].map(copy);
    },
    async find(id) {
      const prompt = prompts.get(id);
      return prompt ? copy(prompt) : undefined;
    },
    async create(prompt) {
      if (prompts.has(prompt.id)) return undefined;
      prompts.set(prompt.id, copy(prompt));
      return copy(prompt);
    },
    async update(id, input) {
      const existing = prompts.get(id);
      if (!existing) return undefined;
      const updated = { id, ...input };
      prompts.set(id, copy(updated));
      return copy(updated);
    },
    async delete(id) {
      return prompts.delete(id);
    },
  };
}
