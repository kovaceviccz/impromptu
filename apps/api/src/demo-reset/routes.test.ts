import Fastify from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
} from "@fastify/type-provider-zod";
import { expect, it, vi } from "vitest";
import { demoResetRoutes } from "./routes.js";

it("requires a same-origin explicit POST and streams completion without requiring an account", async () => {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const maintenance = { active: false };
  const reset = vi.fn<(report: (line: string) => void) => Promise<void>>(
    async (report) => {
      expect(maintenance.active).toBe(true);
      report("Database restored");
      report("Inbox empty");
    },
  );
  await app.register(demoResetRoutes, { maintenance, reset });
  try {
    for (const headers of [
      {},
      { origin: "https://other.test", "x-impromptu-reset": "confirm" },
    ]) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/demo-reset",
            headers,
            payload: { confirm: true },
          })
        ).statusCode,
      ).toBe(403);
    }
    expect(reset).not.toHaveBeenCalled();
    const result = await app.inject({
      method: "POST",
      url: "/api/demo-reset",
      headers: { origin: "http://localhost", "x-impromptu-reset": "confirm" },
      payload: { confirm: true },
    });
    expect(result.statusCode).toBe(200);
    expect(result.headers["content-type"]).toContain("application/x-ndjson");
    const events = result.body
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events.map((event) => event.message)).toContain("Inbox empty");
    expect(events.at(-1).state).toBe("complete");
    expect(maintenance.active).toBe(false);
  } finally {
    await app.close();
  }
});

it("rejects overlapping resets and reports failures without leaking the underlying error", async () => {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  const maintenance = { active: true };
  await app.register(demoResetRoutes, {
    maintenance,
    reset: async () => {
      throw new Error("private connection details");
    },
  });
  const input = {
    method: "POST" as const,
    url: "/api/demo-reset",
    headers: { origin: "http://localhost", "x-impromptu-reset": "confirm" },
    payload: { confirm: true },
  };
  try {
    expect((await app.inject(input)).statusCode).toBe(409);
    maintenance.active = false;
    const failed = await app.inject(input);
    expect(failed.body).toContain('"state":"error"');
    expect(failed.body).not.toContain("private connection details");
    expect(maintenance.active).toBe(false);
  } finally {
    await app.close();
  }
});
