// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AdminPrompts, { clientAction, clientLoader } from "./admin-prompts";

const fetchMock = vi.fn<typeof fetch>();
const account = {
  id: "0f7f2c2e-9d1b-4d3c-8f33-5b6f0d8f5a10",
  displayName: "Prompt Admin",
  username: "admin",
  email: "admin@example.test",
  createdAt: "2026-09-01T12:00:00.000Z",
  isAdmin: true,
};
const prompt = {
  id: "dream-cheating",
  title: "Can you cheat in a dream?",
  category: "Philosophy",
  sides: ["Yes: intention still matters", "No: dreams are involuntary"],
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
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

function renderAdminPrompts() {
  let prompts = [prompt];
  fetchMock.mockImplementation(async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url === "/api/account") return jsonResponse(200, { account });
    if (url === "/api/prompts") return jsonResponse(200, prompts);
    if (
      url === "/api/admin/prompts/dream-cheating" &&
      init?.method === "DELETE"
    ) {
      prompts = [];
      return jsonResponse(200, { status: "ok" });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  const router = createMemoryRouter(
    [
      {
        path: "/admin/prompts",
        action: clientAction,
        loader: clientLoader,
        element: <AdminPrompts />,
      },
    ],
    { initialEntries: ["/admin/prompts"] },
  );
  render(<RouterProvider router={router} />);
}

describe("Admin prompt removal", () => {
  it("requires confirmation before deleting a prompt", async () => {
    renderAdminPrompts();
    expect(screen.queryByLabelText("Prompt ID")).not.toBeInTheDocument();

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove prompt" }),
    );
    expect(
      screen.getByRole("heading", {
        name: "Are you sure you want to delete this prompt?",
      }),
    ).toBeVisible();
    expect(screen.getByText(/Can you cheat in a dream\?/)).toBeVisible();
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          url === "/api/admin/prompts/dream-cheating" &&
          init?.method === "DELETE",
      ),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("heading", {
        name: "Are you sure you want to delete this prompt?",
      }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove prompt" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete prompt" }));

    expect(await screen.findByText("Prompt removed.")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/prompts/dream-cheating",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
