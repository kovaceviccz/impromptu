// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AdminReports, { clientLoader } from "./admin-reports";

const fetchMock = vi.fn<typeof fetch>();
let reportEventListener: (() => void) | undefined;
class MockEventSource {
  onopen: (() => void) | null = null;
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: EventListener) {
    if (type === "changed") {
      reportEventListener = () => listener(new Event("changed"));
    }
  }
  close() {}
}
const admin = {
  id: "0f7f2c2e-9d1b-4d3c-8f33-5b6f0d8f5a10",
  displayName: "Admin",
  username: "admin",
  email: "admin@example.test",
  createdAt: "2026-09-01T12:00:00.000Z",
  isAdmin: true,
};
const member = {
  id: "e34482ee-1eef-4e8c-a9bb-b29f6f740530",
  displayName: "Member",
  username: "member",
  email: "member@example.test",
  createdAt: "2026-09-01T12:00:00.000Z",
};
const report = {
  id: "d392fa16-7d59-4904-a3ef-bc2dcf232480",
  targetType: "user",
  targetId: member.id,
  targetName: member.displayName,
  reason: "Harassment",
  details: "Review this interaction.",
  reporterId: null,
  createdAt: "2026-09-01T12:00:00.000Z",
  archivedAt: null,
};
const lobby = {
  id: "cc957b71-9381-4020-a93d-9318f49f245d",
  title: "Lobby to close",
  visibility: "private",
  state: "WAITING",
  participantCount: 2,
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  reportEventListener = undefined;
  vi.stubGlobal("EventSource", MockEventSource);
});

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderAdminReports() {
  fetchMock.mockImplementation(async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url === "/api/account") return jsonResponse(200, { account: admin });
    if (url === "/api/admin/reports") return jsonResponse(200, [report]);
    if (url === "/api/admin/accounts") {
      return jsonResponse(200, [
        { account: admin, disabled: false },
        { account: member, disabled: false },
      ]);
    }
    if (url === "/api/admin/lobbies") return jsonResponse(200, [lobby]);
    if (url === `/api/admin/reports/${report.id}/archive`) {
      return jsonResponse(200, {
        ...report,
        archivedAt: "2026-09-02T12:00:00.000Z",
      });
    }
    if (url === `/api/admin/accounts/${member.id}/disable`) {
      return jsonResponse(200, { status: "ok" });
    }
    if (url === `/api/admin/accounts/${member.id}/enable`) {
      return jsonResponse(200, { status: "ok" });
    }
    if (url === `/api/admin/lobbies/${lobby.id}/close`) {
      return jsonResponse(200, { status: "ok" });
    }
    throw new Error(`Unexpected request: ${url} ${init?.method ?? "GET"}`);
  });
  const router = createMemoryRouter(
    [
      {
        path: "/admin/reports",
        loader: clientLoader,
        element: <AdminReports />,
      },
    ],
    { initialEntries: ["/admin/reports"] },
  );
  render(<RouterProvider router={router} />);
}

describe("Admin report and moderation screen", () => {
  it("refreshes reports when a report change event arrives", async () => {
    renderAdminReports();
    expect(await screen.findByText("Open reports (1)")).toBeVisible();

    const secondReport = {
      ...report,
      id: "7eb9b801-0ed5-42f1-b4fb-e9e095a0bd2a",
      targetName: "Second reported member",
    };
    fetchMock.mockImplementation(async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url === "/api/admin/reports") {
        return jsonResponse(200, [secondReport, report]);
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    await waitFor(() =>
      expect(reportEventListener).toEqual(expect.any(Function)),
    );
    act(() => reportEventListener!());

    expect(await screen.findByText("Open reports (2)")).toBeVisible();
  });

  it("archives reports, disables accounts, and closes active lobbies", async () => {
    renderAdminReports();

    fireEvent.click(
      await screen.findByRole("button", { name: "Archive report" }),
    );
    expect(await screen.findByText("Archived reports (1)")).toBeVisible();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          url === `/api/admin/reports/${report.id}/archive` &&
          init?.method === "POST",
      ),
    ).toBe(true);

    fireEvent.click(screen.getByRole("tab", { name: "Accounts" }));
    fireEvent.click(screen.getByRole("button", { name: "Disable account" }));
    expect(await screen.findByText("Account disabled")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Enable account" }));
    expect(
      await screen.findByRole("button", { name: "Disable account" }),
    ).toBeVisible();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          url === `/api/admin/accounts/${member.id}/enable` &&
          init?.method === "POST",
      ),
    ).toBe(true);

    fireEvent.click(screen.getByRole("tab", { name: "Lobbies" }));
    fireEvent.click(screen.getByRole("button", { name: "Close lobby" }));
    expect(await screen.findByText("No active lobbies.")).toBeVisible();
  });
});
