// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { updateAvatarBodySchema } from "@impromptu/api/contracts";

import AccountPage, { clientAction, clientLoader } from "./account";

const fetchMock = vi.fn<typeof fetch>();
const account = {
  id: "0f7f2c2e-9d1b-4d3c-8f33-5b6f0d8f5a10",
  displayName: "Ada Lovelace",
  username: "ada_lovelace",
  email: "ada@example.com",
  createdAt: "2026-09-01T12:00:00.000Z",
};
const statistics = {
  totalDebates: 3,
  wins: 2,
  losses: 1,
  winPercentage: 66.67,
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

function loadedAccountResponse(
  input: string | URL | Request,
  currentAccount = account,
  currentStatistics = statistics,
) {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  return url === "/api/account/statistics"
    ? jsonResponse(200, currentStatistics)
    : jsonResponse(200, { account: currentAccount });
}

function renderAccount() {
  const router = createMemoryRouter(
    [
      {
        path: "/account",
        action: clientAction,
        loader: clientLoader,
        element: <AccountPage />,
      },
      { path: "/login", element: <p>Login page</p> },
      { path: "/", element: <p>Home</p> },
    ],
    { initialEntries: ["/account"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe("Account page", () => {
  it("sends guests to log in and remembers where they were going", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(401, { message: "Log in to continue." }),
    );

    const router = renderAccount();

    expect(await screen.findByText("Login page")).toBeVisible();
    expect(router.state.location.pathname).toBe("/login");
    expect(router.state.location.search).toBe("?redirectTo=%2Faccount");
  });

  it("shows the signed-in account on every visit while the session lasts", async () => {
    fetchMock.mockImplementation(async (input) => loadedAccountResponse(input));

    const router = renderAccount();

    expect(
      await screen.findByRole("heading", { name: "Your account" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Email")).toHaveValue("ada@example.com");
    expect(screen.getByRole("button", { name: "Ada Lovelace" })).toBeVisible();

    await router.navigate("/");
    await router.navigate("/account");
    expect(
      await screen.findByRole("heading", { name: "Your account" }),
    ).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/account",
      "/api/account/statistics",
      "/api/account",
      "/api/account/statistics",
    ]);
  });

  it("shows zero history and refreshes statistics on a later visit", async () => {
    let currentStatistics = {
      totalDebates: 0,
      wins: 0,
      losses: 0,
      winPercentage: 0,
    };
    fetchMock.mockImplementation(async (input) =>
      loadedAccountResponse(input, account, currentStatistics),
    );
    const router = renderAccount();

    expect(
      (await screen.findByText("Total debates")).parentElement,
    ).toHaveTextContent("0");
    expect(screen.getByText("Win percentage").parentElement).toHaveTextContent(
      "0%",
    );

    currentStatistics = statistics;
    await router.revalidate();
    await waitFor(() => {
      expect(screen.getByText("Total debates").parentElement).toHaveTextContent(
        "3",
      );
      expect(screen.getByText("Wins").parentElement).toHaveTextContent("2");
      expect(screen.getByText("Losses").parentElement).toHaveTextContent("1");
      expect(
        screen.getByText("Win percentage").parentElement,
      ).toHaveTextContent("66.67%");
    });
  });

  it("logs out and returns home", async () => {
    fetchMock.mockImplementation(async (input) =>
      input === "/api/auth/logout"
        ? jsonResponse(200, { status: "ok" })
        : loadedAccountResponse(input),
    );
    const router = renderAccount();

    fireEvent.click(
      await screen.findByRole("button", { name: "Ada Lovelace" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Log Out" }));

    expect(await screen.findByText("Home")).toBeVisible();
    expect(router.state.location.pathname).toBe("/");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/logout",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("picks and saves an avatar that then shows beside the account name", async () => {
    let currentAccount: typeof account & {
      avatar?: { icon: string; color: string } | null;
    } = { ...account, avatar: null };
    fetchMock.mockImplementation(async (input, init) => {
      if (input === "/api/account/avatar" && init?.method === "PUT") {
        currentAccount = {
          ...currentAccount,
          avatar: updateAvatarBodySchema.parse(
            JSON.parse(typeof init.body === "string" ? init.body : "null"),
          ),
        };
        return jsonResponse(200, { account: currentAccount });
      }
      return loadedAccountResponse(input, currentAccount);
    });
    renderAccount();

    const icons = within(
      await screen.findByRole("group", { name: "Icon" }),
    ).getAllByRole("radio");
    expect(icons).toHaveLength(12);
    expect(
      within(screen.getByRole("group", { name: "Color" })).getAllByRole(
        "radio",
      ),
    ).toHaveLength(8);
    const save = screen.getByRole("button", { name: "Save avatar" });
    expect(save).toBeDisabled();
    const headerLink = screen.getByRole("button", { name: "Ada Lovelace" });
    expect(headerLink.querySelector("[data-avatar]")).toHaveAttribute(
      "data-avatar",
      "default",
    );

    fireEvent.click(screen.getByRole("radio", { name: "Rocket" }));
    fireEvent.click(screen.getByRole("radio", { name: "Violet" }));
    expect(save).toBeEnabled();
    fireEvent.click(save);

    expect(await screen.findByText("Avatar saved.")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/account/avatar",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ icon: "rocket", color: "violet" }),
      }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Ada Lovelace" })
          .querySelector("[data-avatar]"),
      ).toHaveAttribute("data-avatar", "rocket:violet"),
    );
  });

  it("edits the display name, username, and email", async () => {
    const updatedAccount = {
      ...account,
      displayName: "Ada Byron",
      username: "ada_byron",
      email: "byron@example.com",
    };
    let currentAccount = account;
    fetchMock.mockImplementation(async (input, init) => {
      if (input === "/api/account" && init?.method === "PATCH") {
        currentAccount = updatedAccount;
        return jsonResponse(200, { account: updatedAccount });
      }
      return loadedAccountResponse(input, currentAccount);
    });
    renderAccount();

    fireEvent.change(await screen.findByLabelText("Display name"), {
      target: { value: "Ada Byron" },
    });
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "ada_byron" },
    });
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "byron@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("Profile updated.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Ada Byron" })).toBeVisible();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/account",
        expect.objectContaining({
          body: JSON.stringify({
            displayName: "Ada Byron",
            username: "ada_byron",
            email: "byron@example.com",
          }),
          method: "PATCH",
        }),
      ),
    );
  });

  it("shows profile validation errors", async () => {
    fetchMock.mockImplementation(async (input, init) => {
      if (input === "/api/account" && init?.method === "PATCH") {
        return jsonResponse(409, {
          message: "An account with these details already exists.",
          fieldErrors: { username: "This username is already taken." },
        });
      }
      return loadedAccountResponse(input);
    });
    renderAccount();

    fireEvent.change(await screen.findByLabelText("Username"), {
      target: { value: "existing_user" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(
      await screen.findByText("This username is already taken."),
    ).toBeVisible();
    expect(screen.getByLabelText("Username")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("requires confirmation before deleting the account", async () => {
    fetchMock.mockImplementation(async (input, init) => {
      if (input === "/api/account" && init?.method === "DELETE") {
        return jsonResponse(200, { status: "ok" });
      }
      return loadedAccountResponse(input);
    });
    const router = renderAccount();

    fireEvent.click(
      await screen.findByRole("button", { name: "Delete account" }),
    );
    expect(
      screen.getByRole("heading", { name: "Delete your account?" }),
    ).toBeVisible();
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          input === "/api/account" && init?.method === "DELETE",
      ),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Permanently delete" }));

    expect(await screen.findByText("Home")).toBeVisible();
    expect(router.state.location.pathname).toBe("/");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/account",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
