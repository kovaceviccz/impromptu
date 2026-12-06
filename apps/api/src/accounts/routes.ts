import { randomBytes } from "node:crypto";
import { hashSessionToken } from "./store.js";
import {
  linkEmail,
  SendingLimits,
  type MailDelivery,
} from "../mail/delivery.js";
import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";

import { accountContracts } from "./contract.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import type { AccountStore } from "./store.js";
import type { DebateResultStore } from "../statistics/store.js";

export const SESSION_COOKIE = "impromptu_session";

const duplicateMessages = {
  email: "An account with this email address already exists.",
  username: "This username is already taken.",
} as const;

export type AccountRoutesOptions = {
  accounts: AccountStore;
  debateResults: DebateResultStore;
  mail?: MailDelivery;
  publicOrigin?: string;
  mailboxAccountIds?: string[];
  adminEmails?: string[];
  secureCookies: boolean;
};

export const accountRoutes: FastifyPluginAsyncZod<
  AccountRoutesOptions
> = async (
  app,
  {
    accounts,
    debateResults,
    secureCookies,
    mail,
    publicOrigin,
    mailboxAccountIds,
    adminEmails,
  },
) => {
  const adminEmailSet = new Set(
    adminEmails?.map((email) => email.trim().toLowerCase()).filter(Boolean),
  );
  function withAdminAccess<T extends { email: string }>(account: T) {
    return adminEmailSet.has(account.email.toLowerCase())
      ? { ...account, isAdmin: true as const }
      : account;
  }

  // Compared against when no account matches, so a missing account and a
  // wrong password take similar time.
  const unmatchedPasswordHash = hashPassword("unmatched-account-password");

  async function currentAccount(request: FastifyRequest) {
    const token = request.cookies[SESSION_COOKIE];
    const account = token
      ? await accounts.findSessionAccount(token)
      : undefined;
    if (!account) return undefined;
    const withMailboxAccess = mailboxAccountIds?.includes(account.id)
      ? { ...account, mailboxAccess: true as const }
      : account;
    return withAdminAccess(withMailboxAccess);
  }

  async function startSession(reply: FastifyReply, accountId: string) {
    const { token, expiresAt } = await accounts.createSession(accountId);
    reply.setCookie(SESSION_COOKIE, token, {
      expires: expiresAt,
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: secureCookies,
    });
  }

  app.setErrorHandler((error: FastifyError, _request, reply) => {
    if (!error.validation || error.validationContext !== "body") throw error;

    const fieldErrors: Record<string, string> = {};
    for (const issue of error.validation) {
      const field = issue.instancePath.split("/")[1];
      if (field && !(field in fieldErrors)) {
        fieldErrors[field] = issue.message ?? "Enter a valid value.";
      }
    }
    return reply
      .code(400)
      .send({ message: "Check the highlighted fields.", fieldErrors });
  });

  const limits = new SendingLimits();
  app.post(
    accountContracts.forgotPassword.path,
    {
      schema: {
        body: accountContracts.forgotPassword.body,
        response: {
          200: accountContracts.forgotPassword.response,
          ...accountContracts.forgotPassword.errors,
        },
      },
    },
    async (request) => {
      const email = request.body.email;
      if (
        limits.allow(`ip:${request.ip}`, 10, 3600000) &&
        limits.allow(`email:${email}`, 3, 3600000)
      ) {
        const credentials = await accounts.findCredentials(email);
        if (credentials && mail && publicOrigin) {
          const token = randomBytes(32).toString("base64url");
          await accounts.saveReset(
            credentials.account.id,
            hashSessionToken(token),
            new Date(Date.now() + 30 * 60 * 1000),
          );
          try {
            await mail.send(
              linkEmail(
                email,
                "Reset password",
                "Use this link within 30 minutes to reset your password. If you did not request this, you can ignore this message.",
                `${publicOrigin}/reset-password#token=${token}`,
              ),
            );
          } catch {
            app.log.error("Password recovery email could not be submitted");
          }
        }
      }
      return { status: "ok" as const };
    },
  );
  app.post(
    accountContracts.resetPassword.path,
    {
      schema: {
        body: accountContracts.resetPassword.body,
        response: {
          200: accountContracts.resetPassword.response,
          ...accountContracts.resetPassword.errors,
        },
      },
    },
    async (request, reply) => {
      if (
        !limits.allow(`reset:${request.ip}`, 20, 3600000) ||
        !(await accounts.consumeReset(
          hashSessionToken(request.body.token),
          await hashPassword(request.body.password),
        ))
      )
        return reply.code(400).send({
          message: "This reset link is invalid or expired. Request a new link.",
          fieldErrors: {},
        });
      reply.clearCookie(SESSION_COOKIE, { path: "/" });
      return { status: "ok" as const };
    },
  );
  app.post(
    accountContracts.register.path,
    {
      schema: {
        body: accountContracts.register.body,
        response: {
          201: accountContracts.register.response,
          400: accountContracts.register.errors[400],
          409: accountContracts.register.errors[409],
        },
      },
    },
    async (request, reply) => {
      const { email, password, username } = request.body;
      if (adminEmailSet.has(email.toLowerCase())) {
        return reply.code(409).send({
          message: "This email address is reserved for an administrator.",
          fieldErrors: {
            email: "This email address is reserved. Contact the site operator.",
          },
        });
      }
      const result = await accounts.create({
        email,
        passwordHash: await hashPassword(password),
        username,
      });

      if ("duplicates" in result) {
        return reply.code(409).send({
          message: "An account with these details already exists.",
          fieldErrors: Object.fromEntries(
            result.duplicates.map((field) => [field, duplicateMessages[field]]),
          ),
        });
      }

      await startSession(reply, result.account.id);
      return reply.code(201).send({ account: withAdminAccess(result.account) });
    },
  );

  app.post(
    accountContracts.login.path,
    {
      schema: {
        body: accountContracts.login.body,
        response: {
          200: accountContracts.login.response,
          400: accountContracts.login.errors[400],
          401: accountContracts.login.errors[401],
          403: accountContracts.login.errors[403],
        },
      },
    },
    async (request, reply) => {
      const credentials = await accounts.findLoginCredentials(
        request.body.identifier,
      );
      const passwordMatches = await verifyPassword(
        request.body.password,
        credentials?.passwordHash ?? (await unmatchedPasswordHash),
      );

      if (!credentials || !passwordMatches) {
        return reply.code(401).send({
          message: "Incorrect username, email, or password.",
        });
      }
      if (credentials.disabled) {
        return reply
          .code(403)
          .send({ message: "This account has been disabled." });
      }

      await startSession(reply, credentials.account.id);
      return { account: withAdminAccess(credentials.account) };
    },
  );

  app.post(
    accountContracts.logout.path,
    { schema: { response: { 200: accountContracts.logout.response } } },
    async (request, reply) => {
      const token = request.cookies[SESSION_COOKIE];
      if (token) await accounts.deleteSession(token);
      reply.clearCookie(SESSION_COOKIE, { path: "/" });
      return { status: "ok" as const };
    },
  );

  app.get(
    accountContracts.session.path,
    { schema: { response: { 200: accountContracts.session.response } } },
    async (request) => ({ account: (await currentAccount(request)) ?? null }),
  );

  app.get(
    accountContracts.account.path,
    {
      schema: {
        response: {
          200: accountContracts.account.response,
          401: accountContracts.account.errors[401],
        },
      },
    },
    async (request, reply) => {
      const account = await currentAccount(request);
      if (!account) {
        return reply.code(401).send({ message: "Log in to continue." });
      }
      return { account };
    },
  );

  app.get(
    accountContracts.accountStatistics.path,
    {
      schema: {
        response: {
          200: accountContracts.accountStatistics.response,
          401: accountContracts.accountStatistics.errors[401],
        },
      },
    },
    async (request, reply) => {
      const account = await currentAccount(request);
      if (!account) {
        return reply.code(401).send({ message: "Log in to continue." });
      }
      return debateResults.statisticsFor(account.id);
    },
  );

  app.patch(
    accountContracts.updateAccount.path,
    {
      schema: {
        body: accountContracts.updateAccount.body,
        response: {
          200: accountContracts.updateAccount.response,
          400: accountContracts.updateAccount.errors[400],
          401: accountContracts.updateAccount.errors[401],
          409: accountContracts.updateAccount.errors[409],
        },
      },
    },
    async (request, reply) => {
      const account = await currentAccount(request);
      if (!account) {
        return reply.code(401).send({ message: "Log in to continue." });
      }

      if (
        request.body.email.toLowerCase() !== account.email.toLowerCase() &&
        adminEmailSet.has(request.body.email.toLowerCase())
      ) {
        return reply.code(409).send({
          message: "This email address is reserved for an administrator.",
          fieldErrors: {
            email: "This email address is reserved. Contact the site operator.",
          },
        });
      }
      const result = await accounts.update(account.id, request.body);
      if (!result) {
        reply.clearCookie(SESSION_COOKIE, { path: "/" });
        return reply.code(401).send({ message: "Log in to continue." });
      }
      if ("duplicates" in result) {
        return reply.code(409).send({
          message: "An account with these details already exists.",
          fieldErrors: Object.fromEntries(
            result.duplicates.map((field) => [field, duplicateMessages[field]]),
          ),
        });
      }
      return { account: withAdminAccess(result.account) };
    },
  );

  app.put(
    accountContracts.updateAvatar.path,
    {
      schema: {
        body: accountContracts.updateAvatar.body,
        response: {
          200: accountContracts.updateAvatar.response,
          400: accountContracts.updateAvatar.errors[400],
          401: accountContracts.updateAvatar.errors[401],
        },
      },
    },
    async (request, reply) => {
      const account = await currentAccount(request);
      if (!account) {
        return reply.code(401).send({ message: "Log in to continue." });
      }
      const result = await accounts.updateAvatar(account.id, request.body);
      if (!result) {
        reply.clearCookie(SESSION_COOKIE, { path: "/" });
        return reply.code(401).send({ message: "Log in to continue." });
      }
      return { account: withAdminAccess(result.account) };
    },
  );

  app.delete(
    accountContracts.deleteAccount.path,
    {
      schema: {
        response: {
          200: accountContracts.deleteAccount.response,
          401: accountContracts.deleteAccount.errors[401],
        },
      },
    },
    async (request, reply) => {
      const account = await currentAccount(request);
      if (!account) {
        return reply.code(401).send({ message: "Log in to continue." });
      }

      await accounts.delete(account.id);
      reply.clearCookie(SESSION_COOKIE, { path: "/" });
      return { status: "ok" as const };
    },
  );

  app.get(
    accountContracts.adminAccounts.path,
    {
      schema: {
        response: {
          200: accountContracts.adminAccounts.response,
          401: accountContracts.adminAccounts.errors[401],
          403: accountContracts.adminAccounts.errors[403],
        },
      },
    },
    async (request, reply) => {
      const account = await currentAccount(request);
      if (!account)
        return reply.code(request.cookies[SESSION_COOKIE] ? 403 : 401).send({
          message: request.cookies[SESSION_COOKIE]
            ? "Administrator access required."
            : "Log in to continue.",
        });
      if (!account.isAdmin)
        return reply
          .code(403)
          .send({ message: "Administrator access required." });
      return accounts.listForAdmin();
    },
  );

  app.post(
    accountContracts.disableAccount.path,
    {
      schema: {
        params: accountContracts.disableAccount.params,
        response: {
          200: accountContracts.disableAccount.response,
          401: accountContracts.disableAccount.errors[401],
          403: accountContracts.disableAccount.errors[403],
          404: accountContracts.disableAccount.errors[404],
        },
      },
    },
    async (request, reply) => {
      const account = await currentAccount(request);
      if (!account)
        return reply.code(request.cookies[SESSION_COOKIE] ? 403 : 401).send({
          message: request.cookies[SESSION_COOKIE]
            ? "Administrator access required."
            : "Log in to continue.",
        });
      if (!account.isAdmin)
        return reply
          .code(403)
          .send({ message: "Administrator access required." });
      if (!(await accounts.disable(request.params.accountId)))
        return reply.code(404).send({ message: "Account not found." });
      return { status: "ok" as const };
    },
  );

  app.post(
    accountContracts.enableAccount.path,
    {
      schema: {
        params: accountContracts.enableAccount.params,
        response: {
          200: accountContracts.enableAccount.response,
          401: accountContracts.enableAccount.errors[401],
          403: accountContracts.enableAccount.errors[403],
          404: accountContracts.enableAccount.errors[404],
        },
      },
    },
    async (request, reply) => {
      const account = await currentAccount(request);
      if (!account)
        return reply.code(request.cookies[SESSION_COOKIE] ? 403 : 401).send({
          message: request.cookies[SESSION_COOKIE]
            ? "Administrator access required."
            : "Log in to continue.",
        });
      if (!account.isAdmin)
        return reply
          .code(403)
          .send({ message: "Administrator access required." });
      if (!(await accounts.enable(request.params.accountId)))
        return reply.code(404).send({ message: "Account not found." });
      return { status: "ok" as const };
    },
  );
};
