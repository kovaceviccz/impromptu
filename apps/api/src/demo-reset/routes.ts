import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { demoResetContract, type DemoResetEvent } from "./contract.js";

export type DemoResetOperation = (
  report: (message: string) => void,
) => Promise<void>;
export type DemoMaintenance = { active: boolean };

export const demoResetRoutes: FastifyPluginAsyncZod<{
  maintenance: DemoMaintenance;
  reset?: DemoResetOperation;
  publicOrigin?: string;
}> = async (app, { maintenance, reset, publicOrigin }) => {
  app.post(
    demoResetContract.path,
    { schema: { body: demoResetContract.body } },
    async (request, reply) => {
      const origin = request.headers.origin;
      const expectedOrigin = new URL(
        publicOrigin ?? `${request.protocol}://${request.headers.host}`,
      ).origin;
      const allowed =
        origin &&
        URL.canParse(origin) &&
        new URL(origin).origin === expectedOrigin;
      if (
        !allowed ||
        request.headers[demoResetContract.confirmationHeader] !== "confirm"
      ) {
        return reply
          .code(403)
          .send({ message: "Open the reset page and use its Reset button." });
      }
      if (!reset)
        return reply.code(503).send({ message: "Demo reset is unavailable." });
      if (maintenance.active)
        return reply.code(409).send({ message: "A reset is already running." });
      maintenance.active = true;
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      });
      reply.raw.flushHeaders();
      const send = (event: DemoResetEvent) => {
        if (!reply.raw.destroyed) reply.raw.write(JSON.stringify(event) + "\n");
      };
      try {
        send({ state: "progress", message: "Starting demo reset…" });
        await reset((message) => send({ state: "progress", message }));
        send({
          state: "complete",
          message: "Reset complete. The demo is ready and the inbox is empty.",
        });
      } catch (error) {
        app.log.error({ err: error }, "Demo reset failed");
        send({
          state: "error",
          message: "Reset failed. Check the server log, then try again.",
        });
      } finally {
        maintenance.active = false;
        reply.raw.end();
      }
      return reply;
    },
  );
};
