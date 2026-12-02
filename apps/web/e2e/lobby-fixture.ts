import { apiContract, type JoinResult } from "@impromptu/api/contracts";
import { test as base, type Response } from "@playwright/test";

// Release memberships even when an assertion fails, so retries can claim the host.
export const test = base.extend<{
  trackLobby: (join: JoinResult) => void;
  starterLobby: void;
}>({
  starterLobby: [
    async ({ context }, use) => {
      for (const topicId of ["dream-cheating", "moral-lying"]) {
        const joined = await context.request.post(
          `/api/topics/${topicId}/join`,
          {
            data: { lobbyId: topicId, intent: "spectator" },
          },
        );
        if (!joined.ok())
          throw new Error(
            `Could not start starter lobby ${topicId}: ${joined.status()}`,
          );
        const result = apiContract.join.response.parse(await joined.json());
        const left = await context.request.post(
          `/api/topics/${result.topicId}/leave`,
          {
            data: { lobbyId: result.lobbyId, token: result.token },
          },
        );
        if (!left.ok())
          throw new Error(
            `Could not release starter lobby ${topicId}: ${left.status()}`,
          );
      }
      await use();
    },
    { auto: true },
  ],
  trackLobby: [
    async ({ context }, use) => {
      const joins = new Map<string, JoinResult>();
      const pending: Promise<void>[] = [];
      const track = (join: JoinResult) => {
        joins.set(`${join.lobbyId}:${join.participantIdentity}`, join);
      };
      const onResponse = (response: Response) => {
        if (response.request().method() !== "POST" || !response.ok()) return;
        if (
          !/\/api\/topics(?:$|\/[^/]+\/join$|\/join-code$)/.test(
            new URL(response.url()).pathname,
          )
        )
          return;
        pending.push(
          response.json().then((body: unknown) => {
            const result = apiContract.join.response.safeParse(body);
            if (result.success) track(result.data);
          }),
        );
      };
      context.on("response", onResponse);
      await use(track);
      context.off("response", onResponse);
      await Promise.all(pending);
      for (const join of [...joins.values()].reverse()) {
        const path = join.isCreator && join.lobbyName ? "close" : "leave";
        const response = await context.request.post(
          `/api/topics/${join.topicId}/${path}`,
          {
            data: { lobbyId: join.lobbyId, token: join.token },
          },
        );
        // Closing a created lobby also removes its other memberships.
        // A built-in room reset revokes credentials from its previous session.
        if (
          !response.ok() &&
          response.status() !== 404 &&
          response.status() !== 401
        )
          throw new Error(`Lobby cleanup failed: ${response.status()}`);
      }
    },
    { auto: true },
  ],
});
export { expect } from "@playwright/test";
