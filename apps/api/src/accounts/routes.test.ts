import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../app.js";
import { apiContract } from "../contracts.js";
import { createMemoryPrivateLobbyStore } from "../lobbies/store.js";
import type { LiveKitGateway } from "../topics/livekit.js";
import { SESSION_COOKIE } from "./routes.js";
import { type AccountStore, createMemoryAccountStore } from "./store.js";
import {
  createMemoryDebateResultStore,
  type DebateResultStore,
} from "../statistics/store.js";

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const registration = {
  username: "ada_lovelace",
  email: "Ada@Example.com",
  password: "analytical-engine",
} as const;

const livekit: LiveKitGateway = {
  async broadcastData() {},
  async verifyParticipantToken() {
    return undefined;
  },
  async listParticipants() {
    return [];
  },
  async removeParticipant() {},
  async updateRoomMetadata() {},
  async issueToken() {
    return "token";
  },
};

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function testApp(
  accounts: AccountStore = createMemoryAccountStore(),
  debateResults: DebateResultStore = createMemoryDebateResultStore(),
  adminEmails?: string[],
) {
  const app = await buildApp({
    accounts,
    debateResults,
    livekit,
    privateLobbies: createMemoryPrivateLobbyStore(),
    livekitPublicUrl: "ws://localhost:7880",
    tokenTtlSeconds: 60,
    adminEmails,
  });
  apps.push(app);
  return app;
}

describe("account statistics", () => {
  it("rejects unauthenticated requests", async () => {
    const app = await testApp();
    const response = await app.inject({
      method: "GET",
      url: "/api/account/statistics",
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ message: "Log in to continue." });
  });

  it("returns zero history and reflects newly recorded results on reload", async () => {
    const debateResults = createMemoryDebateResultStore();
    const app = await testApp(createMemoryAccountStore(), debateResults);
    const registered = await register(app);
    const cookies = sessionCookie(registered);
    const { account } = apiContract.register.response.parse(registered.json());

    const initial = await app.inject({
      method: "GET",
      url: "/api/account/statistics",
      cookies,
    });
    expect(
      apiContract.accountStatistics.response.parse(initial.json()),
    ).toEqual({
      totalDebates: 0,
      wins: 0,
      losses: 0,
      winPercentage: 0,
    });

    await debateResults.recordResults(
      "round-1",
      [{ accountId: account.id, sideIndex: 0 }],
      0,
    );
    await debateResults.recordResults(
      "round-2",
      [{ accountId: account.id, sideIndex: 1 }],
      0,
    );
    await debateResults.recordResults(
      "round-3",
      [{ accountId: account.id, sideIndex: 1 }],
      1,
    );

    const updated = await app.inject({
      method: "GET",
      url: "/api/account/statistics",
      cookies,
    });
    expect(
      apiContract.accountStatistics.response.parse(updated.json()),
    ).toEqual({
      totalDebates: 3,
      wins: 2,
      losses: 1,
      winPercentage: 66.67,
    });
  });
});

function sessionCookie(response: {
  cookies: { name: string; value: string }[];
}) {
  const cookie = response.cookies.find(({ name }) => name === SESSION_COOKIE);
  expect(cookie?.value).toBeTruthy();
  return { [SESSION_COOKIE]: cookie!.value };
}

function register(
  app: Awaited<ReturnType<typeof testApp>>,
  payload: object = registration,
) {
  return app.inject({ method: "POST", url: "/api/auth/register", payload });
}

describe("registration", () => {
  it("does not let registration or profile edits claim configured administrator addresses", async () => {
    const app = await testApp(undefined, undefined, ["ADMIN@example.com"]);
    const blocked = await register(app, {
      ...registration,
      email: "admin@example.com",
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().fieldErrors.email).toContain("reserved");
    const member = await register(app);
    expect(member.statusCode).toBe(201);
    const changed = await app.inject({
      method: "PATCH",
      url: apiContract.updateAccount.path,
      cookies: sessionCookie(member),
      payload: {
        username: registration.username,
        displayName: "Member",
        email: "admin@example.com",
      },
    });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().fieldErrors.email).toContain("reserved");
    const current = await app.inject({
      method: "GET",
      url: apiContract.account.path,
      cookies: sessionCookie(member),
    });
    expect(current.json().account.isAdmin).not.toBe(true);
    expect(current.json().account.email).toBe("ada@example.com");
  });
  it("creates an account, starts a session, and never stores the plain password", async () => {
    const accounts = createMemoryAccountStore();
    const app = await testApp(accounts);

    const response = await register(app);

    expect(response.statusCode).toBe(201);
    const { account } = apiContract.register.response.parse(response.json());
    expect(account).toEqual({
      id: expect.any(String),
      displayName: "ada_lovelace",
      username: "ada_lovelace",
      email: "ada@example.com",
      avatar: null,
      createdAt: expect.any(String),
    });
    const cookie = response.cookies.find(({ name }) => name === SESSION_COOKIE);
    expect(cookie).toEqual(
      expect.objectContaining({ httpOnly: true, path: "/", sameSite: "Lax" }),
    );

    const stored = await accounts.findCredentials(account.username);
    expect(stored?.passwordHash).toMatch(/^scrypt\$/);
    expect(stored?.passwordHash).not.toContain(registration.password);

    const session = await app.inject({
      method: "GET",
      url: "/api/auth/session",
      cookies: sessionCookie(response),
    });
    expect(apiContract.session.response.parse(session.json())).toEqual({
      account,
    });
  });

  it.each([
    [
      "a missing username",
      { email: registration.email, password: registration.password },
      { username: "Enter a username." },
    ],
    [
      "a malformed email",
      { ...registration, email: "not-an-email" },
      { email: "Enter a valid email address." },
    ],
    [
      "a short password",
      { ...registration, password: "short" },
      { password: "Password must be at least 8 characters." },
    ],
    [
      "an invalid username",
      { ...registration, username: "ada lovelace" },
      { username: "Use only letters, numbers, and underscores." },
    ],
  ])(
    "rejects %s without creating an account",
    async (_case, payload, fieldErrors) => {
      const accounts = createMemoryAccountStore();
      const app = await testApp(accounts);

      const response = await register(app, payload);

      expect(response.statusCode).toBe(400);
      expect(apiContract.register.errors[400].parse(response.json())).toEqual({
        message: "Check the highlighted fields.",
        fieldErrors,
      });
      for (const identifier of ["ada_lovelace", "ada@example.com"]) {
        expect(await accounts.findCredentials(identifier)).toBeUndefined();
      }
      expect(response.cookies).toEqual([]);
    },
  );

  it("rejects a duplicate username or email regardless of case", async () => {
    const app = await testApp();
    expect((await register(app)).statusCode).toBe(201);

    const duplicateUsername = await register(app, {
      ...registration,
      username: "ADA_LOVELACE",
      email: "someone@example.com",
    });
    const duplicateEmail = await register(app, {
      ...registration,
      username: "someone_else",
      email: "ada@EXAMPLE.com",
    });
    const duplicateBoth = await register(app);

    expect(
      [duplicateUsername, duplicateEmail, duplicateBoth].map(
        (response) => response.statusCode,
      ),
    ).toEqual([409, 409, 409]);
    expect(
      apiContract.register.errors[409].parse(duplicateUsername.json()),
    ).toEqual({
      message: "An account with these details already exists.",
      fieldErrors: { username: "This username is already taken." },
    });
    expect(
      apiContract.register.errors[409].parse(duplicateEmail.json()),
    ).toEqual({
      message: "An account with these details already exists.",
      fieldErrors: {
        email: "An account with this email address already exists.",
      },
    });
    expect(
      apiContract.register.errors[409].parse(duplicateBoth.json()).fieldErrors,
    ).toEqual({
      email: "An account with this email address already exists.",
      username: "This username is already taken.",
    });
  });
});

describe("login", () => {
  it("blocks disabled accounts and invalidates their existing sessions", async () => {
    const accounts = createMemoryAccountStore();
    const bootstrap = await testApp(accounts);
    const admin = await register(bootstrap);
    const app = await testApp(accounts, undefined, ["ada@example.com"]);
    const member = await register(app, {
      username: "member_account",
      email: "member@example.com",
      password: registration.password,
    });
    const memberAccount = apiContract.register.response.parse(
      member.json(),
    ).account;

    const disabled = await app.inject({
      method: "POST",
      url: `/api/admin/accounts/${memberAccount.id}/disable`,
      cookies: sessionCookie(admin),
    });
    expect(disabled.statusCode).toBe(200);
    const disabledLogin = await app.inject({
      method: "POST",
      url: apiContract.login.path,
      payload: {
        identifier: "member_account",
        password: registration.password,
      },
    });
    expect(disabledLogin.statusCode).toBe(403);
    expect(apiContract.login.errors[403].parse(disabledLogin.json())).toEqual({
      message: "This account has been disabled.",
    });
    const wrongPassword = await app.inject({
      method: "POST",
      url: apiContract.login.path,
      payload: {
        identifier: "member_account",
        password: "incorrect-password",
      },
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(apiContract.login.errors[401].parse(wrongPassword.json())).toEqual({
      message: "Incorrect username, email, or password.",
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: apiContract.account.path,
          cookies: sessionCookie(member),
        })
      ).statusCode,
    ).toBe(401);

    const enabled = await app.inject({
      method: "POST",
      url: `/api/admin/accounts/${memberAccount.id}/enable`,
      cookies: sessionCookie(admin),
    });
    expect(enabled.statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: apiContract.login.path,
          payload: {
            identifier: "member_account",
            password: registration.password,
          },
        })
      ).statusCode,
    ).toBe(200);
  });

  it.each([
    ["username", "ada_lovelace"],
    ["email", "ADA@example.com"],
  ])(
    "authenticates with a valid %s and keeps the session across requests",
    async (_kind, identifier) => {
      const app = await testApp();
      await register(app);

      const response = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { identifier, password: registration.password },
      });

      expect(response.statusCode).toBe(200);
      const { account } = apiContract.login.response.parse(response.json());
      expect(account.username).toBe("ada_lovelace");
      const cookies = sessionCookie(response);

      for (let visit = 0; visit < 2; visit += 1) {
        const protectedResponse = await app.inject({
          method: "GET",
          url: "/api/account",
          cookies,
        });
        expect(protectedResponse.statusCode).toBe(200);
        expect(
          apiContract.account.response.parse(protectedResponse.json()),
        ).toEqual({ account });
      }
    },
  );

  it.each([
    ["an incorrect password", "ada_lovelace", "wrong-password"],
    ["an unknown account", "nobody", registration.password],
  ])("denies access with %s", async (_case, identifier, password) => {
    const app = await testApp();
    await register(app);

    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier, password },
    });

    expect(response.statusCode).toBe(401);
    expect(apiContract.login.errors[401].parse(response.json())).toEqual({
      message: "Incorrect username, email, or password.",
    });
    expect(response.cookies).toEqual([]);
  });

  it("reports missing login fields", async () => {
    const app = await testApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { identifier: " ", password: "" },
    });

    expect(response.statusCode).toBe(400);
    expect(apiContract.login.errors[400].parse(response.json())).toEqual({
      message: "Check the highlighted fields.",
      fieldErrors: {
        identifier: "Enter your username or email.",
        password: "Enter your password.",
      },
    });
  });
});

describe("sessions", () => {
  it("protects account-only routes from guests and forged sessions", async () => {
    const app = await testApp();

    const guest = await app.inject({ method: "GET", url: "/api/account" });
    const forged = await app.inject({
      method: "GET",
      url: "/api/account",
      cookies: { [SESSION_COOKIE]: "forged-token" },
    });
    const session = await app.inject({
      method: "GET",
      url: "/api/auth/session",
    });

    expect(guest.statusCode).toBe(401);
    expect(apiContract.account.errors[401].parse(guest.json())).toEqual({
      message: "Log in to continue.",
    });
    expect(forged.statusCode).toBe(401);
    expect(apiContract.session.response.parse(session.json())).toEqual({
      account: null,
    });
  });

  it("persists sessions across application restarts", async () => {
    const accounts = createMemoryAccountStore();
    const firstApp = await testApp(accounts);
    const cookies = sessionCookie(await register(firstApp));
    await firstApp.close();

    const secondApp = await testApp(accounts);
    const response = await secondApp.inject({
      method: "GET",
      url: "/api/account",
      cookies,
    });

    expect(response.statusCode).toBe(200);
  });

  it("ends the session on logout", async () => {
    const app = await testApp();
    const cookies = sessionCookie(await register(app));

    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      cookies,
    });
    const afterLogout = await app.inject({
      method: "GET",
      url: "/api/account",
      cookies,
    });

    expect(logout.statusCode).toBe(200);
    expect(
      logout.cookies.find(({ name }) => name === SESSION_COOKIE)?.value,
    ).toBe("");
    expect(afterLogout.statusCode).toBe(401);
  });
});

describe("account management", () => {
  it("saves a chosen avatar and carries it into lobbies", async () => {
    const app = await testApp();
    const cookies = sessionCookie(await register(app));
    const join = (withCookies?: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/api/topics/dream-cheating/join",
        cookies: withCookies,
        payload: { intent: "spectator" },
      });

    expect(
      apiContract.join.response.parse((await join(cookies)).json()).avatar,
    ).toBeNull();

    const response = await app.inject({
      method: "PUT",
      url: apiContract.updateAvatar.path,
      cookies,
      payload: { icon: "turtle", color: "emerald" },
    });
    expect(response.statusCode).toBe(200);
    expect(
      apiContract.updateAvatar.response.parse(response.json()).account.avatar,
    ).toEqual({ icon: "turtle", color: "emerald" });

    const session = await app.inject({
      method: "GET",
      url: apiContract.session.path,
      cookies,
    });
    expect(session.json().account.avatar).toEqual({
      icon: "turtle",
      color: "emerald",
    });
    expect(
      apiContract.join.response.parse((await join(cookies)).json()).avatar,
    ).toEqual({ icon: "turtle", color: "emerald" });
    expect(
      apiContract.join.response.parse((await join()).json()).avatar,
    ).toBeNull();
  });

  it("rejects unknown avatars and anonymous avatar changes", async () => {
    const app = await testApp();
    const cookies = sessionCookie(await register(app));

    const unknown = await app.inject({
      method: "PUT",
      url: apiContract.updateAvatar.path,
      cookies,
      payload: { icon: "dragon", color: "emerald" },
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().fieldErrors).toHaveProperty("icon");

    const anonymous = await app.inject({
      method: "PUT",
      url: apiContract.updateAvatar.path,
      payload: { icon: "cat", color: "navy" },
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it("updates the signed-in account and preserves its session", async () => {
    const app = await testApp();
    const cookies = sessionCookie(await register(app));

    const response = await app.inject({
      method: "PATCH",
      url: apiContract.updateAccount.path,
      cookies,
      payload: {
        displayName: "Ada Byron",
        username: "ada_byron",
        email: "BYRON@example.com",
      },
    });

    expect(response.statusCode).toBe(200);
    const { account } = apiContract.updateAccount.response.parse(
      response.json(),
    );
    expect(account).toEqual(
      expect.objectContaining({
        displayName: "Ada Byron",
        username: "ada_byron",
        email: "byron@example.com",
      }),
    );

    const session = await app.inject({
      method: "GET",
      url: apiContract.session.path,
      cookies,
    });
    expect(apiContract.session.response.parse(session.json())).toEqual({
      account,
    });
  });

  it("allows unchanged details and rejects another account's details", async () => {
    const app = await testApp();
    const firstCookies = sessionCookie(await register(app));
    await register(app, {
      username: "grace_hopper",
      email: "grace@example.com",
      password: "compiler-pioneer",
    });

    const unchanged = await app.inject({
      method: "PATCH",
      url: apiContract.updateAccount.path,
      cookies: firstCookies,
      payload: {
        displayName: "Ada Lovelace",
        username: registration.username,
        email: registration.email,
      },
    });
    const duplicate = await app.inject({
      method: "PATCH",
      url: apiContract.updateAccount.path,
      cookies: firstCookies,
      payload: {
        displayName: "Grace Hopper",
        username: "GRACE_HOPPER",
        email: "GRACE@example.com",
      },
    });

    expect(unchanged.statusCode).toBe(200);
    expect(duplicate.statusCode).toBe(409);
    expect(
      apiContract.updateAccount.errors[409].parse(duplicate.json()).fieldErrors,
    ).toEqual({
      email: "An account with this email address already exists.",
      username: "This username is already taken.",
    });
  });

  it("validates updates and requires a session", async () => {
    const app = await testApp();
    const cookies = sessionCookie(await register(app));

    const invalid = await app.inject({
      method: "PATCH",
      url: apiContract.updateAccount.path,
      cookies,
      payload: { displayName: "", username: "x", email: "invalid" },
    });
    const guest = await app.inject({
      method: "PATCH",
      url: apiContract.updateAccount.path,
      payload: {
        displayName: "Valid Name",
        username: "valid_name",
        email: "valid@example.com",
      },
    });

    expect(invalid.statusCode).toBe(400);
    expect(
      apiContract.updateAccount.errors[400].parse(invalid.json()).fieldErrors,
    ).toEqual({
      displayName: "Enter a display name.",
      email: "Enter a valid email address.",
      username: "Username must be at least 3 characters.",
    });
    expect(guest.statusCode).toBe(401);
  });

  it("deletes the account, all sessions, and the current cookie", async () => {
    const accounts = createMemoryAccountStore();
    const app = await testApp(accounts);
    const cookies = sessionCookie(await register(app));

    const response = await app.inject({
      method: "DELETE",
      url: apiContract.deleteAccount.path,
      cookies,
    });

    expect(response.statusCode).toBe(200);
    expect(apiContract.deleteAccount.response.parse(response.json())).toEqual({
      status: "ok",
    });
    expect(
      response.cookies.find(({ name }) => name === SESSION_COOKIE)?.value,
    ).toBe("");
    expect(await accounts.findCredentials(registration.email)).toBeUndefined();

    const afterDeletion = await app.inject({
      method: "GET",
      url: apiContract.account.path,
      cookies,
    });
    expect(afterDeletion.statusCode).toBe(401);
  });

  it("does not allow guests to delete accounts", async () => {
    const app = await testApp();
    const response = await app.inject({
      method: "DELETE",
      url: apiContract.deleteAccount.path,
    });
    expect(response.statusCode).toBe(401);
  });
});

describe("password recovery", () => {
  it("uses the same confirmation for unknown addresses and resets once while revoking existing sessions", async () => {
    const sent: import("../mail/delivery.js").Email[] = [];
    const accounts = createMemoryAccountStore();
    const app = await buildApp({
      accounts,
      livekit,
      privateLobbies: createMemoryPrivateLobbyStore(),
      livekitPublicUrl: "ws://localhost:7880",
      tokenTtlSeconds: 60,
      publicOrigin: "https://example.test",
      mail: {
        async send(message) {
          sent.push(message);
        },
      },
    });
    apps.push(app);
    const registered = await register(app);
    const cookies = sessionCookie(registered);
    const requestReset = (email: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/forgot-password",
        payload: { email },
      });
    const known = await requestReset("ada@example.com");
    const unknown = await requestReset("unknown@example.com");
    expect(known.json()).toEqual(unknown.json());
    expect(sent).toHaveLength(1);
    const url = new URL(sent[0]!.text.trim().split("\n").at(-1)!);
    const token = new URLSearchParams(url.hash.slice(1)).get("token")!;
    const payload = {
      token,
      password: "new-analytical-password",
      confirmPassword: "new-analytical-password",
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/reset-password",
          payload: { ...payload, confirmPassword: "different-password" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/reset-password",
          payload,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/reset-password",
          payload,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: "GET", url: "/api/account", cookies }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: {
            identifier: "ada@example.com",
            password: registration.password,
          },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: {
            identifier: "ada@example.com",
            password: payload.password,
          },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("rejects expired reset tokens", async () => {
    const accounts = createMemoryAccountStore();
    const app = await testApp(accounts);
    const registered = await register(app);
    const account = apiContract.register.response.parse(
      registered.json(),
    ).account;
    const { hashSessionToken } = await import("./store.js");
    const token = "expired-reset-token-with-more-than-32-characters";
    await accounts.saveReset(
      account.id,
      hashSessionToken(token),
      new Date(Date.now() - 1000),
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/reset-password",
          payload: {
            token,
            password: "new-password",
            confirmPassword: "new-password",
          },
        })
      ).statusCode,
    ).toBe(400);
  });
});
