import Fastify from "fastify";
import cookie from "@fastify/cookie";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "@fastify/type-provider-zod";
import { afterEach, expect, it } from "vitest";
import { createMemoryAccountStore } from "../accounts/store.js";
import { SESSION_COOKIE } from "../accounts/routes.js";
import { createMemoryPreparationStore } from "./store.js";
import { preparationRoutes } from "./routes.js";
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
async function setup() {
  const accounts = createMemoryAccountStore();
  const preparation = createMemoryPreparationStore();
  async function account(username: string) {
    const result = await accounts.create({
      username,
      email: `${username}@example.test`,
      passwordHash: "test",
    });
    if (!("account" in result)) throw new Error("Duplicate test account");
    const session = await accounts.createSession(result.account.id);
    return {
      id: result.account.id,
      cookies: { [SESSION_COOKIE]: session.token },
    };
  }
  const alice = await account("alice");
  const bob = await account("bob");
  const app = Fastify().withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(cookie);
  await app.register(preparationRoutes, { accounts, preparation });
  apps.push(app);
  return { app, alice, bob };
}
const note = {
  id: "fe68c063-f89a-4665-9c14-30e74d7cb984",
  title: "Opening",
  body: "My argument",
};
it("requires a session and isolates each account's notes and evidence", async () => {
  const { app, alice, bob } = await setup();
  expect(
    (await app.inject({ method: "GET", url: "/api/preparation/notes" }))
      .statusCode,
  ).toBe(401);
  const save = {
    method: "POST" as const,
    url: "/api/preparation/notes",
    cookies: alice.cookies,
    payload: { accountId: alice.id, revision: 0, items: [note] },
  };
  expect((await app.inject({ ...save, cookies: {} })).statusCode).toBe(401);
  expect((await app.inject({ ...save, cookies: bob.cookies })).statusCode).toBe(
    403,
  );
  expect((await app.inject(save)).json()).toMatchObject({
    accountId: alice.id,
    revision: 1,
    items: [note],
  });
  expect(
    (
      await app.inject({ method: "GET", url: save.url, cookies: alice.cookies })
    ).json().items,
  ).toEqual([note]);
  expect(
    (
      await app.inject({ method: "GET", url: save.url, cookies: bob.cookies })
    ).json().items,
  ).toEqual([]);
  expect(
    (
      await app.inject({
        method: "GET",
        url: "/api/preparation/evidence",
        cookies: alice.cookies,
      })
    ).json().items,
  ).toEqual([]);
});
it("persists editing and deletion and rejects stale cross-device saves", async () => {
  const { app, alice } = await setup();
  const base = {
    method: "POST" as const,
    url: "/api/preparation/notes",
    cookies: alice.cookies,
  };
  await app.inject({
    ...base,
    payload: { accountId: alice.id, revision: 0, items: [note] },
  });
  const edit = { ...note, body: "Revised argument" };
  expect(
    (
      await app.inject({
        ...base,
        payload: { accountId: alice.id, revision: 1, items: [edit] },
      })
    ).json().revision,
  ).toBe(2);
  expect(
    (
      await app.inject({
        ...base,
        payload: { accountId: alice.id, revision: 1, items: [] },
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await app.inject({ method: "GET", url: base.url, cookies: alice.cookies })
    ).json().items,
  ).toEqual([edit]);
  expect(
    (
      await app.inject({
        ...base,
        payload: { accountId: alice.id, revision: 2, items: [] },
      })
    ).json().revision,
  ).toBe(3);
  expect(
    (
      await app.inject({ method: "GET", url: base.url, cookies: alice.cookies })
    ).json().items,
  ).toEqual([]);
});
it("validates evidence URLs, kinds, and duplicate IDs", async () => {
  const { app, alice } = await setup();
  const base = {
    method: "POST" as const,
    url: "/api/preparation/evidence",
    cookies: alice.cookies,
  };
  const evidence = {
    id: note.id,
    title: "Research",
    url: "https://example.com/",
    description: "Finding",
    category: "Science",
  };
  for (const items of [
    [note],
    [{ ...evidence, url: "javascript:alert(1)" }],
    [evidence, evidence],
  ]) {
    expect(
      (
        await app.inject({
          ...base,
          payload: { accountId: alice.id, revision: 0, items },
        })
      ).statusCode,
    ).toBe(400);
  }
  expect(
    (
      await app.inject({
        ...base,
        payload: { accountId: alice.id, revision: 0, items: [evidence] },
      })
    ).statusCode,
  ).toBe(200);
});
