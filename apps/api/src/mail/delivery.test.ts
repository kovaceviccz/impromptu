import Fastify from "fastify";
import { expect, it } from "vitest";
import { buildApp } from "../app.js";
import { createMemoryAccountStore } from "../accounts/store.js";
import { createMemoryPrivateLobbyStore } from "../lobbies/store.js";
import { SESSION_COOKIE } from "../accounts/routes.js";
import { linkEmail } from "./delivery.js";

it("proxies the demo mailbox UI and API without an account and strips app credentials", async () => {
  const mailbox = Fastify();
  let forwardedCookie: string | undefined;
  let forwardedAuthorization: string | undefined;
  mailbox.get("/mail/", (request) => {
    forwardedCookie = request.headers.cookie;
    forwardedAuthorization = request.headers.authorization;
    return "Mailpit demo inbox";
  });
  mailbox.get("/mail/api/v1/messages", () => ({ total: 0, messages: [] }));
  const upstream = await mailbox.listen({ host: "127.0.0.1", port: 0 });
  const app = await buildApp({
    accounts: createMemoryAccountStore(),
    privateLobbies: createMemoryPrivateLobbyStore(),
    livekit: {
      async issueToken() {
        return "unused";
      },
      async verifyParticipantToken() {
        return undefined;
      },
      async listParticipants() {
        return [];
      },
      async removeParticipant() {},
      async updateRoomMetadata() {},
      async broadcastData() {},
    },
    livekitPublicUrl: "ws://localhost:7880",
    tokenTtlSeconds: 60,
    mailpitUrl: upstream,
  });
  try {
    const page = await app.inject({ method: "GET", url: "/mail/" });
    expect(page.statusCode).toBe(200);
    expect(page.body).toBe("Mailpit demo inbox");
    const messages = await app.inject({
      method: "GET",
      url: "/mail/api/v1/messages",
    });
    expect(messages.statusCode).toBe(200);
    expect(messages.json()).toEqual({ total: 0, messages: [] });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/mail/",
          cookies: { [SESSION_COOKIE]: "expired" },
          headers: { authorization: "Bearer unrelated-app-token" },
        })
      ).statusCode,
    ).toBe(200);
    expect(forwardedCookie).toBeUndefined();
    expect(forwardedAuthorization).toBeUndefined();
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/mail/",
          headers: { origin: "https://unrelated.example" },
        })
      ).statusCode,
    ).toBe(403);
  } finally {
    await app.close();
    await mailbox.close();
  }
});
it("escapes user content in the shared HTML email while keeping a plain text alternative", () => {
  const email = linkEmail(
    "teacher@example.test",
    "Join",
    '<script>alert("hello")</script>',
    "https://example.test/invite#token=abc",
  );
  expect(email.html).not.toContain("<script>");
  expect(email.html).toContain("&lt;script&gt;");
  expect(email.text).toContain("https://example.test/invite#token=abc");
});
