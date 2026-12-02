import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import type { FastifyRequest } from "fastify";

import { SESSION_COOKIE } from "../accounts/routes.js";
import type { AccountStore } from "../accounts/store.js";
import { SendingLimits } from "../mail/delivery.js";
import { reportContracts } from "./contract.js";
import type { ReportStore } from "./store.js";

export type ReportRoutesOptions = {
  accounts: AccountStore;
  adminEmails?: string[];
  reports: ReportStore;
};

export const reportRoutes: FastifyPluginAsyncZod<ReportRoutesOptions> = async (
  app,
  options,
) => {
  const admins = new Set(
    options.adminEmails?.map((email) => email.trim().toLowerCase()),
  );
  const limits = new SendingLimits();

  async function adminAccount(request: FastifyRequest) {
    const token = request.cookies[SESSION_COOKIE];
    const account = token
      ? await options.accounts.findSessionAccount(token)
      : undefined;
    return account && admins.has(account.email.toLowerCase())
      ? account
      : undefined;
  }

  const reportListeners = new Set<import("node:http").ServerResponse>();
  let reportRevision = 0;
  function publishReportChange() {
    reportRevision += 1;
    for (const response of reportListeners) {
      response.write(`event: changed\ndata: ${reportRevision}\n\n`);
    }
  }
  app.addHook("onClose", async () => {
    for (const response of reportListeners) response.end();
    reportListeners.clear();
  });

  app.get(reportContracts.adminReportEvents.path, async (request, reply) => {
    const account = await adminAccount(request);
    if (!account) {
      return reply.code(request.cookies[SESSION_COOKIE] ? 403 : 401).send({
        message: request.cookies[SESSION_COOKIE]
          ? "Administrator access required."
          : "Log in to continue.",
      });
    }
    reply.hijack();
    reply.raw.writeHead(200, {
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "content-type": "text/event-stream; charset=utf-8",
    });
    reply.raw.write(`event: changed\ndata: ${reportRevision}\n\n`);
    reportListeners.add(reply.raw);
    reply.raw.on("close", () => reportListeners.delete(reply.raw));
    return reply;
  });

  app.post(
    reportContracts.submitReport.path,
    {
      schema: {
        body: reportContracts.submitReport.body,
        response: {
          200: reportContracts.submitReport.response,
          429: reportContracts.submitReport.errors[429],
        },
      },
    },
    async (request, reply) => {
      if (!limits.allow(`report:${request.ip}`, 10, 3600000)) {
        return reply
          .code(429)
          .send({ message: "Too many reports. Try again later." });
      }
      const token = request.cookies[SESSION_COOKIE];
      const account = token
        ? await options.accounts.findSessionAccount(token)
        : undefined;
      const report = await options.reports.create({
        ...request.body,
        reporterId: account?.id ?? null,
      });
      publishReportChange();
      return report;
    },
  );

  app.get(
    reportContracts.adminReports.path,
    {
      schema: {
        response: {
          200: reportContracts.adminReports.response,
          401: reportContracts.adminReports.errors[401],
          403: reportContracts.adminReports.errors[403],
        },
      },
    },
    async (request, reply) => {
      const account = await adminAccount(request);
      if (!account)
        return reply.code(request.cookies[SESSION_COOKIE] ? 403 : 401).send({
          message: request.cookies[SESSION_COOKIE]
            ? "Administrator access required."
            : "Log in to continue.",
        });
      return options.reports.list();
    },
  );

  app.post(
    reportContracts.archiveReport.path,
    {
      schema: {
        params: reportContracts.archiveReport.params,
        response: {
          200: reportContracts.archiveReport.response,
          401: reportContracts.archiveReport.errors[401],
          403: reportContracts.archiveReport.errors[403],
          404: reportContracts.archiveReport.errors[404],
        },
      },
    },
    async (request, reply) => {
      const account = await adminAccount(request);
      if (!account)
        return reply.code(request.cookies[SESSION_COOKIE] ? 403 : 401).send({
          message: request.cookies[SESSION_COOKIE]
            ? "Administrator access required."
            : "Log in to continue.",
        });
      const report = await options.reports.archive(request.params.reportId);
      if (!report)
        return reply.code(404).send({ message: "Report not found." });
      publishReportChange();
      return report;
    },
  );
};
