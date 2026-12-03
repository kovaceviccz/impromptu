import type { ChatMessage } from "@impromptu/api/contracts";

// Keep deletion tombstones so late HTTP replies or duplicate packets cannot
// resurrect a deleted message. Revisions make packet/response ordering harmless.
export function mergeChatMessage(
  current: ChatMessage[],
  incoming: ChatMessage,
) {
  const previous = current.find((item) => item.id === incoming.id);
  if (!previous) return [...current, incoming];
  if (previous.deleted || (previous.revision ?? 0) >= (incoming.revision ?? 0))
    return current;
  return current.map((item) => (item.id === incoming.id ? incoming : item));
}
