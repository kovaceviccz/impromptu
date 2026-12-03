import { describe, expect, it } from "vitest";
import { mergeChatMessage } from "./chat-messages";

describe("chat updates", () => {
  const original = {
    id: "one",
    message: "Original",
    senderIdentity: "alice",
    senderName: "Alice",
    timestamp: 1,
  };
  it("updates both participants and ignores delayed replies and duplicate packets", () => {
    const edit = {
      ...original,
      message: "Corrected",
      revision: 1,
      edited: true,
    };
    for (const client of [[original], [original]]) {
      const updated = mergeChatMessage(client, edit);
      expect(updated).toEqual([edit]);
      expect(mergeChatMessage(updated, original)).toEqual([edit]);
      expect(mergeChatMessage(updated, edit)).toEqual([edit]);
    }
  });
  it("retains tombstones even if deletion arrives before the original", () => {
    const deleted = { ...original, deleted: true, revision: 2 };
    const state = mergeChatMessage([], deleted);
    expect(mergeChatMessage(state, original)).toEqual([deleted]);
    expect(mergeChatMessage(state, { ...original, revision: 1 })).toEqual([
      deleted,
    ]);
  });
});
