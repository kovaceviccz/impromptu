import { describe, expect, it } from "vitest";

import { lobbyTags, topicCategories } from "./contract.js";
import { findTopic, topics, topicPresets } from "./data.js";
import { demoTopicDefinitions } from "./seed-demo.js";

describe("demo topic coverage", () => {
  it("keeps demo topics within category and tag limits", () => {
    const seeded = [...topics, ...demoTopicDefinitions];
    for (const category of topicCategories) {
      const count = seeded.filter(
        (topic) => topic.category === category,
      ).length;
      const minimumCount = category === "Miscellaneous" ? 0 : 1;
      expect(count).toBeGreaterThanOrEqual(minimumCount);
      expect(count).toBeLessThanOrEqual(2);
    }
    for (const tag of lobbyTags) {
      const count = seeded.filter((topic) =>
        topic.tags.some((value) => value === tag),
      ).length;
      expect(count).toBeGreaterThanOrEqual(1);
      expect(count).toBeLessThanOrEqual(2);
      expect(
        seeded.some((topic) => topic.tags.some((value) => value === tag)),
      ).toBe(true);
    }
    expect(
      demoTopicDefinitions.some(
        (topic) => topic.name === "Demo: Should AI judge debates?",
      ),
    ).toBe(false);
  });

  it("preserves the three starter rooms and the full prewritten library", () => {
    expect(topics.slice(0, 3).map((topic) => topic.id)).toEqual([
      "dream-cheating",
      "moral-lying",
      "privacy-right",
    ]);
    expect(topicPresets).toHaveLength(20);
    expect(topics.some((topic) => topic.id === "free-will")).toBe(false);
    expect(findTopic("free-will")?.title).toBe("Do people have free will?");
  });
});
