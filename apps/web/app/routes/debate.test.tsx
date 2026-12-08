import { RoomChat } from "./debate";
// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import type {
  CompletedRound,
  JoinResult,
  RoundResults,
  SideUnavailableError,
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
import { type CSSProperties, type ReactNode, useState } from "react";
import {
  MemoryRouter,
  createMemoryRouter,
  RouterProvider,
  useLocation,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

type MockParticipant = {
  attributes: Record<string, string>;
  identity: string;
  isLocal?: boolean;
  name: string;
  permissions: { canPublish: boolean };
  publications?: Partial<Record<string, { isMuted: boolean }>>;
};

const defaultParticipants: MockParticipant[] = [
  {
    attributes: { "debate.vote": "0" },
    identity: "spectator-id",
    name: "Test spectator",
    permissions: { canPublish: false },
  },
  {
    attributes: { "debate.side": "0" },
    identity: "debater-id",
    name: "Debater guest",
    permissions: { canPublish: true },
  },
];

function encodedChatMessage(input: {
  id: string;
  message: string;
  senderIdentity?: string;
  senderName?: string;
  timestamp?: number;
  revision?: number;
  edited?: boolean;
  deleted?: boolean;
}) {
  return {
    payload: new TextEncoder().encode(
      JSON.stringify({
        senderIdentity: "another-id",
        senderName: "Another guest",
        timestamp: 2,
        ...input,
      }),
    ),
  };
}

const {
  disconnectRoom,
  joinRoom,
  leaveRoom,
  roomState,
  getParticipants,
  sendChat,
  updateChat,
  sendReaction,
  startDebateRequest,
  endRoundRequest,
  prepareNextRoundRequest,
  changePromptRequest,
  setReadinessRequest,
  submitVoteRequest,
  setAttributes,
  setName,
  localMedia,
} = vi.hoisted(() => ({
  updateChat: vi.fn<typeof import("../api").updateRoomChatMessage>(),
  submitVoteRequest: vi.fn<typeof import("../api").submitVote>(),
  endRoundRequest: vi.fn<typeof import("../api").endRound>(),
  prepareNextRoundRequest: vi.fn<typeof import("../api").prepareNextRound>(),
  setReadinessRequest: vi.fn<typeof import("../api").setDebaterReadiness>(),
  changePromptRequest: vi.fn<typeof import("../api").changeRoundPrompt>(),
  disconnectRoom: vi.fn<() => Promise<void>>(),
  joinRoom:
    vi.fn<
      (
        topicId: string,
        input: unknown,
      ) => Promise<JoinResult | SideUnavailableError>
    >(),
  roomState: {
    participants: [] as MockParticipant[],
    connection: "connected",
    metadataListeners: new Set<(metadata: string) => void>(),
    readinessListeners: new Set<(...args: unknown[]) => void>(),
    chatCallback: undefined as
      | ((message: { payload: Uint8Array }) => void)
      | undefined,
    reactionCallback: undefined as
      | ((message: { payload: Uint8Array }) => void)
      | undefined,
    lobbyCallback: undefined as
      | ((message: { payload: Uint8Array }) => void)
      | undefined,
  },
  getParticipants: vi.fn<typeof import("../api").getRoomParticipants>(),
  sendReaction: vi.fn<typeof import("../api").sendRoomReaction>(),
  leaveRoom:
    vi.fn<
      (topicId: string, lobbyId: string, token: string) => Promise<unknown>
    >(),
  sendChat: vi.fn<
    (input: {
      topicId: string;
      lobbyId: string;
      token: string;
      message: string;
    }) => Promise<{
      id: string;
      message: string;
      senderIdentity: string;
      senderName: string;
      timestamp: number;
    }>
  >(),
  startDebateRequest:
    vi.fn<
      (
        topicId: string,
        input: { lobbyId: string; token: string },
      ) => Promise<{ state: JoinResult["state"] }>
    >(),
  setAttributes: vi.fn<(attributes: Record<string, string>) => Promise<void>>(),
  setName: vi.fn<(name: string) => Promise<void>>(),
  localMedia: {
    camera: true,
    microphone: true,
    setCameraEnabled: vi.fn<(enabled: boolean) => Promise<void>>(),
    setMicrophoneEnabled: vi.fn<(enabled: boolean) => Promise<void>>(),
  },
}));

function readyRoster(roundId: string | null = null) {
  return {
    version: "a0000000-0000-4000-8000-000000000001",
    roundId,
    debaters: roomState.participants
      .filter((p) => p.permissions?.canPublish)
      .map((p) => ({
        identity: p.identity,
        displayName: p.name ?? "Debater",
        sideIndex:
          p.attributes["debate.side"] === "1" ? (1 as const) : (0 as const),
        ready: true,
      })),
  };
}

async function broadcastPhase(state: JoinResult["state"]) {
  const previous = await getParticipants.mock.results.at(-1)?.value;
  getParticipants.mockResolvedValue({
    hostIdentity: null,
    participants: [],
    ...previous,
    state,
  });
  await act(async () => {
    for (const listener of roomState.metadataListeners) listener(state);
  });
}

beforeEach(() => {
  submitVoteRequest.mockImplementation(async (_, input) => ({
    roundId: "11111111-1111-4111-8111-111111111111",
    votingEndsAt: new Date(Date.now() + 30000).toISOString(),
    voteCounts: input.choice === "1" ? [0, 1] : [0, 0],
    selectedVote: input.choice,
  }));
  roomState.participants = defaultParticipants;
  roomState.connection = "connected";
  roomState.metadataListeners.clear();
  roomState.readinessListeners.clear();
  localMedia.camera = true;
  localMedia.microphone = true;
  roomState.lobbyCallback = undefined;
  localMedia.setCameraEnabled.mockResolvedValue();
  localMedia.setMicrophoneEnabled.mockResolvedValue();
  roomState.chatCallback = undefined;
  roomState.reactionCallback = undefined;
  sendReaction.mockImplementation(async ({ emoji }) => ({
    id: crypto.randomUUID(),
    emoji,
    senderIdentity: "spectator-id",
  }));
  getParticipants.mockResolvedValue({
    hostIdentity: null,
    state: "WAITING",
    roundId: "11111111-1111-4111-8111-111111111111",
    votingEndsAt: new Date(Date.now() + 30000).toISOString(),
    voteCounts: [1, 0],
    selectedVote: "0",
    participants: [],
  });
  sendChat.mockImplementation(async ({ message }) => ({
    id: "9ba90889-f928-4785-bd33-ce5df26992ee",
    message,
    senderIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
    senderName: "Test spectator",
    timestamp: 2,
  }));
  sessionStorage.clear();
  localStorage.clear();
});

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  joinTopic: joinRoom,
  leaveTopic: leaveRoom,
  startDebate: startDebateRequest,
  endRound: endRoundRequest,
  prepareNextRound: prepareNextRoundRequest,
  changeRoundPrompt: changePromptRequest,
  setDebaterReadiness: setReadinessRequest,
  submitVote: submitVoteRequest,
  getRoomParticipants: getParticipants,
  sendRoomChatMessage: sendChat,
  getPrompts: vi.fn<typeof import("../api").getPrompts>().mockResolvedValue([]),
  updateRoomChatMessage: updateChat,
  sendRoomReaction: sendReaction,
  submitReport: vi
    .fn<typeof import("../api").submitReport>()
    .mockResolvedValue({
      id: "5b122360-7845-40fb-8d01-782daefc7337",
      targetType: "user",
      targetId: "user-id",
      targetName: "Another guest",
      reason: "Other",
      details: "",
      reporterId: null,
      createdAt: "2026-09-01T12:00:00.000Z",
      archivedAt: null,
    }),
}));

vi.mock("@livekit/components-react", async () => {
  const { useEffect } = await import("react");
  return {
    LiveKitRoom: ({
      audio,
      children,
      connect,
      onMediaDeviceFailure,
      token,
      video,
    }: {
      audio: boolean;
      children: ReactNode;
      connect: boolean;
      onMediaDeviceFailure?: () => void;
      token: string;
      video: boolean | { resolution: { height: number; width: number } };
    }) => (
      <div
        data-testid="livekit-room"
        data-audio={audio}
        data-connect={connect}
        data-token={token}
        data-video={Boolean(video)}
        data-video-height={
          typeof video === "object" ? video.resolution.height : undefined
        }
        data-video-width={
          typeof video === "object" ? video.resolution.width : undefined
        }
      >
        {children}
        <button type="button" onClick={onMediaDeviceFailure}>
          Simulate media failure
        </button>
      </div>
    ),
    RoomAudioRenderer: () => null,
    VideoTrack: ({
      onPlaying,
      style,
    }: {
      onPlaying?: () => void;
      style?: CSSProperties;
    }) => (
      <video data-testid="video-track" style={style} onPlaying={onPlaying}>
        <track kind="captions" />
      </video>
    ),
    useDataChannel: (
      topic: string,
      onMessage: (message: { payload: Uint8Array }) => void,
    ) => {
      useEffect(() => {
        if (topic === "impromptu.reaction") {
          roomState.reactionCallback = onMessage;
          return () => {
            if (roomState.reactionCallback === onMessage) {
              roomState.reactionCallback = undefined;
            }
          };
        }
        if (topic === "impromptu.lobby") {
          roomState.lobbyCallback = onMessage;
          return () => {
            if (roomState.lobbyCallback === onMessage) {
              roomState.lobbyCallback = undefined;
            }
          };
        }
        roomState.chatCallback = onMessage;
        onMessage({
          payload: new TextEncoder().encode(
            JSON.stringify({
              id: "5b122360-7845-40fb-8d01-782daefc7337",
              message: "Hello room",
              senderIdentity: "another-id",
              senderName: "Another guest",
              timestamp: 1,
            }),
          ),
        });
        return () => {
          if (roomState.chatCallback === onMessage) {
            roomState.chatCallback = undefined;
          }
        };
      }, [onMessage, topic]);
      return {
        isSending: false,
        message: undefined,
        send: vi.fn<(payload: Uint8Array) => Promise<void>>(),
      };
    },
    useParticipants: () =>
      roomState.participants.map((participant) => ({
        ...participant,
        getTrackPublication: (source: string) =>
          participant.publications?.[source],
      })),
    useLocalParticipant: () => ({
      cameraTrack: {},
      isCameraEnabled: localMedia.camera,
      isMicrophoneEnabled: localMedia.microphone,
      localParticipant: {
        setCameraEnabled: localMedia.setCameraEnabled,
        setMicrophoneEnabled: localMedia.setMicrophoneEnabled,
      },
      microphoneTrack: {},
    }),
    useConnectionState: () => roomState.connection,
    useRoomContext: () => ({
      disconnect: disconnectRoom,
      localParticipant: {
        attributes: { "debate.vote": "0" },
        setAttributes,
        setName,
      },
      on: (event: string, listener: (...args: unknown[]) => void) => {
        if (event === "dataReceived")
          roomState.readinessListeners.add(listener);
        if (event === "roomMetadataChanged") {
          roomState.metadataListeners.add(listener);
        }
      },
      off: (event: string, listener: (...args: unknown[]) => void) => {
        if (event === "dataReceived")
          roomState.readinessListeners.delete(listener);
        if (event === "roomMetadataChanged") {
          roomState.metadataListeners.delete(listener);
        }
      },
    }),
    useTracks: () => [
      {
        participant: { identity: "debater-id" },
        publication: {
          track: { mediaStreamTrack: { label: "Test Camera" } },
        },
      },
    ],
  };
});

import Debate, {
  clientAction,
  DebateExperience,
  Reactions,
  RoundCountdown,
  TurnTimer,
  useSpeakingTurn,
} from "./debate";
import { recalledRoom, rememberRoom, roomPreferences } from "../room-session";

function LocationProbe() {
  const location = useLocation();
  return <output>{location.pathname}</output>;
}

describe("DebateExperience", () => {
  it("redirects to the home page when joining a missing private lobby", async () => {
    joinRoom.mockRejectedValueOnce(
      new ApiError("Private lobby not found", 404),
    );
    const formData = new FormData();
    formData.set("intent", "spectator");
    const router = createMemoryRouter(
      [
        {
          path: "/debates/:topicId",
          action: (args) =>
            clientAction({
              ...args,
              serverAction: async () => {
                throw new Error("The server action should not be called.");
              },
            }),
          element: <LocationProbe />,
        },
        { path: "/", element: <LocationProbe /> },
      ],
      { initialEntries: ["/debates/dream-cheating"] },
    );
    render(<RouterProvider router={router} />);

    await router.navigate("/debates/dream-cheating", {
      formData,
      formMethod: "post",
    });
    expect(await screen.findByText("/")).toBeVisible();
  });

  it("returns home with a reason when a selected public side becomes unavailable", async () => {
    joinRoom.mockResolvedValueOnce({
      code: "SIDE_UNAVAILABLE",
      message:
        "That side was just taken. Choose another side or spectate instead.",
      sideIndex: 0,
      topicTitle: "Can you cheat in a dream?",
    });
    const router = createMemoryRouter(
      [
        {
          path: "/debates/:topicId",
          action: (args) =>
            clientAction({
              ...args,
              serverAction: async () => {
                throw new Error("The server action should not be called.");
              },
            }),
          element: <LocationProbe />,
        },
        { path: "/", element: <LocationProbe /> },
      ],
      { initialEntries: ["/"] },
    );
    render(<RouterProvider router={router} />);
    const formData = new FormData();
    formData.set("intent", "debater");
    formData.set("displayName", "Late guest");
    formData.set("sideIndex", "0");
    await router.navigate("/debates/dream-cheating", {
      formData,
      formMethod: "post",
    });
    expect(await screen.findByText("/")).toBeVisible();
    expect(router.state.location.search).toContain("lobbyError=");
    expect(
      new URLSearchParams(router.state.location.search).get("lobbyError"),
    ).toBe(
      "That side was just taken. Choose another side or spectate instead.",
    );
  });

  it("connects spectators without publishing media and lets them vote and chat", async () => {
    setAttributes.mockResolvedValue();
    setName.mockResolvedValue();
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
      displayName: "Test spectator",
      role: "spectator",
      sideIndex: null,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "spectator-token",
    };

    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );

    const room = screen.getByTestId("livekit-room");
    const inviteButton = screen.getByRole("button", { name: "Invite people" });
    const reportButton = screen.getByRole("button", {
      name: "Report lobby: Can you cheat in a dream?",
    });
    const settingsButton = screen.getByRole("button", {
      name: "Camera and microphone settings",
    });
    expect(reportButton).toHaveClass("size-12", "bg-secondary");
    expect(reportButton.querySelector("svg")).toHaveClass("size-5");
    expect(
      settingsButton.compareDocumentPosition(inviteButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      inviteButton.compareDocumentPosition(reportButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(reportButton);
    const reportDialog = screen.getByRole("dialog");
    expect(within(reportDialog).getByText("Select a reason")).toBeVisible();
    fireEvent.click(
      within(reportDialog).getByRole("button", { name: "Cancel" }),
    );

    const voteTab = screen.getByRole("tab", { name: "Vote" });
    const participantsTab = screen.getByRole("tab", {
      name: /Participants/,
    });
    expect(voteTab).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("region", { name: "Participants" })).toBeNull();
    fireEvent.keyDown(voteTab, { key: "ArrowRight" });
    expect(participantsTab).toHaveAttribute("aria-selected", "true");
    expect(participantsTab).toHaveFocus();
    const participantRoster = screen.getByRole("region", {
      name: "Participants",
    });
    expect(within(participantRoster).getByText("Test spectator")).toBeVisible();
    expect(participantRoster).toHaveTextContent("Debater guest");
    expect(
      screen.getByRole("heading", { name: "Debaters 1 of 2" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "Spectators 1" })).toBeVisible();
    expect(room).toHaveAttribute("data-audio", "false");
    expect(room).toHaveAttribute("data-video", "false");
    expect(screen.queryByText("Open position")).not.toBeInTheDocument();
    expect(screen.getByTestId("video-track")).toHaveStyle({
      transform: "scaleX(-1)",
    });
    const firstSide = screen
      .getByRole("heading", { name: "Yes: intention still matters" })
      .closest("article");
    expect(firstSide).not.toBeNull();
    expect(
      within(firstSide!)
        .getByText("Debater guest")
        .closest('[data-slot="badge"]'),
    ).toHaveClass("bg-emerald-50/80");
    expect(
      within(firstSide!).getByRole("button", {
        name: "Report user: Debater guest",
      }),
    ).toBeInTheDocument();
    expect(within(firstSide!).getByTestId("video-track")).toBeVisible();
    fireEvent.click(voteTab);
    expect(screen.getByText(/Hello room/)).toBeVisible();
    const reportChatUser = screen.getByRole("button", {
      name: "Report user: Another guest",
    });
    expect(reportChatUser).toHaveClass("opacity-0");
    expect(reportChatUser).toHaveClass("group-hover/message:opacity-100");
    fireEvent.click(reportChatUser);
    const userReportDialog = screen.getByRole("dialog");
    expect(
      within(userReportDialog).getByRole("heading", { name: "Report user" }),
    ).toBeVisible();
    for (const reason of [
      "Hate speech",
      "Harassment",
      "Inappropriate username",
      "Spam",
      "Cheating",
      "Griefing or AFK",
      "Impersonation",
      "Other",
    ]) {
      expect(
        within(userReportDialog).getByRole("radio", { name: reason }),
      ).toBeInTheDocument();
    }
    fireEvent.click(
      within(userReportDialog).getByRole("radio", { name: "Other" }),
    );
    fireEvent.change(
      within(userReportDialog).getByRole("textbox", {
        name: "Additional details (optional)",
      }),
      { target: { value: "Please review this account." } },
    );
    fireEvent.click(
      within(userReportDialog).getByRole("button", { name: "Submit report" }),
    );
    expect(
      await within(userReportDialog).findByText(
        "Thank you, your report has been submitted.",
      ),
    ).toBeVisible();
    fireEvent.click(
      within(userReportDialog).getByRole("button", { name: "Done" }),
    );
    expect(screen.getByText("New Messages")).toBeInTheDocument();
    const messageTime = document.querySelector("time");
    expect(messageTime).toHaveAttribute("datetime", new Date(1).toISOString());
    expect(messageTime).toHaveTextContent(
      new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }).format(new Date(1)),
    );
    await act(async () => {});
    expect(
      screen.queryByRole("button", { name: /Yes: intention still matters.*1/ }),
    ).toBeNull();
    await broadcastPhase("VOTING");
    const sidesFilled = screen.getByText("Sides filled").closest("div");
    const spectatorCount = screen.getByText("Spectators").closest("div");
    expect(within(sidesFilled!).getByText("1 of 2")).toBeVisible();
    expect(within(spectatorCount!).getByText("1")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: /Yes: intention still matters.*1/,
      }),
    ).toBePressed();
    expect(
      screen.getByRole("button", {
        name: /Yes: intention still matters.*1/,
      }),
    ).toHaveStyle({ flexGrow: "2" });
    expect(
      screen.getByRole("button", { name: /No: dreams are involuntary.*0/ }),
    ).toHaveStyle({ flexGrow: "1" });

    fireEvent.click(
      screen.getByRole("button", {
        name: /Yes: intention still matters.*1/,
      }),
    );
    await waitFor(() =>
      expect(submitVoteRequest).toHaveBeenCalledWith(join.topicId, {
        lobbyId: join.lobbyId,
        token: join.token,
        roundId: "11111111-1111-4111-8111-111111111111",
        choice: null,
      }),
    );
    setAttributes.mockClear();

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /No: dreams are involuntary.*0/ }),
      ).toBeEnabled(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /No: dreams are involuntary.*0/ }),
    );
    await waitFor(() =>
      expect(submitVoteRequest).toHaveBeenCalledWith(join.topicId, {
        lobbyId: join.lobbyId,
        token: join.token,
        roundId: "11111111-1111-4111-8111-111111111111",
        choice: "1",
      }),
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
      target: { value: "  Hello back  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() =>
      expect(sendChat).toHaveBeenCalledWith({
        lobbyId: "dream-cheating",
        message: "Hello back",
        token: "spectator-token",
        topicId: "dream-cheating",
      }),
    );
    const ownMessage = await screen.findByText("Hello back");
    expect(ownMessage.closest('[data-slot="message"]')).toHaveAttribute(
      "data-align",
      "end",
    );
    expect(ownMessage.closest('[data-slot="bubble"]')).toHaveAttribute(
      "data-variant",
      "default",
    );
  });

  it("shows moderation errors only to the sender and keeps their draft", async () => {
    sendChat.mockRejectedValueOnce(
      new ApiError(
        "That message contains language that is not allowed. Please revise it.",
        400,
      ),
    );
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "spectator-id",
      displayName: "Test spectator",
      role: "spectator",
      sideIndex: null,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "spectator-token",
    };
    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    const input = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(input, { target: { value: "blocked draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(
      await screen.findByText(
        "That message contains language that is not allowed. Please revise it.",
      ),
    ).toBeVisible();
    expect(input).toHaveValue("blocked draft");
  });

  it("preserves an older reading position and exposes a New Messages action", async () => {
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "spectator-id",
      displayName: "Test spectator",
      role: "spectator",
      sideIndex: null,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "spectator-token",
    };
    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    await screen.findByText("Hello room");
    const viewport = screen.getByRole("region", { name: "Messages" });
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, value: 300 },
      scrollTo: {
        configurable: true,
        value: ({ top }: { top: number }) => {
          viewport.scrollTop = top;
        },
      },
    });
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 0, 100);
    const firstMessage = document.querySelector<HTMLElement>(
      '[data-message-id="5b122360-7845-40fb-8d01-782daefc7337"]',
    );
    expect(firstMessage).not.toBeNull();
    firstMessage!.getBoundingClientRect = () => new DOMRect(0, 250, 0, 50);

    fireEvent.wheel(viewport);
    viewport.scrollTop = 0;
    fireEvent.scroll(viewport);
    const indicator = screen.getByText("New Messages").closest("button");
    expect(indicator).not.toBeNull();
    await waitFor(() =>
      expect(indicator).toHaveAttribute("data-active", "true"),
    );

    act(() => {
      roomState.chatCallback?.(
        encodedChatMessage({
          id: "a42c79fa-07b1-4e50-b320-05526f8a0186",
          message: "A newer message",
        }),
      );
    });
    expect(await screen.findByText("A newer message")).toBeVisible();
    expect(viewport.scrollTop).toBe(0);
    fireEvent.click(indicator!);
    expect(viewport.scrollTop).toBe(200);
  });

  it("follows new messages while the reader is already at the bottom", async () => {
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "spectator-id",
      displayName: "Test spectator",
      role: "spectator",
      sideIndex: null,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "spectator-token",
    };
    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    await screen.findByText("Hello room");
    const viewport = screen.getByRole("region", { name: "Messages" });
    let scrollHeight = 300;
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      scrollTo: {
        configurable: true,
        value: ({ top }: { top: number }) => {
          viewport.scrollTop = top;
        },
      },
    });
    viewport.scrollTop = 200;
    fireEvent.scroll(viewport);
    scrollHeight = 400;
    act(() => {
      roomState.chatCallback?.(
        encodedChatMessage({
          id: "340e81fa-c8b5-4275-876f-39130d5eaff5",
          message: "Follow this message",
        }),
      );
    });
    await screen.findByText("Follow this message");
    await waitFor(() => expect(viewport.scrollTop).toBe(300));
  });

  it("asks a spectator for a name before chat and restores their name and vote", async () => {
    setName.mockResolvedValue();
    setAttributes.mockResolvedValue();
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "spectator-id",
      displayName: "Spectator",
      role: "spectator",
      sideIndex: null,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "spectator-token",
    };
    const view = render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("textbox", { name: "Display name" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Ada" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(setName).toHaveBeenCalledWith("Ada"));
    expect(sendChat).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
      target: { value: "Hello" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(sendChat).toHaveBeenCalledWith({
        lobbyId: "dream-cheating",
        message: "Hello",
        token: "spectator-token",
        topicId: "dream-cheating",
      }),
    );
    await broadcastPhase("VOTING");
    fireEvent.click(
      screen.getByRole("button", {
        name: /No: dreams are involuntary.*0/,
      }),
    );
    await waitFor(() =>
      expect(roomPreferences(join.topicId)).toEqual({
        displayName: "Ada",
      }),
    );
    view.unmount();
    setName.mockClear();
    setAttributes.mockClear();
    render(
      <MemoryRouter>
        <DebateExperience
          join={{ ...join, state: "VOTING", voteEligible: true }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
    await waitFor(() => expect(setName).toHaveBeenCalledWith("Ada"));
    expect(setAttributes).not.toHaveBeenCalled();
  });

  it("does not let a debater vote or send chat messages", async () => {
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
      displayName: "Test debater",
      role: "debater",
      sideIndex: 0,
      isCreator: true,
      hostIdentity: "debater-id",
      joinCode: "ABCD23",
      livekitUrl: "ws://localhost:7880",
      token: "debater-token",
    };

    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );

    const room = screen.getByTestId("livekit-room");
    expect(room).toHaveAttribute("data-video", "true");
    expect(room).toHaveAttribute("data-video-width", "1280");
    expect(room).toHaveAttribute("data-video-height", "720");
    fireEvent.click(screen.getByRole("tab", { name: /Participants/ }));
    expect(
      within(screen.getByRole("region", { name: "Participants" })).getByText(
        "Debater guest",
      ),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Vote" }));
    const readOnlyVote = screen.getByTitle("Only spectators can vote.");
    expect(readOnlyVote).toBeVisible();
    expect(
      screen.getByText(
        "Audience votes appear here as spectators choose the stronger argument.",
      ),
    ).toBeVisible();
    expect(await screen.findByText("1 spectator vote")).toBeVisible();
    expect(
      within(screen.getByTitle("Only spectators can vote."))
        .getByText("Yes: intention still matters")
        .closest("div"),
    ).toHaveStyle({ flexGrow: "2" });
    expect(
      screen.queryByRole("button", { name: /Yes: intention still matters/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Audience chat")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    expect(setAttributes).not.toHaveBeenCalled();
    expect(sendChat).not.toHaveBeenCalled();
  });

  it("keeps the private lobby code visible after copying it", async () => {
    const writeText = vi.fn<() => Promise<void>>().mockResolvedValue();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
      displayName: "Test debater",
      role: "debater",
      sideIndex: 0,
      isCreator: true,
      hostIdentity: "debater-id",
      joinCode: "ABCD23",
      livekitUrl: "ws://localhost:7880",
      token: "debater-token",
    };

    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
    const copyButton = screen.getByRole("button", {
      name: "Copy lobby code ABCD23",
    });
    expect(copyButton).toHaveTextContent("ABCD23");
    fireEvent.click(copyButton);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("ABCD23"));
    expect(copyButton).toHaveTextContent("Copied");
    expect(copyButton).toHaveTextContent("ABCD23");
  });

  it("returns to selection after leaving the lobby successfully", async () => {
    disconnectRoom.mockResolvedValue();
    leaveRoom.mockResolvedValue({ status: "ok" });
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
      displayName: "Test spectator",
      role: "spectator",
      sideIndex: null,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "spectator-token",
    };

    render(
      <MemoryRouter initialEntries={["/debates/dream-cheating"]}>
        <DebateExperience join={join} />
        <LocationProbe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Leave lobby" }));

    await waitFor(() => expect(screen.getByText("/")).toBeVisible());
    expect(recalledRoom("dream-cheating")).toBeUndefined();
    expect(leaveRoom).toHaveBeenCalledWith(
      join.topicId,
      join.lobbyId,
      join.token,
    );
    expect(disconnectRoom).toHaveBeenCalledOnce();
  });

  it("shows an error and permits retry when releasing a disconnected room fails", async () => {
    leaveRoom.mockRejectedValue(new Error("Leave request failed"));
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
      displayName: "Test spectator",
      role: "spectator",
      sideIndex: null,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "spectator-token",
    };

    render(
      <MemoryRouter initialEntries={["/debates/dream-cheating"]}>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Leave lobby" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Leave request failed",
    );
    expect(screen.getByTestId("livekit-room")).toHaveAttribute(
      "data-connect",
      "true",
    );
    expect(screen.getByRole("button", { name: "Leave lobby" })).toBeEnabled();
    expect(disconnectRoom).toHaveBeenCalledOnce();
  });

  it("disconnects a debater whose camera or microphone cannot start", async () => {
    disconnectRoom.mockResolvedValue();
    leaveRoom.mockResolvedValue({ left: true });
    const join: JoinResult = {
      lobbyId: "dream-cheating",
      state: "WAITING",
      topicId: "dream-cheating",
      topicTitle: "Can you cheat in a dream?",
      sides: ["Yes: intention still matters", "No: dreams are involuntary"],
      participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
      displayName: "Test debater",
      role: "debater",
      sideIndex: 0,
      isCreator: false,
      hostIdentity: null,
      livekitUrl: "ws://localhost:7880",
      token: "debater-token",
    };

    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Simulate media failure" }),
    );

    await waitFor(() => expect(disconnectRoom).toHaveBeenCalledOnce());
    expect(leaveRoom).toHaveBeenCalledWith(
      join.topicId,
      join.lobbyId,
      join.token,
    );
    expect(recalledRoom(join.topicId)?.token).toBe(join.token);
    expect(screen.getByTestId("livekit-room")).toHaveAttribute(
      "data-connect",
      "false",
    );
  });
});

describe("Round countdown", () => {
  it("counts down from the server deadline, catches up after delays, and stops at zero", () => {
    vi.useFakeTimers();
    const now = new Date("2026-10-29T12:00:00Z");
    vi.setSystemTime(now);
    const view = render(
      <RoundCountdown endsAt={new Date(now.getTime() + 65000).toISOString()} />,
    );
    expect(
      screen.getByRole("timer", { name: "Round time remaining" }),
    ).toHaveTextContent("1:05");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("timer")).toHaveTextContent("1:04");
    act(() => {
      vi.setSystemTime(new Date(now.getTime() + 63000));
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("timer")).toHaveTextContent("0:01");
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByRole("timer")).toHaveTextContent("0:00");
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Participant roster", () => {
  const spectatorJoin: JoinResult = {
    lobbyId: "dream-cheating",
    state: "WAITING",
    topicId: "dream-cheating",
    topicTitle: "Can you cheat in a dream?",
    sides: ["Yes: intention still matters", "No: dreams are involuntary"],
    participantIdentity: "spectator-id",
    displayName: "Spectator",
    role: "spectator",
    sideIndex: null,
    isCreator: false,
    hostIdentity: null,
    livekitUrl: "ws://localhost:7880",
    token: "spectator-token",
  };
  const debaterJoin: JoinResult = {
    ...spectatorJoin,
    participantIdentity: "new-debater-id",
    displayName: "Test spectator",
    role: "debater",
    sideIndex: 1,
    token: "debater-token",
  };

  it("connects immediately and keeps round settings in a stable dialog", async () => {
    const creator = {
      ...spectatorJoin,
      isCreator: true,
      hostIdentity: spectatorJoin.participantIdentity,
    };
    roomState.participants = [
      ...defaultParticipants,
      {
        attributes: { "debate.side": "1" },
        identity: "second-debater",
        name: "Second",
        permissions: { canPublish: true },
      },
    ];
    getParticipants.mockResolvedValue({
      hostIdentity: creator.participantIdentity,
      state: "WAITING",
      roundId: null,
      participants: [],
      readiness: readyRoster(),
    });
    startDebateRequest.mockResolvedValue({ state: "DEBATE_IN_PROGRESS" });
    render(
      <MemoryRouter>
        <DebateExperience join={creator} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("livekit-room")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Round settings" }));
    fireEvent.change(screen.getByLabelText("End round by", { exact: true }), {
      target: { value: "timer" },
    });
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Round duration in minutes" }),
      { target: { value: "10" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("livekit-room")).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Start debate" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start debate" }));
    await waitFor(() =>
      expect(startDebateRequest).toHaveBeenCalledWith(creator.topicId, {
        lobbyId: creator.lobbyId,
        token: creator.token,
        durationSeconds: 600,
        roundId: null,
        turnSeconds: 60,
      }),
    );
  });

  it("ends a manual round once and shows submission feedback", async () => {
    const creator = {
      ...spectatorJoin,
      state: "DEBATE_IN_PROGRESS" as const,
      hostIdentity: spectatorJoin.participantIdentity,
    };
    getParticipants.mockResolvedValue({
      hostIdentity: creator.hostIdentity,
      state: creator.state,
      roundId: "00000000-0000-4000-8000-000000000008",
      roundEndsAt: null,
      participants: [],
    });
    let finish!: (value: { state: "VOTING" }) => void;
    endRoundRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <MemoryRouter>
        <DebateExperience join={creator} />
      </MemoryRouter>,
    );
    const button = await screen.findByRole("button", { name: "End round" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(
      screen.getByRole("button", { name: "Ending round…" }),
    ).toBeDisabled();
    expect(endRoundRequest).toHaveBeenCalledWith(creator.topicId, {
      lobbyId: creator.lobbyId,
      token: creator.token,
      roundId: "00000000-0000-4000-8000-000000000008",
    });
    await act(async () => {
      finish({ state: "VOTING" });
    });
    expect(screen.getByText("Audience voting is open")).toBeVisible();
    expect(screen.queryByRole("button", { name: "End round" })).toBeNull();
  });

  it.each([true, false])(
    "hides manual ending for timed rounds and non-creators (%s)",
    async (timed) => {
      getParticipants.mockResolvedValue({
        hostIdentity: timed ? spectatorJoin.participantIdentity : "other-host",
        state: "DEBATE_IN_PROGRESS",
        roundEndsAt: timed ? new Date(Date.now() + 60000).toISOString() : null,
        participants: [],
      });
      render(
        <MemoryRouter>
          <DebateExperience
            join={{ ...spectatorJoin, state: "DEBATE_IN_PROGRESS" }}
          />
        </MemoryRouter>,
      );
      await waitFor(() => expect(getParticipants).toHaveBeenCalled());
      expect(screen.queryByRole("button", { name: "End round" })).toBeNull();
    },
  );

  it("shows the waiting message beside the topic only while the lobby is waiting", () => {
    const { unmount } = render(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("region", { name: "Lobby readiness" }),
    ).toBeVisible();

    unmount();
    render(
      <MemoryRouter>
        <DebateExperience
          join={{ ...spectatorJoin, state: "DEBATE_IN_PROGRESS" }}
        />
      </MemoryRouter>,
    );

    expect(
      screen.queryByRole("region", { name: "Lobby readiness" }),
    ).not.toBeInTheDocument();
  });

  it("shows the creator's start button after round setup and enables it only when ready", async () => {
    const creator: JoinResult = {
      ...spectatorJoin,
      lobbyId: "private-lobby",
      participantIdentity: "creator-id",
      displayName: "Creator",
      role: "debater",
      sideIndex: 0,
      isCreator: true,
      hostIdentity: "creator-id",
    };
    roomState.participants = [
      {
        attributes: { "debate.side": "0" },
        identity: creator.participantIdentity,
        isLocal: true,
        name: creator.displayName,
        permissions: { canPublish: true },
      },
      {
        attributes: { "debate.side": "1" },
        identity: "other-debater",
        name: "Other debater",
        permissions: { canPublish: true },
      },
    ];
    startDebateRequest.mockImplementation(async () => {
      getParticipants.mockResolvedValue({
        hostIdentity: creator.participantIdentity,
        state: "DEBATE_IN_PROGRESS",
        roundId: "00000000-0000-4000-8000-000000000008",
        participants: [],
      });
      return { state: "DEBATE_IN_PROGRESS" };
    });
    getParticipants.mockResolvedValue({
      hostIdentity: creator.participantIdentity,
      state: "WAITING",
      roundId: null,
      participants: [],
      readiness: readyRoster(),
    });
    const view = render(
      <MemoryRouter>
        <DebateExperience join={creator} />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "Start debate" })).toBeDisabled();
    roomState.participants = [
      ...roomState.participants,
      {
        attributes: {},
        identity: "viewer",
        name: "Viewer",
        permissions: { canPublish: false },
      },
    ];
    view.rerender(
      <MemoryRouter>
        <DebateExperience join={creator} />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Start debate" }),
      ).toBeEnabled(),
    );
    expect(
      screen.getByRole("region", { name: "Lobby readiness" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Start debate" }));
    expect(await screen.findByText("Debate in progress ...")).toBeVisible();
    expect(startDebateRequest).toHaveBeenCalledWith(creator.topicId, {
      roundId: null,
      lobbyId: creator.lobbyId,
      token: creator.token,
      turnSeconds: 60,
    });
  });

  it("updates every participant's lobby status from room metadata", async () => {
    render(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole("region", { name: "Lobby readiness" }),
    ).toBeVisible();

    await broadcastPhase("DEBATE_IN_PROGRESS");

    expect(screen.getByText("Debate in progress ...")).toBeVisible();
    expect(
      screen.queryByRole("region", { name: "Lobby readiness" }),
    ).not.toBeInTheDocument();
  });

  it("moves connected participants to voting and ignores duplicate phase events", async () => {
    getParticipants.mockResolvedValue({
      hostIdentity: null,
      state: "DEBATE_IN_PROGRESS",
      participants: [],
    });
    render(
      <MemoryRouter>
        <DebateExperience
          join={{ ...spectatorJoin, state: "DEBATE_IN_PROGRESS" }}
        />
        <DebateExperience
          join={{ ...debaterJoin, state: "DEBATE_IN_PROGRESS" }}
        />
      </MemoryRouter>,
    );
    await waitFor(() => expect(getParticipants).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText("Debate in progress ...")).toHaveLength(2);
    const attributeWrites = setAttributes.mock.calls.length;
    for (let delivery = 0; delivery < 2; delivery++) {
      await broadcastPhase("VOTING");
      expect(screen.getAllByText("Audience voting is open")).toHaveLength(2);
      expect(
        screen.queryByText("Debate in progress ..."),
      ).not.toBeInTheDocument();
    }
    expect(setAttributes).toHaveBeenCalledTimes(attributeWrites);
  });

  it("shows an accessible voting indicator but no voting controls for late spectators", () => {
    render(
      <MemoryRouter>
        <DebateExperience
          join={{ ...spectatorJoin, state: "VOTING", voteEligible: false }}
        />
      </MemoryRouter>,
    );
    const votingStatus = screen
      .getAllByRole("status")
      .find((status) => status.textContent?.includes("Voting is in progress"));
    expect(votingStatus).toBeDefined();
    expect(votingStatus).toHaveAttribute("aria-live", "polite");
    expect(
      screen.queryByRole("button", { name: /Yes: intention still matters/ }),
    ).toBeNull();
    expect(
      screen.getByTitle("You are not eligible to vote this round."),
    ).toBeVisible();
  });

  it("disables votes at the deadline even while the phase is still VOTING", async () => {
    vi.useFakeTimers();
    const endsAt = new Date(Date.now() + 30_000).toISOString();
    getParticipants.mockResolvedValue({
      state: "VOTING",
      hostIdentity: null,
      participants: [],
      roundId: "11111111-1111-4111-8111-111111111111",
      votingEndsAt: endsAt,
      voteCounts: [1, 0],
      selectedVote: "0",
    });
    render(
      <MemoryRouter>
        <DebateExperience
          join={{ ...spectatorJoin, state: "VOTING", voteEligible: true }}
        />
      </MemoryRouter>,
    );
    await act(async () => {});
    const choice = screen.getByRole("button", {
      name: /No: dreams are involuntary/,
    });
    expect(choice).toBeEnabled();
    expect(
      screen.getByRole("timer", { name: "Voting time remaining" }),
    ).toHaveTextContent("0:30");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(
      screen.getByRole("timer", { name: "Voting time remaining" }),
    ).toHaveTextContent("0:20");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(screen.getAllByText("Voting is closed")).toHaveLength(2);
    expect(
      screen.queryByRole("timer", { name: "Voting time remaining" }),
    ).toBeNull();
    expect(choice).toBeDisabled();
    fireEvent.click(choice);
    expect(submitVoteRequest).not.toHaveBeenCalled();
    expect(screen.getByText("1 spectator vote")).toBeVisible();
  });

  it.each<{
    counts: [number, number];
    winningSide: 0 | 1 | null;
    outcome: string;
  }>([
    { counts: [2, 1], winningSide: 0, outcome: "Ada wins the round." },
    { counts: [0, 3], winningSide: 1, outcome: "Grace wins the round." },
    { counts: [2, 2], winningSide: null, outcome: "The round is a tie." },
    { counts: [0, 0], winningSide: null, outcome: "The round is a tie." },
  ])(
    "shows final named results to both clients for $counts",
    async ({ counts, winningSide, outcome }) => {
      const results: RoundResults = {
        debaters: [
          { name: "Ada", votes: counts[0] },
          { name: "Grace", votes: counts[1] },
        ],
        winningSide,
      };
      getParticipants.mockResolvedValue({
        state: "ENDED",
        hostIdentity: null,
        participants: [],
        roundId: "11111111-1111-4111-8111-111111111111",
        votingEndsAt: new Date(0).toISOString(),
        voteCounts: counts,
        selectedVote: null,
        results,
      });
      render(
        <MemoryRouter>
          <DebateExperience join={{ ...spectatorJoin, state: "ENDED" }} />
          <DebateExperience join={{ ...debaterJoin, state: "ENDED" }} />
        </MemoryRouter>,
      );
      await act(async () => {});
      for (const region of screen.getAllByRole("region", {
        name: "Round results",
      })) {
        expect(within(region).getByText(outcome)).toBeVisible();
        expect(within(region).getByText("Ada")).toBeVisible();
        expect(within(region).getByText("Grace")).toBeVisible();
        expect(
          within(region)
            .getAllByRole("definition")
            .map((row) => row.textContent),
        ).toEqual(
          counts.map((count) => `${count} ${count === 1 ? "vote" : "votes"}`),
        );
      }
      expect(
        screen.getAllByRole("region", { name: "Round results" }),
      ).toHaveLength(2);
      expect(screen.getAllByText("Voting is closed")).toHaveLength(4);
      expect(screen.queryByText("Audience voting is open")).toBeNull();
      expect(
        screen.queryByRole("button", { name: /No: dreams are involuntary/ }),
      ).toBeNull();
      expect(submitVoteRequest).not.toHaveBeenCalled();
    },
  );

  it("keeps voting closed when the round transitions from VOTING to ENDED", async () => {
    getParticipants.mockResolvedValue({
      state: "VOTING",
      hostIdentity: null,
      participants: [],
      roundId: "11111111-1111-4111-8111-111111111111",
      votingEndsAt: new Date(0).toISOString(),
      voteCounts: [0, 0],
      selectedVote: null,
    });
    render(
      <MemoryRouter>
        <DebateExperience
          join={{ ...spectatorJoin, state: "VOTING", voteEligible: true }}
        />
      </MemoryRouter>,
    );
    await act(async () => {});
    expect(screen.getAllByText("Voting is closed")).toHaveLength(2);
    await broadcastPhase("ENDED");
    expect(screen.getAllByText("Voting is closed")).toHaveLength(2);
    expect(screen.queryByText("Voting opens when the round ends.")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /No: dreams are involuntary/ }),
    ).toBeNull();
  });

  it("uses the new round eligibility for a spectator who joined during the previous vote", async () => {
    getParticipants.mockResolvedValue({
      state: "VOTING",
      hostIdentity: null,
      participants: [],
      roundId: "11111111-1111-4111-8111-111111111111",
      votingEndsAt: new Date(Date.now() + 30000).toISOString(),
      voteCounts: [0, 0],
      selectedVote: null,
      voteEligible: true,
    });
    render(
      <MemoryRouter>
        <DebateExperience
          join={{ ...spectatorJoin, state: "ENDED", voteEligible: false }}
        />
      </MemoryRouter>,
    );
    await broadcastPhase("WAITING");
    expect(
      screen.getByRole("region", { name: "Lobby readiness" }),
    ).toBeVisible();
    await broadcastPhase("VOTING");
    const choice = screen.getByRole("button", {
      name: /No: dreams are involuntary/,
    });
    expect(choice).toBeEnabled();
    fireEvent.click(choice);
    await act(async () => {});
    expect(submitVoteRequest).toHaveBeenCalledTimes(1);
  });

  it.each(["accepted", "rejected", "network failure"])(
    "shows pending feedback then handles a vote that is %s",
    async (outcome) => {
      getParticipants.mockResolvedValue({
        state: "VOTING",
        hostIdentity: null,
        participants: [],
        roundId: "11111111-1111-4111-8111-111111111111",
        votingEndsAt: new Date(Date.now() + 30_000).toISOString(),
        voteCounts: [0, 0],
        selectedVote: null,
      });
      let resolve!: (
        value: Awaited<ReturnType<typeof import("../api").submitVote>>,
      ) => void;
      let reject!: (error: Error) => void;
      submitVoteRequest.mockImplementationOnce(
        () =>
          new Promise((accept, fail) => {
            resolve = accept;
            reject = fail;
          }),
      );
      render(
        <MemoryRouter>
          <DebateExperience
            join={{ ...spectatorJoin, state: "VOTING", voteEligible: true }}
          />
        </MemoryRouter>,
      );
      await act(async () => {});
      const choice = screen.getByRole("button", {
        name: /No: dreams are involuntary/,
      });
      fireEvent.click(choice);
      expect(screen.getByText("Submitting vote…")).toBeVisible();
      expect(choice).toBeDisabled();
      fireEvent.click(choice);
      expect(submitVoteRequest).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (outcome === "accepted")
          resolve({
            roundId: "11111111-1111-4111-8111-111111111111",
            votingEndsAt: new Date(Date.now() + 30_000).toISOString(),
            voteCounts: [0, 1],
            selectedVote: "1",
          });
        else
          reject(
            outcome === "rejected"
              ? new ApiError("Voting is closed", 409)
              : new TypeError("Failed to fetch"),
          );
      });
      expect(screen.queryByText("Your vote was received.") !== null).toBe(
        outcome === "accepted",
      );
      expect(
        screen.queryByText("Your vote could not be recorded.") !== null,
      ).toBe(outcome !== "accepted");
    },
  );

  it("loads the current voting phase after reconnecting with stale debate state", async () => {
    const join = { ...spectatorJoin, state: "DEBATE_IN_PROGRESS" as const };
    getParticipants.mockResolvedValue({
      hostIdentity: null,
      state: "DEBATE_IN_PROGRESS",
      participants: [],
    });
    const view = render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(getParticipants).toHaveBeenCalledTimes(1));
    roomState.connection = "reconnecting";
    view.rerender(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    expect(getParticipants).toHaveBeenCalledTimes(1);
    getParticipants.mockResolvedValue({
      hostIdentity: null,
      state: "VOTING",
      participants: [],
    });
    roomState.connection = "connected";
    view.rerender(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Audience voting is open")).toBeVisible();
    expect(
      screen.queryByText("Debate in progress ..."),
    ).not.toBeInTheDocument();
  });

  it("shows the public start button to the current host and waiting text to other participants", () => {
    const publicHost: JoinResult = {
      ...spectatorJoin,
      participantIdentity: "public-host",
      hostIdentity: "public-host",
      isCreator: true,
    };
    const { unmount } = render(
      <MemoryRouter>
        <DebateExperience join={publicHost} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "Start debate" })).toBeDisabled();

    unmount();
    const guest: JoinResult = {
      ...spectatorJoin,
      hostIdentity: "public-host",
    };
    render(
      <MemoryRouter>
        <DebateExperience join={guest} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "Start debate" })).toBeNull();
    expect(
      screen.getByRole("region", { name: "Lobby readiness" }),
    ).toBeVisible();
  });

  function roster() {
    if (!screen.queryByRole("region", { name: "Participants" })) {
      fireEvent.click(screen.getByRole("tab", { name: /Participants/ }));
    }
    const participants = screen.getByRole("region", { name: "Participants" });
    return {
      debaters: within(participants).getByRole("region", {
        name: /^Debaters/,
      }),
      spectators: within(participants).getByRole("region", {
        name: /^Spectators/,
      }),
    };
  }

  it("restores the creator's code and current host role after a page reload", () => {
    const restored: JoinResult = {
      ...debaterJoin,
      participantIdentity: "1f0c6b57-bfed-4768-9b30-419d326f90fa",
      isCreator: true,
      hostIdentity: "1f0c6b57-bfed-4768-9b30-419d326f90fa",
      joinCode: "ABCD2345",
    };
    roomState.participants = [
      {
        ...defaultParticipants[0]!,
        identity: restored.participantIdentity,
        isLocal: true,
      },
    ];
    rememberRoom(restored);
    const router = createMemoryRouter(
      [{ path: "/debates/:topicId", element: <Debate /> }],
      { initialEntries: ["/debates/dream-cheating"] },
    );
    render(<RouterProvider router={router} />);
    fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
    expect(
      screen.getByRole("button", { name: "Copy lobby code ABCD2345" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(within(roster().debaters).getByText("Host")).toBeVisible();
    expect(screen.getByTestId("livekit-room")).toHaveAttribute(
      "data-token",
      "debater-token",
    );
  });

  it("shows a recoverable participant retrieval error without disabling the room", async () => {
    getParticipants.mockRejectedValueOnce(new Error("Unavailable"));
    render(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Participants could not be loaded",
    );
    expect(screen.getByRole("button", { name: "Leave lobby" })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "Display name" })).toBeEnabled();
    fireEvent.click(
      screen.getByRole("button", { name: "Retry participant list" }),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("shows a closed-lobby popup and returns home when its button is clicked", async () => {
    getParticipants.mockRejectedValueOnce(
      new ApiError("Private lobby not found", 404),
    );
    const router = createMemoryRouter(
      [
        {
          path: "/debates/:topicId",
          element: <DebateExperience join={spectatorJoin} />,
        },
        { path: "/", element: <LocationProbe /> },
      ],
      { initialEntries: ["/debates/dream-cheating"] },
    );
    render(<RouterProvider router={router} />);

    expect(
      await screen.findByRole("heading", { name: "The lobby was closed" }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe("/debates/dream-cheating");
    expect(recalledRoom("dream-cheating")).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Go to home" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(await screen.findByText("/")).toBeVisible();
  });

  it("preserves the closure explanation when the creator discovers a removed lobby", async () => {
    getParticipants.mockRejectedValue(
      new ApiError("Private lobby not found", 404),
    );
    const router = createMemoryRouter(
      [
        {
          path: "/debates/:topicId",
          element: (
            <DebateExperience
              join={{
                ...spectatorJoin,
                isCreator: true,
                lobbyName: "Our lobby",
              }}
            />
          ),
        },
        { path: "/", element: <LocationProbe /> },
      ],
      { initialEntries: ["/debates/dream-cheating"] },
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(router.state.location.state).toEqual({ lobbyClosed: true });
  });

  it("keeps closure navigation state after restoring a room from tab storage", async () => {
    rememberRoom({
      ...spectatorJoin,
      participantIdentity: "c0000000-0000-4000-8000-000000000010",
    });
    let releaseHome!: () => void;
    const homeReady = new Promise<void>((resolve) => {
      releaseHome = resolve;
    });
    const router = createMemoryRouter(
      [
        { path: "/debates/:topicId", element: <Debate /> },
        {
          path: "/",
          loader: async () => {
            await homeReady;
            return null;
          },
          element: <LocationProbe />,
        },
      ],
      { initialEntries: ["/debates/dream-cheating"] },
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(roomState.lobbyCallback).toBeDefined());
    act(() =>
      roomState.lobbyCallback?.({
        payload: new TextEncoder().encode(
          JSON.stringify({ type: "lobby-closed" }),
        ),
      }),
    );
    await waitFor(() => expect(router.state.navigation.state).toBe("loading"));
    await act(async () => releaseHome());
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(router.state.location.state).toEqual({ lobbyClosed: true });
  });

  it("returns participants home when an admin closes their lobby", async () => {
    const router = createMemoryRouter(
      [
        {
          path: "/debates/:topicId",
          element: <DebateExperience join={spectatorJoin} />,
        },
        { path: "/", element: <LocationProbe /> },
      ],
      { initialEntries: ["/debates/dream-cheating"] },
    );
    render(<RouterProvider router={router} />);

    await waitFor(() => expect(roomState.lobbyCallback).toBeDefined());
    act(() => {
      roomState.lobbyCallback?.({
        payload: new TextEncoder().encode(
          JSON.stringify({ type: "lobby-closed" }),
        ),
      });
    });

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(await screen.findByText("/")).toBeVisible();
    expect(recalledRoom("dream-cheating")).toBeUndefined();
    expect(disconnectRoom).toHaveBeenCalled();
  });

  it("deduplicates joins and rebuilds membership after leaves and reconnects", async () => {
    roomState.participants = [...defaultParticipants, defaultParticipants[1]!];
    const view = render(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );
    expect(
      within(roster().debaters).getAllByRole("listitem")[0],
    ).toHaveTextContent("Debater guest");
    expect(
      screen.getByRole("heading", { name: "Debaters 1 of 2" }),
    ).toBeVisible();
    await waitFor(() => expect(getParticipants).toHaveBeenCalledTimes(1));
    roomState.connection = "reconnecting";
    roomState.participants = [defaultParticipants[0]!];
    view.rerender(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );
    expect(within(roster().debaters).queryByText("Debater guest")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Debaters 0 of 2" }),
    ).toBeVisible();
    roomState.connection = "connected";
    roomState.participants = [...defaultParticipants];
    view.rerender(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );
    expect(within(roster().debaters).getByText("Debater guest")).toBeVisible();
    await waitFor(() =>
      expect(getParticipants.mock.calls.length).toBeGreaterThanOrEqual(2),
    );
  });

  it("displays a sole participant and marks the host before LiveKit fills their identity", () => {
    roomState.participants = [
      {
        attributes: {},
        identity: "",
        isLocal: true,
        name: "",
        permissions: { canPublish: false },
      },
    ];
    render(
      <MemoryRouter>
        <DebateExperience
          join={{
            ...spectatorJoin,
            hostIdentity: spectatorJoin.participantIdentity,
            isCreator: true,
          }}
        />
      </MemoryRouter>,
    );
    const rows = within(roster().spectators).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("Spectator (you)Host");
  });

  it("groups debaters by position and spectators separately", () => {
    roomState.participants = [
      ...defaultParticipants,
      {
        attributes: {},
        identity: "another-spectator",
        name: "Spectator",
        permissions: { canPublish: false },
      },
    ];

    render(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );

    const { debaters, spectators } = roster();
    const debaterRows = within(debaters).getAllByRole("listitem");
    expect(debaterRows).toHaveLength(2);
    expect(debaterRows[0]).toHaveTextContent(
      "Debater guestYes: intention still matters",
    );
    expect(debaterRows[0]).toHaveClass("bg-emerald-50");
    expect(debaterRows[1]).toHaveTextContent("OpenNo: dreams are involuntary");
    expect(debaterRows[1]).toHaveClass("bg-red-50");
    expect(
      within(spectators)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["Test spectator (you)", "Spectator"]);
    expect(within(spectators).queryByText("Debater guest")).toBeNull();
    expect(screen.getByRole("heading", { name: "Spectators 2" })).toBeVisible();
  });

  it("labels the host in either group and puts a spectator host first", () => {
    roomState.participants = [
      ...defaultParticipants,
      {
        attributes: {},
        identity: "host-id",
        name: "Host guest",
        permissions: { canPublish: false },
      },
    ];
    const view = render(
      <MemoryRouter>
        <DebateExperience
          join={{ ...spectatorJoin, hostIdentity: "host-id" }}
        />
      </MemoryRouter>,
    );
    const rows = within(roster().spectators).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Host guestHost");
    expect(within(rows[0]!).getByText("Host")).toBeVisible();
    view.unmount();
    render(
      <MemoryRouter>
        <DebateExperience
          join={{
            ...spectatorJoin,
            hostIdentity:
              defaultParticipants.find(
                (participant) => participant.permissions?.canPublish,
              )?.identity ?? null,
          }}
        />
      </MemoryRouter>,
    );
    expect(within(roster().debaters).getByText("Host")).toBeVisible();
  });

  it("moves another participant between groups when their role changes", () => {
    const guest: MockParticipant = {
      attributes: {},
      identity: "guest-id",
      name: "Grace",
      permissions: { canPublish: false },
    };
    roomState.participants = [...defaultParticipants, guest];
    const view = render(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );
    expect(within(roster().spectators).getByText("Grace")).toBeVisible();

    roomState.participants = [
      ...defaultParticipants,
      {
        ...guest,
        attributes: { "debate.side": "1" },
        permissions: { canPublish: true },
      },
    ];
    view.rerender(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );

    const { debaters, spectators } = roster();
    expect(within(debaters).getAllByRole("listitem")[1]).toHaveTextContent(
      "GraceNo: dreams are involuntary",
    );
    expect(within(spectators).queryByText("Grace")).toBeNull();
    expect(
      within(spectators)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["Test spectator (you)"]);
    expect(
      screen.getByRole("heading", { name: "Debaters 2 of 2" }),
    ).toBeVisible();
  });

  it("identifies the viewer before LiveKit reports their details", () => {
    roomState.participants = [
      {
        attributes: {},
        identity: "",
        isLocal: true,
        name: "",
        permissions: { canPublish: false },
      },
    ];

    render(
      <MemoryRouter>
        <DebateExperience join={debaterJoin} />
      </MemoryRouter>,
    );

    const { debaters, spectators } = roster();
    expect(within(debaters).getAllByRole("listitem")[1]).toHaveTextContent(
      "Test spectator (you)No: dreams are involuntary",
    );
    expect(within(spectators).getByText("No spectators yet.")).toBeVisible();
  });

  it("lets a spectator take an open side through the backend", async () => {
    joinRoom.mockResolvedValue(debaterJoin);
    leaveRoom.mockResolvedValue({ status: "ok" });

    render(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );

    expect(
      within(roster().debaters).getAllByRole("button", { name: /^Debate/ }),
    ).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Debate: No: dreams are involuntary",
      }),
    );
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText("No: dreams are involuntary"),
    ).toBeVisible();
    const displayName = within(dialog).getByPlaceholderText("Display name");
    expect(displayName).toHaveValue("Test spectator");
    fireEvent.click(within(dialog).getByRole("button", { name: "Debate" }));

    await waitFor(() =>
      expect(screen.getByTestId("livekit-room")).toHaveAttribute(
        "data-token",
        "debater-token",
      ),
    );
    expect(screen.getByRole("tab", { name: /Participants/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(joinRoom).toHaveBeenCalledWith("dream-cheating", {
      displayName: "Test spectator",
      intent: "debater",
      lobbyId: "dream-cheating",
      previousToken: "spectator-token",
      sideIndex: 1,
    });
    expect(leaveRoom).toHaveBeenCalledWith(
      "dream-cheating",
      "dream-cheating",
      "spectator-token",
    );
    expect(screen.getByTestId("livekit-room")).toHaveAttribute(
      "data-video",
      "true",
    );
  });

  it("keeps a spectator in place with a clear message when the side is gone", async () => {
    joinRoom.mockResolvedValue({
      code: "SIDE_UNAVAILABLE",
      message:
        "That side was just taken. Choose another side or spectate instead.",
      sideIndex: 1,
      topicTitle: "Can you cheat in a dream?",
    });

    render(
      <MemoryRouter>
        <DebateExperience join={spectatorJoin} />
      </MemoryRouter>,
    );

    fireEvent.click(
      within(roster().debaters).getByRole("button", {
        name: "Debate: No: dreams are involuntary",
      }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Debate",
      }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That side was just taken. Choose another side or spectate instead.",
    );
    expect(screen.getByTestId("livekit-room")).toHaveAttribute(
      "data-token",
      "spectator-token",
    );
    expect(leaveRoom).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lets a debater give up their side to spectate", async () => {
    roomState.participants = [
      {
        attributes: { "debate.side": "1" },
        identity: "new-debater-id",
        name: "Test spectator",
        permissions: { canPublish: true },
      },
    ];
    joinRoom.mockResolvedValue({ ...spectatorJoin, token: "rejoined-token" });
    leaveRoom.mockResolvedValue({ status: "ok" });

    render(
      <MemoryRouter>
        <DebateExperience join={debaterJoin} />
      </MemoryRouter>,
    );

    await act(async () => {
      roomState.chatCallback?.({
        payload: new TextEncoder().encode(
          JSON.stringify({
            id: "f0000000-0000-4000-8000-000000000009",
            message: "Preserve chat through role changes",
            senderIdentity: "viewer",
            senderName: "Viewer",
            timestamp: 1,
          }),
        ),
      });
    });
    expect(
      within(roster().debaters).queryByRole("button", { name: /^Debate/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Spectate" }));

    await waitFor(() =>
      expect(screen.getByTestId("livekit-room")).toHaveAttribute(
        "data-token",
        "rejoined-token",
      ),
    );
    expect(
      screen.getByText("Preserve chat through role changes"),
    ).toBeVisible();
    expect(joinRoom).toHaveBeenCalledWith("dream-cheating", {
      intent: "spectator",
      lobbyId: "dream-cheating",
      previousToken: "debater-token",
    });
    expect(leaveRoom).toHaveBeenCalledWith(
      "dream-cheating",
      "dream-cheating",
      "debater-token",
    );
    expect(screen.getByTestId("livekit-room")).toHaveAttribute(
      "data-video",
      "false",
    );
  });

  it("keeps the host badge and avoids removing the preserved identity after switching", async () => {
    const privateJoin = {
      ...spectatorJoin,
      hostIdentity: spectatorJoin.participantIdentity,
      isCreator: true,
      joinCode: "ABCD2345",
    };
    joinRoom.mockResolvedValue({
      ...privateJoin,
      role: "debater",
      sideIndex: 1,
      token: "changed-token",
    });
    getParticipants.mockResolvedValue({
      hostIdentity: privateJoin.participantIdentity,
      state: "WAITING",
      participants: [],
    });
    render(
      <MemoryRouter>
        <DebateExperience join={privateJoin} />
      </MemoryRouter>,
    );
    fireEvent.click(
      within(roster().debaters).getByRole("button", {
        name: /Debate.*No: dreams are involuntary/,
      }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Debate",
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("livekit-room")).toHaveAttribute(
        "data-token",
        "changed-token",
      ),
    );
    expect(within(roster().debaters).getByText("Host")).toBeVisible();
    expect(leaveRoom).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
    expect(
      screen.getByRole("button", { name: "Copy lobby code ABCD2345" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
  });

  it("changes role inside a private lobby and keeps the creator's code", async () => {
    const privateJoin: JoinResult = {
      ...spectatorJoin,
      lobbyId: "private-lobby-id",
      isCreator: true,
      joinCode: "ABCD2345",
    };
    joinRoom.mockResolvedValue({
      ...debaterJoin,
      lobbyId: "private-lobby-id",
      isCreator: false,
    });
    leaveRoom.mockResolvedValue({ status: "ok" });

    render(
      <MemoryRouter>
        <DebateExperience join={privateJoin} />
      </MemoryRouter>,
    );

    fireEvent.click(
      within(roster().debaters).getByRole("button", {
        name: /Debate.*No: dreams are involuntary/,
      }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Debate",
      }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("livekit-room")).toHaveAttribute(
        "data-token",
        "debater-token",
      ),
    );
    expect(joinRoom).toHaveBeenCalledWith(
      "dream-cheating",
      expect.objectContaining({ lobbyId: "private-lobby-id" }),
    );
    expect(leaveRoom).toHaveBeenCalledWith(
      "dream-cheating",
      "private-lobby-id",
      "spectator-token",
    );
    fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
    expect(
      screen.getByRole("button", { name: "Copy lobby code ABCD2345" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
  });
});

describe("Debate media", () => {
  const debaterJoin: JoinResult = {
    lobbyId: "dream-cheating",
    state: "WAITING",
    topicId: "dream-cheating",
    topicTitle: "Can you cheat in a dream?",
    sides: ["Yes: intention still matters", "No: dreams are involuntary"],
    participantIdentity: "debater-id",
    displayName: "Debater guest",
    role: "debater",
    sideIndex: 0,
    isCreator: false,
    hostIdentity: null,
    livekitUrl: "ws://localhost:7880",
    token: "debater-token",
  };

  function firstTile() {
    return screen
      .getByRole("heading", { name: "Yes: intention still matters" })
      .closest("article")!;
  }

  it("shows Connecting… until the video plays, then the live video", () => {
    render(
      <MemoryRouter>
        <DebateExperience join={debaterJoin} />
      </MemoryRouter>,
    );
    const tile = within(firstTile());
    expect(tile.getByRole("status")).toHaveTextContent("Connecting…");
    fireEvent.playing(tile.getByTestId("video-track"));
    expect(tile.queryByText("Connecting…")).toBeNull();
    expect(tile.getByTestId("video-track")).toBeVisible();
  });

  it("says the camera has no picture instead of connecting forever", () => {
    vi.useFakeTimers();
    try {
      render(
        <MemoryRouter>
          <DebateExperience join={debaterJoin} />
        </MemoryRouter>,
      );
      const tile = within(firstTile());
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(tile.queryByText("Connecting…")).toBeNull();
      expect(tile.getByRole("status")).toHaveTextContent(
        "No picture from Test Camera.",
      );
      fireEvent.playing(tile.getByTestId("video-track"));
      expect(tile.queryByRole("status")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows Connecting… while the room has not connected yet", () => {
    roomState.connection = "connecting";
    render(
      <MemoryRouter>
        <DebateExperience join={debaterJoin} />
      </MemoryRouter>,
    );
    const tile = within(firstTile());
    expect(tile.getByText("Connecting…")).toBeVisible();
    expect(tile.queryByTestId("video-track")).toBeNull();
  });

  it("replaces a debater's video with their name and shows muted icons", () => {
    roomState.participants = [
      defaultParticipants[0]!,
      {
        ...defaultParticipants[1]!,
        publications: {
          camera: { isMuted: true },
          microphone: { isMuted: true },
        },
      },
    ];
    render(
      <MemoryRouter>
        <DebateExperience
          join={{
            ...debaterJoin,
            participantIdentity: "spectator-id",
            role: "spectator",
            sideIndex: null,
          }}
        />
      </MemoryRouter>,
    );
    const tile = within(firstTile());
    expect(tile.queryByTestId("video-track")).toBeNull();
    expect(tile.getAllByText("Debater guest")).toHaveLength(2);
    expect(tile.getAllByText("Camera off").length).toBeGreaterThan(0);
    expect(tile.getByText("Microphone muted")).toBeInTheDocument();
    // Spectators get no media controls.
    expect(tile.queryByRole("button", { name: /microphone/ })).toBeNull();
  });

  it("lets a debater mute their microphone and turn their camera off", async () => {
    render(
      <MemoryRouter>
        <DebateExperience join={debaterJoin} />
      </MemoryRouter>,
    );
    const tile = within(firstTile());
    const mic = tile.getByRole("button", { name: "Mute microphone" });
    expect(mic).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(mic);
    await waitFor(() =>
      expect(localMedia.setMicrophoneEnabled).toHaveBeenCalledWith(false),
    );
    fireEvent.click(tile.getByRole("button", { name: "Turn camera off" }));
    await waitFor(() =>
      expect(localMedia.setCameraEnabled).toHaveBeenCalledWith(
        false,
        expect.anything(),
      ),
    );
  });

  it("labels the controls to match muted state", () => {
    localMedia.microphone = false;
    localMedia.camera = false;
    render(
      <MemoryRouter>
        <DebateExperience join={debaterJoin} />
      </MemoryRouter>,
    );
    const tile = within(firstTile());
    expect(
      tile.getByRole("button", { name: "Unmute microphone" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(tile.getByRole("button", { name: "Turn camera on" })).toBeVisible();
  });
});

describe("Camera and microphone preview", () => {
  const join: JoinResult = {
    lobbyId: "dream-cheating",
    state: "WAITING",
    topicId: "dream-cheating",
    topicTitle: "Can you cheat in a dream?",
    sides: ["Yes: intention still matters", "No: dreams are involuntary"],
    participantIdentity: "spectator-id",
    displayName: "Spectator",
    role: "spectator",
    sideIndex: null,
    isCreator: false,
    hostIdentity: null,
    livekitUrl: "ws://localhost:7880",
    token: "spectator-token",
  };
  const getUserMedia =
    vi.fn<(constraints: MediaStreamConstraints) => Promise<unknown>>();
  const stopTrack = vi.fn<() => void>();
  const stream = {
    getAudioTracks: () => [],
    getTracks: () => [{ stop: stopTrack }],
  };

  beforeEach(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
  });

  it("requests access, shows a live preview, and stops it on close", async () => {
    getUserMedia.mockResolvedValue(stream);
    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Camera and microphone settings" }),
    );
    expect(getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({ audio: true, video: expect.anything() }),
    );
    expect(await screen.findByLabelText("Your camera preview")).toBeVisible();
    expect(
      screen.getByRole("meter", { name: "Microphone level" }),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
    expect(stopTrack).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByLabelText("Your camera preview")).toBeNull(),
    );
  });

  it("explains blocked access and retries when asked", async () => {
    getUserMedia.mockRejectedValueOnce(
      new DOMException("Permission denied", "NotAllowedError"),
    );
    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Camera and microphone settings" }),
    );
    expect(
      await screen.findByText("Camera and microphone access was blocked"),
    ).toBeVisible();
    expect(
      screen.getByText(/Set Camera and Microphone to Allow/),
    ).toBeVisible();

    getUserMedia.mockResolvedValueOnce(stream);
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(await screen.findByLabelText("Your camera preview")).toBeVisible();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it("is only offered while the lobby is waiting", () => {
    render(
      <MemoryRouter>
        <DebateExperience join={{ ...join, state: "DEBATE_IN_PROGRESS" }} />
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole("button", { name: "Camera and microphone settings" }),
    ).toBeNull();
  });
});

describe("Participant roles", () => {
  it("labels the separate debater and spectator rosters", () => {
    render(
      <MemoryRouter>
        <DebateExperience
          join={{
            lobbyId: "dream-cheating",
            state: "WAITING",
            topicId: "dream-cheating",
            topicTitle: "Can you cheat in a dream?",
            sides: [
              "Yes: intention still matters",
              "No: dreams are involuntary",
            ],
            participantIdentity: "spectator-id",
            displayName: "Test spectator",
            role: "spectator",
            sideIndex: null,
            isCreator: false,
            hostIdentity: null,
            livekitUrl: "ws://localhost:7880",
            token: "spectator-token",
          }}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("tab", { name: /Participants/ }));
    const debaters = screen.getByRole("region", { name: /^Debaters/ });
    const spectators = screen.getByRole("region", { name: /^Spectators/ });
    expect(within(debaters).getByRole("heading")).toHaveTextContent("Debaters");
    expect(within(spectators).getByRole("heading")).toHaveTextContent(
      "Spectators",
    );
    expect(
      within(debaters).getByText("Debater guest").closest("li"),
    ).toHaveClass("bg-emerald-50");
    expect(
      within(spectators).getByText("Test spectator (you)").closest("li"),
    ).toHaveClass("bg-sky-50");
  });
});

describe("preparing the next round", () => {
  const roundId = "f0000000-0000-4000-8000-000000000001";
  const host = {
    lobbyId: "dream-cheating",
    topicId: "dream-cheating",
    topicTitle: "Can you cheat in a dream?",
    sides: ["Yes: intention still matters", "No: dreams are involuntary"] as [
      string,
      string,
    ],
    participantIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
    displayName: "Host",
    role: "spectator" as const,
    sideIndex: null,
    livekitUrl: "ws://localhost:7880",
    token: "host-token",
    state: "ENDED" as const,
    isCreator: true,
    hostIdentity: "7ffcd8af-4d5a-45d9-97cc-6db63b930b09",
    visibility: "private" as const,
    lobbyName: "Session lobby",
    joinCode: "ABC123",
  };
  const endedStatus = {
    hostIdentity: host.participantIdentity,
    state: "ENDED" as const,
    roundId,
    roundEndsAt: null,
    votingEndsAt: new Date(0).toISOString(),
    voteCounts: [0, 0] as [number, number],
    selectedVote: null,
    participants: [],
    results: {
      debaters: [
        { name: "Ada", votes: 0 },
        { name: "Grace", votes: 0 },
      ] as [{ name: string; votes: number }, { name: string; votes: number }],
      winningSide: null,
    },
  };
  const waitingStatus = {
    ...endedStatus,
    state: "WAITING" as const,
    votingEndsAt: null,
    results: null,
    voteEligible: false,
  };

  it("prepares once without reconnecting and retains chat, the code, roles, and timer settings", async () => {
    sessionStorage.setItem(
      `impromptu.room-prefs.${host.topicId}`,
      JSON.stringify({ endMode: "timer", durationMinutes: 10 }),
    );
    getParticipants.mockResolvedValue(endedStatus);
    let finish!: () => void;
    prepareNextRoundRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ state: "WAITING", roundId });
        }),
    );
    render(
      <MemoryRouter>
        <DebateExperience join={host} />
      </MemoryRouter>,
    );
    const room = screen.getByTestId("livekit-room");
    await act(async () => {
      roomState.chatCallback?.({
        payload: new TextEncoder().encode(
          JSON.stringify({
            id: "f0000000-0000-4000-8000-000000000002",
            message: "Keep this conversation",
            senderIdentity: "viewer",
            senderName: "Viewer",
            timestamp: 1,
          }),
        ),
      });
    });
    const prepare = await screen.findByRole("button", {
      name: "Next round",
    });
    fireEvent.click(prepare);
    fireEvent.click(prepare);
    expect(screen.getByRole("button", { name: "Preparing…" })).toBeDisabled();
    expect(prepareNextRoundRequest).toHaveBeenCalledTimes(1);
    expect(prepareNextRoundRequest).toHaveBeenCalledWith(host.topicId, {
      lobbyId: host.lobbyId,
      token: host.token,
      roundId,
    });
    getParticipants.mockResolvedValue(waitingStatus);
    await act(async () => finish());
    expect(screen.queryByRole("button", { name: "Next round" })).toBeNull();
    expect(screen.getByText("10 minute timer")).toBeVisible();
    expect(screen.getByTestId("livekit-room")).toBe(room);
    expect(screen.getByText("Keep this conversation")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Invite people" }));
    expect(
      screen.getByRole("button", { name: "Copy lobby code ABC123" }),
    ).toBeVisible();
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }),
    );
    expect(room).toHaveAttribute("data-token", host.token);
    expect(room).toHaveAttribute("data-connect", "true");
    expect(leaveRoom).not.toHaveBeenCalled();
    expect(joinRoom).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Round settings" }));
    expect(
      screen.getByRole("spinbutton", { name: "Round duration in minutes" }),
    ).toHaveValue(10);
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Round duration in minutes" }),
      { target: { value: "15" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByText("15 minute timer")).toBeVisible();
    expect(screen.getByTestId("livekit-room")).toBe(room);
    expect(screen.getByText("Keep this conversation")).toBeVisible();
    expect(
      JSON.parse(
        sessionStorage.getItem(`impromptu.room-prefs.${host.topicId}`)!,
      ),
    ).toMatchObject({ endMode: "timer", durationMinutes: 15 });
  });

  it("keeps retry available after a failed broadcast even when polling already shows waiting", async () => {
    getParticipants.mockResolvedValue(endedStatus);
    prepareNextRoundRequest.mockRejectedValueOnce(
      new ApiError("Retry preparation.", 503),
    );
    render(
      <MemoryRouter>
        <DebateExperience join={host} />
      </MemoryRouter>,
    );
    const prepare = await screen.findByRole("button", {
      name: "Next round",
    });
    await waitFor(() => expect(prepare).toBeEnabled());
    fireEvent.click(prepare);
    expect(await screen.findByText("Retry preparation.")).toBeVisible();
    getParticipants.mockResolvedValue(waitingStatus);
    await act(async () => {
      for (const listener of roomState.metadataListeners) listener("WAITING");
    });
    const retry = screen.getByRole("button", { name: "Retry next round" });
    prepareNextRoundRequest.mockResolvedValueOnce({
      state: "WAITING",
      roundId,
    });
    fireEvent.click(retry);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Retry next round" }),
      ).toBeNull(),
    );
    expect(prepareNextRoundRequest).toHaveBeenCalledTimes(2);
    expect(prepareNextRoundRequest.mock.calls[1]![1].roundId).toBe(roundId);
    expect(screen.queryByText("Retry preparation.")).toBeNull();
  });

  it("synchronizes connected participants and ignores stale phase broadcasts", async () => {
    getParticipants.mockResolvedValue(endedStatus);
    const participant = {
      ...host,
      isCreator: false,
      participantIdentity: "f0000000-0000-4000-8000-000000000003",
      token: "viewer-token",
      joinCode: undefined,
    };
    render(
      <MemoryRouter>
        <DebateExperience join={host} />
        <DebateExperience join={participant} />
      </MemoryRouter>,
    );
    const rooms = screen.getAllByTestId("livekit-room");
    expect(await screen.findByText("Waiting for next round.")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Next round" })).toHaveLength(
      1,
    );
    getParticipants.mockResolvedValue(waitingStatus);
    await act(async () => {
      for (const listener of roomState.metadataListeners) listener("WAITING");
    });
    expect(screen.getByRole("button", { name: "Start debate" })).toBeVisible();
    expect(
      screen.getAllByRole("region", { name: "Lobby readiness" })[0],
    ).toBeVisible();
    expect(screen.getAllByTestId("livekit-room")).toEqual(rooms);
    const activeStatus = {
      ...waitingStatus,
      state: "DEBATE_IN_PROGRESS" as const,
      roundId: "f0000000-0000-4000-8000-000000000004",
    };
    getParticipants.mockResolvedValue(activeStatus);
    await act(async () => {
      for (const listener of roomState.metadataListeners)
        listener("DEBATE_IN_PROGRESS");
    });
    await act(async () => {
      for (const listener of roomState.metadataListeners) listener("WAITING");
    });
    expect(screen.getAllByText("Debate in progress ...")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Start debate" })).toBeNull();
  });

  it("ignores a delayed end response after the host has prepared the next round", async () => {
    getParticipants.mockResolvedValue({
      ...endedStatus,
      state: "DEBATE_IN_PROGRESS",
      results: null,
      votingEndsAt: null,
    });
    let finish!: (value: { state: "VOTING" }) => void;
    endRoundRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <MemoryRouter>
        <DebateExperience join={{ ...host, state: "DEBATE_IN_PROGRESS" }} />
      </MemoryRouter>,
    );
    const endButton = await screen.findByRole("button", { name: "End round" });
    await waitFor(() => expect(endButton).toBeEnabled());
    fireEvent.click(endButton);
    getParticipants.mockResolvedValue(waitingStatus);
    await act(async () => {
      for (const listener of roomState.metadataListeners) listener("WAITING");
    });
    await act(async () => finish({ state: "VOTING" }));
    expect(screen.getByRole("button", { name: "Start debate" })).toBeVisible();
    expect(screen.queryByText("Audience voting is open")).toBeNull();
  });

  it("ignores a previous round's delayed vote response after returning to waiting", async () => {
    getParticipants.mockResolvedValue({
      ...endedStatus,
      state: "VOTING",
      results: null,
      votingEndsAt: new Date(Date.now() + 30000).toISOString(),
      voteEligible: true,
    });
    let finish!: (
      value: Awaited<ReturnType<typeof import("../api").submitVote>>,
    ) => void;
    submitVoteRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <MemoryRouter>
        <DebateExperience join={{ ...host, state: "VOTING" }} />
      </MemoryRouter>,
    );
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: /No: dreams are involuntary/ }),
    );
    expect(screen.getByText("Submitting vote…")).toBeVisible();
    getParticipants.mockResolvedValue(waitingStatus);
    await act(async () => {
      for (const listener of roomState.metadataListeners) listener("WAITING");
    });
    await act(async () =>
      finish({
        roundId,
        votingEndsAt: new Date(Date.now() + 30000).toISOString(),
        voteCounts: [0, 1],
        selectedVote: "1",
      }),
    );
    expect(screen.queryByText("Your vote was received.")).toBeNull();
    expect(screen.queryByText("Submitting vote…")).toBeNull();
    expect(screen.getByText("0 spectator votes")).toBeVisible();
    expect(screen.getByRole("button", { name: "Start debate" })).toBeVisible();
  });

  it("does not offer preparation before results are finalized or to a non-host", async () => {
    getParticipants.mockResolvedValue({
      ...endedStatus,
      state: "VOTING",
      votingEndsAt: new Date(Date.now() + 30000).toISOString(),
      results: null,
    });
    const view = render(
      <MemoryRouter>
        <DebateExperience join={{ ...host, state: "VOTING" }} />
      </MemoryRouter>,
    );
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Next round" })).toBeNull();
    view.unmount();
    getParticipants.mockResolvedValue(endedStatus);
    render(
      <MemoryRouter>
        <DebateExperience
          join={{
            ...host,
            isCreator: false,
            participantIdentity: "f0000000-0000-4000-8000-000000000003",
          }}
        />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Waiting for next round.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Next round" })).toBeNull();
  });
});

describe("lobby round history", () => {
  const join: JoinResult = {
    lobbyId: "history-lobby",
    topicId: "dream-cheating",
    topicTitle: "Current prompt",
    sides: ["Current side A", "Current side B"],
    participantIdentity: "spectator-id",
    displayName: "Viewer",
    role: "spectator",
    sideIndex: null,
    livekitUrl: "ws://localhost:7880",
    token: "history-session",
    state: "WAITING",
    isCreator: false,
    hostIdentity: "host",
    visibility: "public",
  };
  const first: CompletedRound = {
    lobbyId: join.lobbyId,
    roundId: "round-1",
    prompt: "Should cities ban cars?",
    sides: ["For the ban", "Against the ban"],
    debaters: [
      { identity: "ada", name: "Ada", votes: 2 },
      { identity: "grace", name: "Grace", votes: 1 },
    ],
    winningSide: 0,
    completedAt: "2026-12-03T12:00:00.000Z",
  };
  const second: CompletedRound = {
    ...first,
    roundId: "round-2",
    prompt: "Should homework be optional?",
    debaters: [
      { identity: "lee", name: "Lee", votes: 0 },
      { identity: "sam", name: "Sam", votes: 0 },
    ],
    winningSide: null,
    completedAt: "2026-12-03T12:01:00.000Z",
  };
  const status = (
    completedRounds: CompletedRound[],
    state: JoinResult["state"] = "WAITING",
  ) => ({
    hostIdentity: "host",
    state,
    participants: [],
    completedRounds,
  });
  function renderLobby(input = join) {
    return render(
      <MemoryRouter>
        <DebateExperience join={input} />
      </MemoryRouter>,
    );
  }
  async function openHistory() {
    fireEvent.click(
      await screen.findByRole("button", { name: /^Round history/ }),
    );
    return screen.findByRole("dialog", { name: "Round history" });
  }

  it("loads saved history in order and restores it after remounting", async () => {
    getParticipants.mockResolvedValue(status([first, second]));
    const input = { ...join, visibility: "private" as const };
    const mounted = renderLobby(input);
    let panel = await openHistory();
    const items = within(panel).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent(`Round 1: ${first.prompt}`);
    expect(items[1]).toHaveTextContent(`Round 2: ${second.prompt}`);
    fireEvent.click(within(items[0]!).getByText(`Round 1: ${first.prompt}`));
    expect(within(items[0]!).getByText("Winner: Ada")).toBeVisible();
    expect(within(items[0]!).getByText("2 votes")).toBeVisible();
    expect(within(items[0]!).getByText("1 vote")).toBeVisible();
    expect(within(items[0]!).getByText("For the ban")).toBeVisible();
    expect(within(items[0]!).getByText("Against the ban")).toBeVisible();
    fireEvent.click(within(items[1]!).getByText(`Round 2: ${second.prompt}`));
    expect(within(items[1]!).getByText("Tie")).toBeVisible();
    expect(within(items[1]!).getAllByText("0 votes")).toHaveLength(2);
    mounted.unmount();
    renderLobby(input);
    panel = await openHistory();
    expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
    expect(getParticipants).toHaveBeenLastCalledWith({
      topicId: input.topicId,
      lobbyId: input.lobbyId,
      token: input.token,
    });
  });

  it("updates history when a round finishes and retains it in later phases", async () => {
    getParticipants.mockResolvedValue(status([first], "VOTING"));
    renderLobby({ ...join, state: "VOTING" });
    const panel = await openHistory();
    const original = within(panel).getByText(`Round 1: ${first.prompt}`);
    fireEvent.click(original);
    getParticipants.mockResolvedValue(status([first, second], "ENDED"));
    await act(async () => {
      for (const listener of roomState.metadataListeners) listener("ENDED");
    });
    expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
    expect(original.closest("details")).toHaveAttribute("open");
    await broadcastPhase("WAITING");
    await broadcastPhase("DEBATE_IN_PROGRESS");
    expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
  });

  it("synchronizes an edited prompt without reconnecting or changing history", async () => {
    const currentPrompt = {
      title: join.topicTitle,
      sides: join.sides,
      category: "Society" as const,
    };
    getParticipants.mockResolvedValue({
      ...status([first]),
      currentPrompt,
      roundId: "11111111-1111-4111-8111-111111111111",
    });
    render(
      <MemoryRouter>
        <DebateExperience
          join={{
            ...join,
            participantIdentity: "host",
            visibility: "private",
            isCreator: true,
            lobbyName: "Our group",
            joinCode: "ABC12345",
          }}
        />
        <DebateExperience join={{ ...join, visibility: "private" as const }} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(getParticipants).toHaveBeenCalledTimes(2));
    expect(
      screen.getAllByRole("button", { name: "Change topic" }),
    ).toHaveLength(1);
    const connections = screen.getAllByTestId("livekit-room");
    fireEvent.click(screen.getByRole("button", { name: "Change topic" }));
    const settings = screen.getByRole("dialog", { name: "Change topic" });
    const title = within(settings).getByLabelText("Prompt", { exact: true });
    fireEvent.change(title, { target: { value: "A new shared question?" } });
    fireEvent.change(within(settings).getByLabelText("Affirmative position"), {
      target: { value: "New affirmative" },
    });
    fireEvent.change(within(settings).getByLabelText("Opposing position"), {
      target: { value: "New opposing" },
    });
    const nextPrompt = {
      title: "A new shared question?",
      sides: ["New affirmative", "New opposing"] as [string, string],
      category: "Society" as const,
    };
    changePromptRequest.mockResolvedValueOnce(nextPrompt);
    fireEvent.click(
      within(settings).getByRole("button", { name: "Save prompt" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Change topic" }),
      ).not.toBeInTheDocument(),
    );
    expect(changePromptRequest).toHaveBeenCalledWith(join.topicId, {
      lobbyId: join.lobbyId,
      token: join.token,
      roundId: "11111111-1111-4111-8111-111111111111",
      prompt: nextPrompt,
    });
    getParticipants.mockResolvedValue({
      ...status([first]),
      currentPrompt: nextPrompt,
      roundId: "11111111-1111-4111-8111-111111111111",
    });
    await act(async () => {
      for (const listener of roomState.metadataListeners) listener("WAITING");
    });
    expect(
      screen.getAllByRole("heading", { name: nextPrompt.title }),
    ).toHaveLength(2);
    expect(screen.getByText("Lobby: Our group")).toBeVisible();
    for (const [index, room] of screen.getAllByTestId("livekit-room").entries())
      expect(room).toBe(connections[index]);
    expect(
      screen.getAllByRole("button", { name: "Round history (1)" }),
    ).toHaveLength(2);
    expect(leaveRoom).not.toHaveBeenCalled();
    expect(disconnectRoom).not.toHaveBeenCalled();
  });

  it("starts a new built-in session with fresh credentials and settings even for the same account", async () => {
    const previousSession = "c0000000-0000-4000-8000-000000000001";
    const nextSession = "c0000000-0000-4000-8000-000000000002";
    const previous = {
      ...join,
      participantIdentity: "c0000000-0000-4000-8000-000000000003",
      lobbyId: join.topicId,
      hostIdentity: "c0000000-0000-4000-8000-000000000003",
      sessionId: previousSession,
      token: "previous-token",
      isCreator: true,
    };
    rememberRoom(previous);
    sessionStorage.setItem(
      `impromptu.room-prefs.${join.topicId}`,
      JSON.stringify({
        sessionId: previousSession,
        endMode: "timer",
        durationMinutes: 15,
        vote: "0",
        displayName: "Previous viewer",
      }),
    );
    getParticipants.mockResolvedValue({
      ...status([]),
      hostIdentity: previous.participantIdentity,
      currentPrompt: {
        title: join.topicTitle,
        sides: join.sides,
        category: "Society",
      },
      roundId: null,
    });
    const incoming = {
      ...previous,
      sessionId: nextSession,
      token: "fresh-token",
    };
    const router = createMemoryRouter(
      [{ path: "/debates/:topicId", element: <Debate /> }],
      {
        initialEntries: [
          {
            pathname: `/debates/${join.topicId}`,
            state: { joinResult: incoming },
          },
        ],
      },
    );
    render(<RouterProvider router={router} />);
    expect(screen.getByTestId("livekit-room")).toHaveAttribute(
      "data-token",
      "fresh-token",
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Round settings" }),
    );
    expect(screen.getByLabelText("End round by", { exact: true })).toHaveValue(
      "manual",
    );
    expect(roomPreferences(join.topicId).durationMinutes).toBeUndefined();
    expect(roomPreferences(join.topicId).vote).toBeUndefined();
    expect(recalledRoom(join.topicId)?.sessionId).toBe(nextSession);
  });

  it("explains loading and empty history", async () => {
    let finish!: (value: ReturnType<typeof status>) => void;
    getParticipants.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderLobby();
    const panel = await openHistory();
    expect(within(panel).getByText("Loading round history…")).toBeVisible();
    await act(async () => finish(status([])));
    expect(within(panel).getByText(/No completed rounds yet/)).toBeVisible();
  });

  it("retries an initial failure and keeps saved rounds during later retrieval errors", async () => {
    getParticipants.mockRejectedValue(new Error("Offline"));
    renderLobby();
    const panel = await openHistory();
    expect(
      await within(panel).findByText(/Round history could not be loaded/),
    ).toBeVisible();
    getParticipants.mockResolvedValue(status([first]));
    fireEvent.click(
      within(panel).getByRole("button", { name: "Retry round history" }),
    );
    expect(
      await within(panel).findByText(`Round 1: ${first.prompt}`),
    ).toBeVisible();
    getParticipants.mockRejectedValue(new Error("Offline"));
    await act(async () => {
      for (const listener of roomState.metadataListeners) listener("ENDED");
    });
    expect(
      within(panel).getByText(/Previously loaded rounds are still shown/),
    ).toBeVisible();
    expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
    getParticipants.mockResolvedValue(status([first, second]));
    fireEvent.click(
      within(panel).getByRole("button", { name: "Retry round history" }),
    );
    await waitFor(() =>
      expect(within(panel).getAllByRole("listitem")).toHaveLength(2),
    );
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("debater readiness controls", () => {
  const join: JoinResult = {
    lobbyId: "ready-room",
    topicId: "dream-cheating",
    topicTitle: "Ready question?",
    sides: ["Yes", "No"],
    participantIdentity: "ada",
    displayName: "Ada",
    role: "debater",
    sideIndex: 0,
    isCreator: true,
    hostIdentity: "ada",
    state: "WAITING",
    token: "ada-token",
    livekitUrl: "ws://localhost:7880",
  };
  function setup() {
    roomState.participants = [
      {
        identity: "ada",
        name: "Ada",
        isLocal: true,
        attributes: { "debate.side": "0" },
        permissions: { canPublish: true },
      },
      {
        identity: "grace",
        name: "Grace",
        attributes: { "debate.side": "1" },
        permissions: { canPublish: true },
      },
      {
        identity: "viewer",
        name: "Viewer",
        attributes: {},
        permissions: { canPublish: false },
      },
    ];
    const readiness = readyRoster();
    readiness.debaters.forEach((p) => {
      p.ready = false;
    });
    const status = {
      hostIdentity: "ada",
      state: "WAITING" as const,
      roundId: null,
      participants: [],
      readiness,
    };
    getParticipants.mockResolvedValue(status);
    return { readiness, status };
  }

  it("shows both statuses, toggles only the viewer, and synchronizes notifications without refresh", async () => {
    const { readiness, status } = setup();
    const confirmed = {
      ...readiness,
      debaters: readiness.debaters.map((p) => ({
        ...p,
        ready: p.identity === "ada",
      })),
    };
    setReadinessRequest.mockResolvedValue(confirmed);
    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    const readyButton = await screen.findByRole("button", {
      name: "Ready",
    });
    await waitFor(() => expect(readyButton).toBeEnabled());
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === "P" && node.textContent === "Ada: Not ready",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === "P" && node.textContent === "Grace: Not ready",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Start debate" })).toBeDisabled();
    fireEvent.click(readyButton);
    await screen.findByRole("button", { name: "Not Ready" });
    expect(setReadinessRequest).toHaveBeenCalledWith(join.topicId, {
      lobbyId: join.lobbyId,
      token: join.token,
      roundId: null,
      version: readiness.version,
      ready: true,
    });
    const both = {
      ...readiness,
      debaters: readiness.debaters.map((p) => ({ ...p, ready: true })),
    };
    getParticipants.mockResolvedValue({ ...status, readiness: both });
    await act(async () => {
      for (const listener of roomState.readinessListeners)
        listener(new Uint8Array(), undefined, undefined, "impromptu.readiness");
    });
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === "P" && node.textContent === "Grace: Ready",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Start debate" })).toBeEnabled();
    setReadinessRequest.mockResolvedValue(readiness);
    fireEvent.click(screen.getByRole("button", { name: "Not Ready" }));
    await screen.findByRole("button", { name: "Ready" });
    expect(screen.getByRole("button", { name: "Start debate" })).toBeDisabled();
  });

  it("waits for readiness to match the connected roster before accepting a confirmation", async () => {
    const { readiness, status } = setup();
    getParticipants.mockResolvedValue({
      ...status,
      readiness: { ...readiness, debaters: readiness.debaters.slice(0, 1) },
    });
    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    await screen.findByText(
      (_, node) =>
        node?.tagName === "P" && node.textContent === "Ada: Not ready",
    );
    const button = screen.getByRole("button", { name: "Ready" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(setReadinessRequest).not.toHaveBeenCalled();
    getParticipants.mockResolvedValue(status);
    await act(async () => {
      for (const listener of roomState.readinessListeners)
        listener(new Uint8Array(), undefined, undefined, "impromptu.readiness");
    });
    await waitFor(() => expect(button).toBeEnabled());
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === "P" && node.textContent === "Grace: Not ready",
      ),
    ).toBeVisible();
  });

  it("shows a retryable readiness failure and prevents duplicate requests", async () => {
    setup();
    let reject!: (error: Error) => void;
    setReadinessRequest.mockImplementationOnce(
      () =>
        new Promise((_, failure) => {
          reject = failure;
        }),
    );
    render(
      <MemoryRouter>
        <DebateExperience join={join} />
      </MemoryRouter>,
    );
    const button = await screen.findByRole("button", {
      name: "Ready",
    });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    fireEvent.click(button);
    expect(
      screen.getByRole("button", { name: "Updating readiness…" }),
    ).toBeDisabled();
    expect(setReadinessRequest).toHaveBeenCalledTimes(1);
    await act(async () =>
      reject(
        new Error(
          "Readiness could not be shared. Retry to confirm your status.",
        ),
      ),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Retry to confirm your status",
    );
    expect(screen.getByRole("button", { name: "Ready" })).toBeEnabled();
  });

  it("shows statuses to spectators without allowing them to mark a debater ready", async () => {
    setup();
    roomState.participants = roomState.participants.map((p) => ({
      ...p,
      isLocal: p.identity === "viewer",
    }));
    render(
      <MemoryRouter>
        <DebateExperience
          join={{
            ...join,
            participantIdentity: "viewer",
            displayName: "Viewer",
            role: "spectator",
            sideIndex: null,
            isCreator: false,
          }}
        />
      </MemoryRouter>,
    );
    await screen.findByText(
      (_, node) =>
        node?.tagName === "P" && node.textContent === "Ada: Not ready",
    );
    expect(screen.queryByRole("button", { name: "Ready" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start debate" })).toBeNull();
  });
});

describe("chat message tools", () => {
  const props = {
    canSend: true,
    initialDisplayName: "Me",
    lobbyId: "dream-cheating",
    participantIdentity: "spectator-id",
    token: "token",
    topicId: "dream-cheating",
  };
  it("hides existing and arriving messages locally, persists mutes, and restores messages", async () => {
    const view = render(<RoomChat {...props} />);
    expect(await screen.findByText("Hello room")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Mute Another guest" }));
    expect(screen.queryByText("Hello room")).not.toBeInTheDocument();
    act(() =>
      roomState.chatCallback?.(
        encodedChatMessage({
          id: "b42c79fa-07b1-4e50-b320-05526f8a0186",
          message: "Hidden follow-up",
        }),
      ),
    );
    expect(screen.queryByText("Hidden follow-up")).not.toBeInTheDocument();
    act(() =>
      roomState.chatCallback?.(
        encodedChatMessage({
          id: "c42c79fa-07b1-4e50-b320-05526f8a0186",
          message: "Visible other user",
          senderIdentity: "third",
          senderName: "Third",
        }),
      ),
    );
    expect(screen.getByText("Visible other user")).toBeVisible();
    expect(JSON.parse(localStorage.getItem("impromptu.muted.v1")!)).toEqual([
      { identity: "another-id", name: "Another guest" },
    ]);
    fireEvent.click(screen.getByText("Muted participants (1)"));
    fireEvent.click(
      screen.getByRole("button", { name: "Unmute Another guest" }),
    );
    expect(screen.getByText("Hello room")).toBeVisible();
    expect(screen.getByText("Hidden follow-up")).toBeVisible();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Mute Another guest" })[0]!,
    );
    view.unmount();
    render(<RoomChat {...props} />);
    expect(screen.queryByText("Hello room")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Muted participants (1)"));
    fireEvent.click(
      screen.getByRole("button", { name: "Unmute Another guest" }),
    );
    expect(screen.getByText("Hello room")).toBeVisible();
  });

  it("edits own messages and requires confirmation before deletion", async () => {
    render(<RoomChat {...props} />);
    const own = {
      id: "d42c79fa-07b1-4e50-b320-05526f8a0186",
      message: "My argument",
      senderIdentity: "spectator-id",
      senderName: "Me",
      timestamp: 2,
    };
    act(() => roomState.chatCallback?.(encodedChatMessage(own)));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Message text"), {
      target: { value: "Corrected argument" },
    });
    updateChat.mockResolvedValueOnce({
      ...own,
      message: "Corrected argument",
      revision: 1,
      edited: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Corrected argument")).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(updateChat).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Corrected argument")).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    updateChat.mockResolvedValueOnce({
      ...own,
      message: "[deleted]",
      revision: 2,
      deleted: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));
    await waitFor(() =>
      expect(screen.queryByText("Corrected argument")).not.toBeInTheDocument(),
    );
    expect(updateChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "delete", messageId: own.id }),
    );
  });

  it("applies another participant's edits and deletions", () => {
    render(<RoomChat {...props} />);
    const id = "5b122360-7845-40fb-8d01-782daefc7337";
    act(() =>
      roomState.chatCallback?.(
        encodedChatMessage({
          id,
          message: "Their correction",
          revision: 1,
          edited: true,
        }),
      ),
    );
    expect(screen.queryByText("Hello room")).not.toBeInTheDocument();
    expect(screen.getByText("Their correction")).toBeVisible();
    act(() =>
      roomState.chatCallback?.(
        encodedChatMessage({
          id,
          message: "[deleted]",
          revision: 2,
          deleted: true,
        }),
      ),
    );
    expect(screen.queryByText("Their correction")).not.toBeInTheDocument();
  });
});

const storyJoin: JoinResult = {
  lobbyId: "dream-cheating",
  state: "DEBATE_IN_PROGRESS",
  topicId: "dream-cheating",
  topicTitle: "Can you cheat in a dream?",
  sides: ["Yes: intention still matters", "No: dreams are involuntary"],
  participantIdentity: "spectator-id",
  displayName: "Test spectator",
  role: "spectator",
  sideIndex: null,
  isCreator: false,
  hostIdentity: null,
  livekitUrl: "ws://localhost:7880",
  token: "spectator-token",
};
const storyDebaters: MockParticipant[] = [
  {
    attributes: {},
    identity: "spectator-id",
    name: "Test spectator",
    permissions: { canPublish: false },
  },
  {
    attributes: { "debate.side": "0" },
    identity: "debater-id",
    name: "Ada",
    permissions: { canPublish: true },
  },
  {
    attributes: { "debate.side": "1" },
    identity: "other-debater-id",
    name: "Grace",
    permissions: { canPublish: true },
  },
];

function tileFor(side: string) {
  return screen.getByRole("heading", { name: side }).closest("article")!;
}

describe("Speaking turns", () => {
  function TurnHarness({
    startedAt,
    clockOffset = 0,
  }: {
    startedAt: string;
    clockOffset?: number;
  }) {
    const [turns] = useState(() => ({ startedAt, turnSeconds: 15 }));
    const turn = useSpeakingTurn(turns, clockOffset);
    return turn ? <TurnTimer join={storyJoin} turn={turn} /> : null;
  }

  it("counts down each second, turns red for the last ten, then shows time's up", () => {
    vi.useFakeTimers();
    const start = new Date("2026-11-26T12:00:00Z");
    vi.setSystemTime(start);
    roomState.participants = storyDebaters;
    const view = render(<TurnHarness startedAt={start.toISOString()} />);
    const timer = () =>
      screen.getByRole("timer", { name: "Speaking turn time remaining" });
    const turnPanel = () =>
      screen.getByRole("region", { name: "Speaking turn" });

    expect(timer()).toHaveTextContent("0:15");
    expect(turnPanel()).toHaveTextContent("Ada is speaking");
    expect(turnPanel()).not.toHaveAttribute("data-urgent");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(timer()).toHaveTextContent("0:14");
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(timer()).toHaveTextContent("0:10");
    expect(turnPanel()).toHaveAttribute("data-urgent", "true");
    expect(timer()).toHaveClass("text-destructive");

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(timer()).toHaveTextContent("0:00");
    expect(timer()).toHaveTextContent("Time's up");
    expect(turnPanel()).toHaveTextContent("Next: Grace");

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(timer()).toHaveTextContent("0:15");
    expect(turnPanel()).toHaveTextContent("Grace is speaking");
    expect(turnPanel()).not.toHaveAttribute("data-urgent");
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not replay the previous speaker when the server clock is corrected", () => {
    vi.useFakeTimers();
    const start = new Date("2026-11-26T12:00:00Z");
    vi.setSystemTime(start);
    roomState.participants = storyDebaters;
    const view = render(<TurnHarness startedAt={start.toISOString()} />);
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(
      screen.getByRole("region", { name: "Speaking turn" }),
    ).toHaveTextContent("Next: Grace");
    view.rerender(
      <TurnHarness startedAt={start.toISOString()} clockOffset={-500} />,
    );
    expect(
      screen.getByRole("region", { name: "Speaking turn" }),
    ).toHaveTextContent("Next: Grace");
    act(() => {
      vi.advanceTimersByTime(3500);
    });
    expect(
      screen.getByRole("region", { name: "Speaking turn" }),
    ).toHaveTextContent("Grace is speaking");
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["spectator", storyJoin],
    [
      "debater",
      {
        ...storyJoin,
        participantIdentity: "debater-id",
        displayName: "Ada",
        role: "debater",
        sideIndex: 0,
        token: "debater-token",
      } satisfies JoinResult,
    ],
  ] as const)(
    "highlights the speaking debater for a %s and moves it when time is up",
    async (_role, join) => {
      roomState.participants = storyDebaters;
      getParticipants.mockResolvedValue({
        hostIdentity: null,
        state: "DEBATE_IN_PROGRESS",
        turns: { startedAt: new Date().toISOString(), turnSeconds: 60 },
        serverTime: Date.now(),
        participants: [],
      });
      const view = render(
        <MemoryRouter>
          <DebateExperience join={join} />
        </MemoryRouter>,
      );

      await waitFor(() =>
        expect(tileFor("Yes: intention still matters")).toHaveAttribute(
          "data-speaking",
          "true",
        ),
      );
      expect(
        within(tileFor("Yes: intention still matters")).getByText("Speaking"),
      ).toBeVisible();
      expect(tileFor("No: dreams are involuntary")).not.toHaveAttribute(
        "data-speaking",
      );
      expect(
        screen.getByRole("timer", { name: "Speaking turn time remaining" }),
      ).toHaveTextContent(/^(1:00|0:59)remaining$/);
      view.unmount();

      getParticipants.mockResolvedValue({
        hostIdentity: null,
        state: "DEBATE_IN_PROGRESS",
        turns: {
          startedAt: new Date(Date.now() - 61_000).toISOString(),
          turnSeconds: 60,
        },
        serverTime: Date.now(),
        participants: [],
      });
      render(
        <MemoryRouter>
          <DebateExperience join={join} />
        </MemoryRouter>,
      );
      await waitFor(() =>
        expect(tileFor("No: dreams are involuntary")).toHaveAttribute(
          "data-speaking",
          "true",
        ),
      );
      expect(tileFor("Yes: intention still matters")).not.toHaveAttribute(
        "data-speaking",
      );
      expect(
        screen.getByRole("timer", { name: "Speaking turn time remaining" }),
      ).toHaveTextContent("Time's up");
    },
  );

  it("does not show a turn timer before the debate starts", async () => {
    getParticipants.mockResolvedValue({
      hostIdentity: null,
      state: "WAITING",
      turns: null,
      participants: [],
    });
    render(
      <MemoryRouter>
        <DebateExperience join={{ ...storyJoin, state: "WAITING" }} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(getParticipants).toHaveBeenCalled());
    expect(
      screen.queryByRole("timer", { name: "Speaking turn time remaining" }),
    ).toBeNull();
  });

  it("sends the chosen turn length when the host starts the debate", async () => {
    const creator = {
      ...storyJoin,
      state: "WAITING" as const,
      hostIdentity: storyJoin.participantIdentity,
    };
    roomState.participants = storyDebaters;
    getParticipants.mockResolvedValue({
      hostIdentity: creator.hostIdentity,
      state: "WAITING",
      participants: [],
      roundId: null,
      readiness: readyRoster(),
    });
    startDebateRequest.mockResolvedValue({ state: "DEBATE_IN_PROGRESS" });
    render(
      <MemoryRouter>
        <DebateExperience join={creator} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Round settings" }));
    fireEvent.change(await screen.findByLabelText("Speaking turn length"), {
      target: { value: "90" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Start debate" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start debate" }));

    await waitFor(() =>
      expect(startDebateRequest).toHaveBeenCalledWith(creator.topicId, {
        lobbyId: creator.lobbyId,
        token: creator.token,
        turnSeconds: 90,
        roundId: null,
      }),
    );
  });
});

describe("Spectator reactions", () => {
  function encodedReaction(id: string, emoji: string) {
    return {
      payload: new TextEncoder().encode(
        JSON.stringify({ id, emoji, senderIdentity: "another-id" }),
      ),
    };
  }

  it("offers the reaction bar to spectators only", () => {
    const view = render(<Reactions join={storyJoin} />);
    const bar = screen.getByRole("group", { name: "Send a reaction" });
    expect(within(bar).getAllByRole("button")).toHaveLength(4);
    for (const label of ["applause", "fire", "laughing", "thinking"]) {
      expect(
        within(bar).getByRole("button", { name: `React with ${label}` }),
      ).toBeEnabled();
    }
    view.unmount();

    render(
      <Reactions join={{ ...storyJoin, role: "debater", sideIndex: 0 }} />,
    );
    expect(screen.queryByRole("group", { name: "Send a reaction" })).toBeNull();
  });

  it("floats a reaction, allows one per second, and fades it out", async () => {
    vi.useFakeTimers();
    render(<Reactions join={storyJoin} />);
    const layer = screen.getByTestId("reaction-layer");
    const applause = screen.getByRole("button", {
      name: "React with applause",
    });

    await act(async () => {
      fireEvent.click(applause);
    });
    expect(sendReaction).toHaveBeenCalledTimes(1);
    expect(sendReaction).toHaveBeenCalledWith({
      emoji: "👏",
      lobbyId: storyJoin.lobbyId,
      token: storyJoin.token,
      topicId: storyJoin.topicId,
    });
    expect(within(layer).getAllByText("👏")).toHaveLength(1);
    expect(within(layer).getByText("👏")).toHaveClass("animate-reaction-float");

    expect(applause).toBeDisabled();
    await act(async () => {
      fireEvent.click(applause);
      fireEvent.click(screen.getByRole("button", { name: "React with fire" }));
    });
    expect(sendReaction).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(applause).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "React with fire" }));
    });
    expect(sendReaction).toHaveBeenCalledTimes(2);
    expect(within(layer).getByText("🔥")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(within(layer).queryByText("👏")).toBeNull();
    expect(within(layer).getByText("🔥")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(within(layer).queryByText("🔥")).toBeNull();
  });

  it("shows reactions sent by others on every participant's screen once", () => {
    for (const join of [
      storyJoin,
      { ...storyJoin, role: "debater" as const, sideIndex: 0 as const },
    ]) {
      const view = render(<Reactions join={join} />);
      act(() => {
        roomState.reactionCallback?.(
          encodedReaction("1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", "🤔"),
        );
        roomState.reactionCallback?.(
          encodedReaction("1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", "🤔"),
        );
        roomState.reactionCallback?.(encodedReaction("not-a-uuid", "🤔"));
      });
      expect(
        within(screen.getByTestId("reaction-layer")).getAllByText("🤔"),
      ).toHaveLength(1);
      view.unmount();
    }
  });
});

describe("Participant avatars", () => {
  it("shows chosen avatars in the participant list and a default for guests", () => {
    roomState.participants = [
      ...storyDebaters,
      {
        attributes: { "profile.avatar": "cat:amber" },
        identity: "signed-in-id",
        name: "Signed in",
        permissions: { canPublish: false },
      },
      {
        attributes: { "profile.avatar": "nonsense" },
        identity: "ignored-id",
        name: "Ignored",
        permissions: { canPublish: false },
      },
    ];
    render(
      <MemoryRouter>
        <DebateExperience
          join={{
            ...storyJoin,
            state: "WAITING",
            avatar: { icon: "rocket", color: "violet" },
          }}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("tab", { name: /Participants/ }));

    const roster = screen.getByRole("region", { name: "Participants" });
    const avatarFor = (name: string) =>
      within(roster)
        .getByText(name)
        .closest("li")!
        .querySelector("[data-avatar]");
    expect(avatarFor("Signed in")).toHaveAttribute("data-avatar", "cat:amber");
    expect(avatarFor("Test spectator (you)")).toHaveAttribute(
      "data-avatar",
      "rocket:violet",
    );
    expect(avatarFor("Ada")).toHaveAttribute("data-avatar", "default");
    expect(avatarFor("Ignored")).toHaveAttribute("data-avatar", "default");
  });

  it("shows the sender's avatar next to chat messages", () => {
    render(
      <MemoryRouter>
        <DebateExperience join={storyJoin} />
      </MemoryRouter>,
    );
    act(() => {
      roomState.chatCallback?.({
        payload: new TextEncoder().encode(
          JSON.stringify({
            id: "c0a80121-7ac0-4e1c-8a3b-4b1d2f1e9a11",
            message: "Great point",
            senderIdentity: "another-id",
            senderName: "Another guest",
            senderAvatar: { icon: "leaf", color: "emerald" },
            timestamp: 3,
          }),
        ),
      });
    });

    const messageAvatar = (text: string) =>
      screen
        .getByText(text)
        .closest("[data-slot=message]")
        ?.querySelector("[data-avatar]");
    expect(messageAvatar("Great point")).toHaveAttribute(
      "data-avatar",
      "leaf:emerald",
    );
    expect(messageAvatar("Hello room")).toHaveAttribute(
      "data-avatar",
      "default",
    );
  });
});
