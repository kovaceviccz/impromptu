import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import type { FastifyRequest } from "fastify";
import type { AccountStore } from "../accounts/store.js";
import { SESSION_COOKIE } from "../accounts/routes.js";
import {
  preparationContracts,
  preparationNoteSchema,
  preparationEvidenceSchema,
} from "./contract.js";
import type { PreparationStore } from "./store.js";
export const preparationRoutes: FastifyPluginAsyncZod<{
  accounts: AccountStore;
  preparation: PreparationStore;
}> = async (app, { accounts, preparation }) => {
  async function owner(request: FastifyRequest) {
    const token = request.cookies[SESSION_COOKIE];
    return token ? accounts.findSessionAccount(token) : undefined;
  }
  const get = preparationContracts.preparation;
  app.get(
    get.path,
    {
      schema: {
        params: get.params,
        response: { 200: get.response, ...get.errors },
      },
    },
    async (request, reply) => {
      const account = await owner(request);
      if (!account)
        return reply
          .code(401)
          .send({ message: "Log in to access your saved preparation." });
      return {
        accountId: account.id,
        ...(await preparation.read(account.id, request.params.kind)),
      };
    },
  );
  const save = preparationContracts.savePreparation;
  app.post(
    save.path,
    {
      errorHandler(error, _request, reply) {
        if (error.validation)
          return reply.code(400).send({
            message:
              "Check your preparation entries. A library can contain up to 200 entries.",
          });
        throw error;
      },
      schema: {
        params: save.params,
        body: save.body,
        response: { 200: save.response, ...save.errors },
      },
    },
    async (request, reply) => {
      const account = await owner(request);
      if (!account)
        return reply.code(401).send({
          message: "Your session expired. Log in again before saving.",
        });
      if (account.id !== request.body.accountId)
        return reply.code(403).send({
          message: "Your account changed. Reopen Preparation before saving.",
        });
      const itemSchema =
        request.params.kind === "notes"
          ? preparationNoteSchema
          : preparationEvidenceSchema;
      if (
        !request.body.items.every((item) => itemSchema.safeParse(item).success)
      )
        return reply.code(400).send({ message: "Invalid preparation entry." });
      const result = await preparation.save(
        account.id,
        request.params.kind,
        request.body.revision,
        request.body.items,
      );
      if (!result)
        return reply.code(409).send({
          message:
            "This library changed in another window or device. Copy your unsaved work, then reload the saved version.",
        });
      return { accountId: account.id, ...result };
    },
  );
};
