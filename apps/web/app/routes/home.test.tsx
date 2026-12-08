// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import type {
  JoinByCodeInput,
  JoinResult,
  LobbyCreateInput,
  PrivateLobbyPreview,
  SideUnavailableError,
  TopicPrompt,
  TopicStatus,
} from "@impromptu/api/contracts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  createLobbyMock,
  joinTopicByCodeMock,
  lookupPrivateLobbyMock,
  getTopicsMock,
  getPromptsMock,
  submitReportMock,
  getRoomParticipantsMock,
} = vi.hoisted(() => ({
  getRoomParticipantsMock: vi.fn<typeof import("../api").getRoomParticipants>(),
  getTopicsMock: vi.fn<() => Promise<TopicStatus[]>>(),
  getPromptsMock: vi.fn<() => Promise<TopicPrompt[]>>(),
  submitReportMock: vi.fn<typeof import("../api").submitReport>(),
  createLobbyMock: vi.fn<(input: LobbyCreateInput) => Promise<JoinResult>>(),
  joinTopicByCodeMock:
    vi.fn<
      (input: JoinByCodeInput) => Promise<JoinResult | SideUnavailableError>
    >(),
  lookupPrivateLobbyMock:
    vi.fn<(code: string) => Promise<PrivateLobbyPreview>>(),
}));

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  getTopics: getTopicsMock,
  getRoomParticipants: getRoomParticipantsMock,
  getPrompts: getPromptsMock,
  submitReport: submitReportMock,
  createLobby: createLobbyMock,
  joinTopicByCode: joinTopicByCodeMock,
  lookupPrivateLobby: lookupPrivateLobbyMock,
}));

import Home, { MEDIA_PERMISSION_MESSAGE, TopicList } from "./home";
import { rememberRoom, recalledRoom } from "../room-session";

beforeEach(() => {
  submitReportMock.mockResolvedValue({
    id: "5b122360-7845-40fb-8d01-782daefc7337",
    targetType: "lobby",
    targetId: "dream-cheating",
    targetName: "Should dreams influence our decisions?",
    reason: "Spam",
    details: "",
    reporterId: null,
    createdAt: "2026-09-01T12:00:00.000Z",
    archivedAt: null,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getTopicsMock.mockReset();
  getPromptsMock.mockReset();
  submitReportMock.mockReset();
  getRoomParticipantsMock.mockReset();
  sessionStorage.clear();
});

it("coalesces change events while a slow topic refresh is in flight", async () => {
  const source = Object.assign(new EventTarget(), {
    onopen: null,
    close: vi.fn<() => void>(),
  });
  vi.stubGlobal(
    "EventSource",
    vi.fn(function EventSource() {
      return source;
    }),
  );
  let resolveFirst!: (topics: TopicStatus[]) => void;
  let resolveSecond!: (topics: TopicStatus[]) => void;
  const first = new Promise<TopicStatus[]>((resolve) => {
    resolveFirst = resolve;
  });
  const second = new Promise<TopicStatus[]>((resolve) => {
    resolveSecond = resolve;
  });
  getTopicsMock.mockReturnValueOnce(first).mockReturnValueOnce(second);
  getPromptsMock.mockResolvedValue([]);
  const router = createMemoryRouter([
    {
      path: "/",
      loader: () => ({ account: null, topics: [] }),
      element: <Home />,
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByRole("heading", {
    name: "Choose a topic and side to debate",
  });
  await waitFor(() => expect(source.onopen).toEqual(expect.any(Function)));
  act(() => {
    for (let i = 0; i < 5; i++) source.dispatchEvent(new Event("changed"));
  });
  expect(getTopicsMock).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolveFirst([]);
    await first;
  });
  expect(getTopicsMock).toHaveBeenCalledTimes(2);
  await act(async () => {
    resolveSecond([]);
    await second;
  });
  expect(getTopicsMock).toHaveBeenCalledTimes(2);
});

describe("TopicList", () => {
  it("makes role intent explicit before joining and browses one topic at a time", async () => {
    const spectate =
      vi.fn<(input: Record<string, FormDataEntryValue>) => void>();
    const topics: TopicStatus[] = [
      {
        id: "dream-cheating",
        title: "Can you cheat in a dream?",
        sides: ["Yes: intention still matters", "No: dreams are involuntary"],
        tags: ["Casual", "Beginner-friendly"],
        sideAvailability: [true, false],
        debaterCount: 1,
        spectatorCount: 3,
        participants: [
          { displayName: "Alan", role: "debater", sideIndex: 1 },
          { displayName: "Spectator", role: "spectator", sideIndex: null },
        ],
      },
      {
        id: "moral-lying",
        title: "Is lying ever moral?",
        sides: ["Yes: context matters", "No: lying is always wrong"],
        sideAvailability: [false, false],
        debaterCount: 2,
        spectatorCount: 1,
        participants: [],
      },
    ];
    const router = createMemoryRouter([
      {
        path: "/",
        element: (
          <TopicList defaultDisplayName="ada_lovelace" topics={topics} />
        ),
      },
      {
        path: "/debates/:topicId",
        action: async ({ request }) => {
          spectate(Object.fromEntries(await request.formData()));
          return null;
        },
        element: null,
      },
    ]);

    render(<RouterProvider router={router} />);

    expect(screen.getByText("Can you cheat in a dream?")).toBeVisible();
    expect(screen.queryByText("Is lying ever moral?")).not.toBeInTheDocument();
    expect(screen.getByText("1 of 2")).toBeVisible();

    const dreamTopic = screen
      .getByText("Can you cheat in a dream?")
      .closest<HTMLDivElement>('[data-slot="card"]');
    expect(dreamTopic).not.toBeNull();

    const reportLobbyButton = within(dreamTopic!).getByRole("button", {
      name: "Report lobby: Can you cheat in a dream?",
    });
    expect(reportLobbyButton).toBeInTheDocument();
    fireEvent.click(reportLobbyButton);
    const reportDialog = screen.getByRole("dialog");
    expect(within(reportDialog).getByText("Select a reason")).toBeVisible();
    for (const reason of [
      "Inappropriate prompt",
      "Spam",
      "Scam or fraud",
      "Cheating",
      "Harassment",
      "Unsafe content",
      "Impersonation",
    ]) {
      expect(
        within(reportDialog).getByRole("radio", { name: reason }),
      ).toBeInTheDocument();
    }
    fireEvent.click(within(reportDialog).getByRole("radio", { name: "Spam" }));
    fireEvent.change(
      within(reportDialog).getByRole("textbox", {
        name: "Additional details (optional)",
      }),
      { target: { value: "The prompt appears to be fraudulent." } },
    );
    fireEvent.click(
      within(reportDialog).getByRole("button", { name: "Submit report" }),
    );
    expect(
      await within(reportDialog).findByText(
        "Thank you, your report has been submitted.",
      ),
    ).toBeVisible();
    expect(submitReportMock).toHaveBeenCalledWith({
      targetType: "lobby",
      targetId: "dream-cheating",
      targetName: "Can you cheat in a dream?",
      reason: "Spam",
      details: "The prompt appears to be fraudulent.",
    });
    fireEvent.click(within(reportDialog).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    expect(within(dreamTopic!).getByText("One side open")).toBeVisible();
    expect(within(dreamTopic!).getByLabelText("Lobby tags")).toHaveTextContent(
      "CasualBeginner-friendly",
    );
    expect(
      within(dreamTopic!)
        .getByLabelText("Lobby tags")
        .compareDocumentPosition(
          within(dreamTopic!).getByText("One side open"),
        ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(dreamTopic!).getByText("3 people watching")).toBeVisible();
    expect(
      within(dreamTopic!).getByText("Yes: intention still matters"),
    ).toBeVisible();
    expect(
      within(dreamTopic!).getByRole("button", {
        name: /Side taken.*No: dreams are involuntary/,
      }),
    ).toBeDisabled();
    expect(within(dreamTopic!).getByText("Alan is debating")).toBeVisible();
    expect(
      within(dreamTopic!).queryByText("Spectator is debating"),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(dreamTopic!).getByRole("button", {
        name: /Debate.*Yes: intention still matters/,
      }),
    );

    const debaterDialog = screen.getByRole("dialog");
    expect(within(debaterDialog).getByText("Debate this topic")).toBeVisible();
    expect(within(debaterDialog).getByText("Your position")).toBeVisible();
    expect(
      within(debaterDialog).getByPlaceholderText("Display name"),
    ).toBeRequired();
    expect(
      within(debaterDialog).getByPlaceholderText("Display name"),
    ).toHaveValue("ada_lovelace");
    fireEvent.click(
      within(debaterDialog).getByRole("button", { name: "Cancel" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next topic" }));
    expect(screen.getByText("2 of 2")).toBeVisible();
    const lyingTopic = screen
      .getByText("Is lying ever moral?")
      .closest<HTMLDivElement>('[data-slot="card"]');
    expect(lyingTopic).not.toBeNull();
    const takenSideButtons = within(lyingTopic!).getAllByRole("button", {
      name: /Side taken:/,
    });
    expect(takenSideButtons).toHaveLength(2);
    for (const button of takenSideButtons) expect(button).toBeDisabled();

    fireEvent.click(
      within(lyingTopic!).getByRole("button", { name: "Watch live" }),
    );
    await waitFor(() =>
      expect(spectate).toHaveBeenCalledWith({ intent: "spectator" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("filters public lobbies by tags, spectator count, and open sides", () => {
    const topics: TopicStatus[] = [
      {
        id: "casual-open",
        title: "Casual lobby with an open side",
        sides: ["Yes", "No"],
        category: "Philosophy",
        tags: ["Casual"],
        sideAvailability: [true, false],
        debaterCount: 1,
        spectatorCount: 3,
        participants: [],
      },
      {
        id: "casual-full",
        title: "Casual lobby with full sides",
        sides: ["Yes", "No"],
        category: "Society",
        tags: ["Casual"],
        sideAvailability: [false, false],
        debaterCount: 2,
        spectatorCount: 3,
        participants: [],
      },
      {
        id: "serious-open",
        title: "Serious lobby with an open side",
        sides: ["Yes", "No"],
        category: "Entertainment",
        tags: ["Serious"],
        sideAvailability: [false, true],
        debaterCount: 1,
        spectatorCount: 5,
        participants: [],
      },
      {
        id: "society-open",
        title: "Society lobby with an open side",
        sides: ["Yes", "No"],
        category: "Society",
        tags: ["Casual"],
        sideAvailability: [true, false],
        debaterCount: 1,
        spectatorCount: 4,
        participants: [],
      },
    ];
    const router = createMemoryRouter([
      {
        path: "/",
        element: <TopicList topics={topics} />,
      },
    ]);

    render(<RouterProvider router={router} />);

    fireEvent.click(screen.getByRole("button", { name: /^Filter/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByLabelText("Philosophy"));
    fireEvent.click(within(dialog).getByLabelText("Society"));
    fireEvent.click(within(dialog).getByLabelText("Casual"));
    fireEvent.change(within(dialog).getByLabelText("Minimum"), {
      target: { value: "2" },
    });
    fireEvent.change(within(dialog).getByLabelText("Maximum"), {
      target: { value: "4" },
    });
    fireEvent.click(
      within(dialog).getByLabelText("At least one debate side is open"),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Apply filters" }),
    );

    expect(screen.getByText("1 of 2")).toBeVisible();
    expect(screen.getByText("Casual lobby with an open side")).toBeVisible();
    expect(
      screen.queryByText("Casual lobby with full sides"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Serious lobby with an open side"),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next topic" }));
    expect(screen.getByText("2 of 2")).toBeVisible();
    expect(screen.getByText("Society lobby with an open side")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /^Filter/ }));
    const reopenedDialog = screen.getByRole("dialog");
    fireEvent.click(
      within(reopenedDialog).getByRole("button", { name: "Clear filters" }),
    );
    fireEvent.click(
      within(reopenedDialog).getByRole("button", { name: "Apply filters" }),
    );
    expect(screen.getByText("2 of 4")).toBeVisible();
  });

  it("explains why a debater was returned home", async () => {
    const router = createMemoryRouter(
      [
        {
          path: "/",
          loader: () => ({ account: null, topics: [] }),
          element: <Home />,
        },
      ],
      {
        initialEntries: [
          { pathname: "/", state: { mediaPermissionFailure: true } },
        ],
      },
    );

    render(<RouterProvider router={router} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      MEDIA_PERMISSION_MESSAGE,
    );
    await waitFor(() => expect(router.state.location.state).toBeNull());
    expect(screen.getByRole("alert")).toHaveTextContent(
      MEDIA_PERMISSION_MESSAGE,
    );
  });

  it("shows account links that reflect the session", async () => {
    const account = {
      id: "0f7f2c2e-9d1b-4d3c-8f33-5b6f0d8f5a10",
      displayName: "Ada Lovelace",
      username: "ada_lovelace",
      email: "ada@example.com",
      createdAt: "2026-09-01T12:00:00.000Z",
    };
    const guestRouter = createMemoryRouter([
      {
        path: "/",
        loader: () => ({ account: null, topics: [] }),
        element: <Home />,
      },
    ]);
    render(<RouterProvider router={guestRouter} />);

    const guestNav = await screen.findByRole("navigation", { name: "Account" });
    expect(
      within(guestNav).getByRole("link", { name: "Log in" }),
    ).toHaveAttribute("href", "/login");
    expect(within(guestNav).getAllByRole("link")).toHaveLength(1);
    cleanup();

    const memberRouter = createMemoryRouter([
      { path: "/", loader: () => ({ account, topics: [] }), element: <Home /> },
    ]);
    render(<RouterProvider router={memberRouter} />);

    const memberNav = await screen.findByRole("navigation", {
      name: "Account",
    });
    fireEvent.click(
      within(memberNav).getByRole("button", { name: "Ada Lovelace" }),
    );
    const profileMenu = screen.getByRole("menu", { name: "Ada Lovelace" });
    expect(
      within(profileMenu).getByRole("menuitem", { name: "Settings" }),
    ).toHaveAttribute("href", "/account");
    expect(
      within(profileMenu).getByRole("menuitem", { name: "Log Out" }),
    ).toBeInTheDocument();
    expect(
      within(memberNav).queryByRole("link", { name: "Log in" }),
    ).toBeNull();
  });

  it("creates a private lobby and automatically joins the creator", async () => {
    createLobbyMock.mockResolvedValue({
      lobbyId: "private-lobby-id",
      state: "WAITING",
      topicId: "private-lobby-id",
      topicTitle: "Dream debate",
      sides: ["Yes: dreams are vivid", "No: dreams are involuntary"],
      participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
      displayName: "Sam",
      role: "debater",
      sideIndex: 0,
      isCreator: true,
      hostIdentity: "debater-id",
      joinCode: "ABCD23",
      livekitUrl: "ws://localhost:7880",
      token: "private-creator-token",
    });
    const topics: TopicStatus[] = [
      {
        id: "dream-cheating",
        title: "Can you cheat in a dream?",
        sides: ["Yes", "No"],
        sideAvailability: [true, true],
        debaterCount: 0,
        spectatorCount: 0,
        participants: [],
      },
    ];
    const router = createMemoryRouter(
      [
        { path: "/", element: <TopicList topics={topics} /> },
        {
          path: "/debates/:topicId",
          element: <p>Connected to private lobby</p>,
        },
      ],
      { initialEntries: ["/"] },
    );

    render(<RouterProvider router={router} />);

    fireEvent.click(screen.getByRole("button", { name: "Create debate" }));
    expect(screen.getByRole("tab", { name: "Create" })).toHaveClass(
      "bg-primary",
      "text-primary-foreground",
    );
    fireEvent.click(screen.getByRole("tab", { name: "Join" }));
    expect(screen.getByRole("tab", { name: "Join" })).toHaveClass(
      "bg-primary",
      "text-primary-foreground",
    );
    fireEvent.click(screen.getByRole("tab", { name: "Create" }));
    expect(screen.getByLabelText("Topic question")).toBeDisabled();
    expect(screen.getByLabelText("Affirmative position")).toBeDisabled();
    expect(screen.getByLabelText("Opposing position")).toBeDisabled();
    expect(
      screen.getByText("Create and join").closest("button"),
    ).toBeDisabled();
    fireEvent.click(
      screen.getByRole("button", { name: "Select prewritten topic" }),
    );
    const topicBrowser = screen.getByRole("dialog", { name: "Browse topics" });
    expect(topicBrowser).toBeVisible();
    const entertainmentCategory = within(topicBrowser)
      .getByRole("checkbox", {
        name: "Entertainment",
      })
      .closest("label");
    expect(entertainmentCategory).toHaveTextContent("Entertainment");
    expect(screen.queryByLabelText("Prewritten topic")).not.toBeInTheDocument();
    fireEvent.click(
      within(topicBrowser).getByRole("checkbox", { name: "Entertainment" }),
    );
    const animeTopic = within(topicBrowser).getByRole("button", {
      name: "What is better, anime or manga?",
    });
    expect(animeTopic).toBeVisible();
    fireEvent.click(animeTopic);
    expect(screen.getByLabelText("Topic question")).toBeEnabled();
    expect(screen.getByLabelText("Affirmative position")).toBeEnabled();
    expect(screen.getByLabelText("Opposing position")).toBeEnabled();
    fireEvent.click(screen.getByRole("radio", { name: "Write your own" }));
    expect(screen.getByLabelText("Topic question")).toHaveValue("");
    expect(
      screen.getByRole("button", { name: "Create and join" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Select prewritten topic" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Choose a topic" }));
    expect(screen.getByLabelText("Affirmative position")).toHaveValue(
      "Anime: visual and audio experience",
    );
    expect(screen.getByLabelText("Opposing position")).toHaveValue(
      "Manga: the author's original intent",
    );
    fireEvent.click(screen.getByRole("radio", { name: "Write your own" }));
    fireEvent.change(screen.getByLabelText("Topic question"), {
      target: { value: "Dream debate" },
    });
    fireEvent.change(screen.getByLabelText("Affirmative position"), {
      target: { value: "Yes: dreams are vivid" },
    });
    fireEvent.change(screen.getByLabelText("Opposing position"), {
      target: { value: "No: dreams are involuntary" },
    });
    expect(
      screen.getByRole("button", { name: "Create and join" }),
    ).toBeDisabled();
    const categoryGroup = screen.getByRole("radiogroup", { name: "Category" });
    expect(within(categoryGroup).getAllByRole("radio")).toHaveLength(6);
    fireEvent.click(
      within(categoryGroup).getByRole("radio", { name: "Miscellaneous" }),
    );
    expect(
      within(categoryGroup).getByRole("radio", { name: "Miscellaneous" }),
    ).toBeChecked();
    expect(
      within(categoryGroup).getByRole("radio", { name: "Philosophy" }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "Create and join" }),
    ).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Visibility"), {
      target: { value: "private" },
    });
    expect(
      screen.getByRole("button", { name: "Create and join" }),
    ).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Creator display name"), {
      target: { value: "Sam" },
    });
    fireEvent.click(screen.getByText("Tags · Optional"));
    expect(
      screen
        .getByRole("checkbox", { name: "Beginner-friendly" })
        .closest("label"),
    ).toHaveClass("bg-emerald-50");
    expect(
      screen.getByRole("checkbox", { name: "Competitive" }).closest("label"),
    ).toHaveClass("bg-red-50");
    fireEvent.click(screen.getByRole("checkbox", { name: "Casual" }));
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Beginner-friendly" }),
    );
    expect(screen.getByRole("checkbox", { name: "Casual" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Serious" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Create and join" }));

    expect(await screen.findByText("Connected to private lobby")).toBeVisible();
    expect(createLobbyMock).toHaveBeenCalledWith({
      name: "Dream debate",
      sides: ["Yes: dreams are vivid", "No: dreams are involuntary"],
      category: "Miscellaneous",
      tags: ["Casual", "Beginner-friendly"],
      visibility: "private",
      displayName: "Sam",
      intent: "debater",
      sideIndex: 0,
    });
    expect(router.state.location.pathname).toBe("/debates/private-lobby-id");
    expect(router.state.location.state.joinResult).toMatchObject({
      lobbyId: "private-lobby-id",
      isCreator: true,
      hostIdentity: "debater-id",
      joinCode: "ABCD23",
      token: "private-creator-token",
    });
    expect(joinTopicByCodeMock).not.toHaveBeenCalled();
  });

  it("looks up a private lobby and offers only its available side or spectating", async () => {
    lookupPrivateLobbyMock.mockResolvedValue({
      id: "dream-cheating",
      lobbyId: "private-lobby-id",
      state: "WAITING",
      title: "Can you cheat in a dream?",
      sides: ["Yes: dreams are vivid", "No: dreams are involuntary"],
      sideAvailability: [false, true],
      debaterCount: 1,
      spectatorCount: 2,
      participants: [],
    });
    joinTopicByCodeMock.mockResolvedValue({
      lobbyId: "private-lobby-id",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: dreams are vivid", "No: dreams are involuntary"],
      participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
      displayName: "Sam",
      role: "debater",
      sideIndex: 1,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "private-debater-token",
    });
    const router = createMemoryRouter([
      { path: "/", element: <TopicList topics={[]} /> },
      {
        path: "/debates/:topicId",
        element: <p>Connected to private lobby</p>,
      },
    ]);

    render(<RouterProvider router={router} />);

    expect(
      screen.getByText("No debates are available right now."),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Create debate" }));
    fireEvent.click(screen.getByRole("tab", { name: "Join" }));
    fireEvent.change(screen.getByLabelText("Lobby code"), {
      target: { value: "abcd23" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find lobby" }));

    expect(await screen.findByText("Can you cheat in a dream?")).toBeVisible();
    const sidePicker = screen.getByLabelText("Position");
    expect(within(sidePicker).getAllByRole("option")).toHaveLength(2);
    expect(
      within(sidePicker).getByRole("option", { name: "Spectate" }),
    ).toBeInTheDocument();
    expect(sidePicker).toHaveValue("1");
    fireEvent.change(screen.getByLabelText("Your display name"), {
      target: { value: "Sam" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Join private lobby" }));

    expect(await screen.findByText("Connected to private lobby")).toBeVisible();
    expect(lookupPrivateLobbyMock).toHaveBeenCalledWith("ABCD23");
    expect(joinTopicByCodeMock).toHaveBeenCalledWith({
      code: "ABCD23",
      displayName: "Sam",
      intent: "debater",
      sideIndex: 1,
    });
  });

  it("allows spectating a private lobby when both sides are taken", async () => {
    lookupPrivateLobbyMock.mockResolvedValue({
      id: "dream-cheating",
      lobbyId: "private-lobby-id",
      state: "WAITING",
      title: "Can you cheat in a dream?",
      sides: ["Yes", "No"],
      sideAvailability: [false, false],
      debaterCount: 2,
      spectatorCount: 0,
      participants: [],
    });
    joinTopicByCodeMock.mockResolvedValue({
      lobbyId: "private-lobby-id",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes", "No"],
      participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
      displayName: "Sam",
      role: "spectator",
      sideIndex: null,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "private-spectator-token",
    });
    const router = createMemoryRouter([
      { path: "/", element: <TopicList topics={[]} /> },
      {
        path: "/debates/:topicId",
        element: <p>Connected to private lobby</p>,
      },
    ]);

    render(<RouterProvider router={router} />);

    expect(
      screen.getByText("No debates are available right now."),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Create debate" }));
    fireEvent.click(screen.getByRole("tab", { name: "Join" }));
    fireEvent.change(screen.getByLabelText("Lobby code"), {
      target: { value: "ABCD23" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find lobby" }));
    await screen.findByRole("option", { name: "Spectate" });
    fireEvent.change(screen.getByLabelText("Your display name"), {
      target: { value: "Sam" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Join private lobby" }));

    expect(await screen.findByText("Connected to private lobby")).toBeVisible();
    expect(joinTopicByCodeMock).toHaveBeenCalledWith({
      code: "ABCD23",
      displayName: "Sam",
      intent: "spectator",
    });
  });
});

it.each([true, false])(
  "checks the original debate session before rejoining after media failure (available: %s)",
  async (available) => {
    const join: JoinResult = {
      topicId: "dream-cheating",
      lobbyId: "dream-cheating",
      topicTitle: "A debate?",
      sides: ["Yes", "No"],
      participantIdentity: "a0000000-0000-4000-8000-000000000001",
      displayName: "Ada",
      role: "debater",
      sideIndex: 0,
      isCreator: false,
      hostIdentity: "grace",
      state: "DEBATE_IN_PROGRESS",
      token: "original-media-token",
      livekitUrl: "ws://localhost:7880",
    };
    rememberRoom(join);
    if (available)
      getRoomParticipantsMock.mockResolvedValue({
        state: "DEBATE_IN_PROGRESS",
        hostIdentity: "grace",
        participants: [],
        roundId: null,
        roundEndsAt: null,
        votingEndsAt: null,
        voteCounts: [0, 0],
        selectedVote: null,
      });
    else
      getRoomParticipantsMock.mockRejectedValue(new Error("Lobby not found"));
    const router = createMemoryRouter(
      [
        {
          path: "/",
          loader: () => ({ account: null, topics: [], prompts: [] }),
          element: <Home />,
        },
        { path: "/debates/:topicId", element: <p>Reconnected debate</p> },
      ],
      {
        initialEntries: [
          {
            pathname: "/",
            state: {
              mediaPermissionFailure: true,
              resumeTopicId: join.topicId,
            },
          },
        ],
      },
    );
    render(<RouterProvider router={router} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Rejoin debate" }),
    );
    expect(getRoomParticipantsMock).toHaveBeenCalledWith(join);
    const message = available
      ? "Reconnected debate"
      : "That debate is no longer available. Choose another lobby.";
    expect(await screen.findByText(message)).toBeVisible();
    expect(recalledRoom(join.topicId)).toEqual(available ? join : undefined);
    expect(router.state.location.pathname).toBe(
      available ? `/debates/${join.topicId}` : "/",
    );
  },
);
