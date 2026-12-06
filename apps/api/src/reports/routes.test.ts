import { afterEach, describe, expect, it } from "vitest";

import { createMemoryAccountStore } from "../accounts/store.js";
import { SESSION_COOKIE } from "../accounts/routes.js";
import { buildApp } from "../app.js";
import { apiContract } from "../contracts.js";
import { createMemoryPrivateLobbyStore } from "../lobbies/store.js";
import type { LiveKitGateway } from "../topics/livekit.js";
import { createMemoryReportStore } from "./store.js";

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];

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

describe("user reports", () => {
  it("delivers submitted reports to admins and archives resolved reports", async () => {
    const accounts = createMemoryAccountStore();
    const admin = await accounts.create({
      username: "admin_user",
      email: "admin@example.com",
      passwordHash: "unused",
    });
    if ("duplicates" in admin) throw new Error("Admin account creation failed");
    const session = await accounts.createSession(admin.account.id);
    const app = await buildApp({
      accounts,
      adminEmails: ["ADMIN@example.com"],
      livekit,
      privateLobbies: createMemoryPrivateLobbyStore(),
      livekitPublicUrl: "ws://localhost:7880",
      tokenTtlSeconds: 60,
      reports: createMemoryReportStore(),
    });
    apps.push(app);

    const submitted = await app.inject({
      method: "POST",
      url: apiContract.submitReport.path,
      payload: {
        targetType: "user",
        targetId: "member-id",
        targetName: "Reported member",
        reason: "Harassment",
        details: "Please review this interaction.",
      },
    });
    expect(submitted.statusCode).toBe(200);
    const report = apiContract.submitReport.response.parse(submitted.json());
    expect(report.reporterId).toBeNull();

    const received = await app.inject({
      method: "GET",
      url: apiContract.adminReports.path,
      cookies: { [SESSION_COOKIE]: session.token },
    });
    expect(apiContract.adminReports.response.parse(received.json())).toEqual([
      report,
    ]);

    const archived = await app.inject({
      method: "POST",
      url: apiContract.archiveReport.path.replace(":reportId", report.id),
      cookies: { [SESSION_COOKIE]: session.token },
    });
    expect(archived.statusCode).toBe(200);
    expect(
      apiContract.archiveReport.response.parse(archived.json()).archivedAt,
    ).toEqual(expect.any(String));
  });

  it("protects the report queue from non-admins", async () => {
    const app = await buildApp({
      accounts: createMemoryAccountStore(),
      livekit,
      privateLobbies: createMemoryPrivateLobbyStore(),
      livekitPublicUrl: "ws://localhost:7880",
      tokenTtlSeconds: 60,
    });
    apps.push(app);

    const response = await app.inject({
      method: "GET",
      url: apiContract.adminReports.path,
    });
    expect(response.statusCode).toBe(401);
  });
});
