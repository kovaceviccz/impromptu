import { PrepareNextRound } from "~/components/prepare-next-round";
import { RoundPromptEditor } from "~/components/round-prompt-editor";
import { RoundHistory } from "~/components/round-history";
import { InvitationTools } from "~/components/invitation-tools";
import {
  PRODUCT,
  joinBodySchema,
  joinResultSchema,
  chatMessageSchema,
  type ChatMessage,
  type CompletedRound,
  type LobbyState,
  type RoundResults,
  type RoundPrompt,
  type DebaterReadiness,
  type JoinInput,
  type JoinResult,
} from "@impromptu/api/contracts";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  VideoTrack,
  type TrackReference,
  useDataChannel,
  useConnectionState,
  useLocalParticipant,
  useParticipants,
  useRoomContext,
  useTracks,
} from "@livekit/components-react";
import {
  ArrowDownIcon,
  LogOutIcon,
  MicIcon,
  MicOffIcon,
  SendIcon,
  SmileIcon,
  VideoIcon,
  VideoOffIcon,
} from "lucide-react";
import {
  ConnectionState,
  RoomEvent,
  Track,
  VideoPresets,
} from "livekit-client";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type ClientActionFunctionArgs,
  Navigate,
  useActionData,
  useLocation,
  useNavigate,
  useParams,
  redirect,
} from "react-router";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Bubble, BubbleContent } from "~/components/ui/bubble";
import { Button } from "~/components/ui/button";
import {
  EmojiPicker,
  EmojiPickerContent,
  EmojiPickerFooter,
  EmojiPickerSearch,
} from "~/components/ui/emoji-picker";
import { DevicePreview } from "~/components/device-preview";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import {
  Message,
  MessageContent,
  MessageHeader,
} from "~/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "~/components/ui/message-scroller";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "~/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";

import {
  ApiError,
  closeLobby,
  endRound,
  prepareNextRound as prepareNextRoundRequest,
  submitVote,
  setDebaterReadiness,
  getRoomParticipants,
  joinTopic,
  leaveTopic,
  sendRoomChatMessage,
  startDebate as startDebateRequest,
} from "../api";
import {
  forgetRoom,
  recalledRoom,
  rememberRoom,
  roomPreferences,
  updateRoomPreferences,
} from "../room-session";

const SIDE_ATTRIBUTE = "debate.side";
const VIDEO_CAPTURE_720P = { resolution: VideoPresets.h720.resolution };
const chatTimeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const voteSurface =
  "flex min-h-14 min-w-24 basis-0 shrink items-center justify-between gap-2 rounded-lg px-3 py-2 text-left whitespace-normal transition-[flex-grow,background-color,color] duration-300 ease-out";
const sideTints = [
  "bg-emerald-50 text-emerald-900",
  "bg-red-50 text-red-900",
] as const;
const voteSurfaceColors = [
  "bg-emerald-50 text-emerald-800 hover:bg-emerald-100 aria-pressed:bg-emerald-800 aria-pressed:text-white",
  "bg-red-50 text-red-800 hover:bg-red-100 aria-pressed:bg-red-800 aria-pressed:text-white",
] as const;

export function meta() {
  return [{ title: PRODUCT.name }];
}

export async function clientAction({
  params,
  request,
}: ClientActionFunctionArgs) {
  if (!params.topicId) throw new Response("Topic not found", { status: 404 });
  const formData = await request.formData();
  const values = Object.fromEntries(formData);
  const input = joinBodySchema.parse(
    values.intent === "debater"
      ? { ...values, sideIndex: Number(values.sideIndex) }
      : values,
  );
  try {
    const result = await joinTopic(params.topicId, input);
    if ("code" in result) {
      return redirect(`/?lobbyError=${encodeURIComponent(result.message)}`);
    }
    return result;
  } catch (cause) {
    if (
      cause instanceof ApiError &&
      (cause.status === 403 || cause.status === 404)
    ) {
      return redirect(
        `/?lobbyError=${encodeURIComponent("That lobby is no longer available. Choose another lobby.")}`,
      );
    }
    throw cause;
  }
}

function isPrivateLobbyNotFound(cause: unknown) {
  return (
    cause instanceof ApiError &&
    cause.status === 404 &&
    (cause.message === "Private lobby not found" ||
      cause.message === "Lobby not found" ||
      cause.message === "Topic not found")
  );
}

type RoomParticipant = ReturnType<typeof useParticipants>[number];
type ChangeRole = (input: JoinInput) => Promise<string | undefined>;

function useRoomParticipants(join: JoinResult) {
  const participants = useParticipants();
  return [
    ...new Map(
      participants.map((participant) => [
        participant.isLocal ? join.participantIdentity : participant.identity,
        participant,
      ]),
    ).values(),
  ];
}

function isHost(participant: RoomParticipant, join: JoinResult) {
  return (
    participant.identity === join.hostIdentity ||
    (isViewer(participant, join) &&
      join.participantIdentity === join.hostIdentity)
  );
}

// LiveKit fills in the local participant's identity, name, and grants after
// the first render without re-rendering, so the viewer's own details come from
// the backend's join result instead.
function isViewer(participant: RoomParticipant, viewer: JoinResult) {
  return (
    participant.isLocal || participant.identity === viewer.participantIdentity
  );
}

function publishes(participant: RoomParticipant, viewer: JoinResult) {
  return isViewer(participant, viewer)
    ? viewer.role === "debater"
    : participant.permissions?.canPublish === true;
}

function displayNameOf(participant: RoomParticipant, viewer: JoinResult) {
  return (
    participant.name ||
    (isViewer(participant, viewer) ? viewer.displayName : undefined)
  );
}

function sideOf(participant: RoomParticipant, viewer: JoinResult) {
  return isViewer(participant, viewer)
    ? String(viewer.sideIndex)
    : participant.attributes[SIDE_ATTRIBUTE];
}

/** Places each publishing participant on the side issued in their token. */
function assignDebaters(participants: RoomParticipant[], viewer: JoinResult) {
  const debaters = participants
    .filter((participant) => publishes(participant, viewer))
    .slice(0, 2);
  const debatersBySide = new Map<number, RoomParticipant>();
  const unassigned = [];

  for (const participant of debaters) {
    const side = sideOf(participant, viewer);
    if ((side === "0" || side === "1") && !debatersBySide.has(Number(side))) {
      debatersBySide.set(Number(side), participant);
    } else {
      unassigned.push(participant);
    }
  }

  for (const participant of unassigned) {
    const openSide = [0, 1].find((side) => !debatersBySide.has(side));
    if (openSide !== undefined) debatersBySide.set(openSide, participant);
  }

  return debatersBySide;
}

/** A publication that exists but is muted is a deliberate "off", not a delay. */
function isSourceOff(participant: RoomParticipant, source: Track.Source) {
  return participant.getTrackPublication(source)?.isMuted === true;
}

function ConnectingIndicator() {
  return (
    <output className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-neutral-950 text-sm text-neutral-300">
      <Spinner className="size-6" />
      Connecting…
    </output>
  );
}

/** Keeps "Connecting…" over the tile until the first frame actually plays. */
function LiveVideo({ track }: { track: TrackReference }) {
  const [playing, setPlaying] = useState(false);
  return (
    <>
      <VideoTrack
        trackRef={track}
        onLoadedData={() => setPlaying(true)}
        onPlaying={() => setPlaying(true)}
        style={{
          height: "100%",
          objectFit: "cover",
          transform: "scaleX(-1)",
          transformOrigin: "center",
          width: "100%",
        }}
      />
      {playing ? null : <ConnectingIndicator />}
    </>
  );
}

function CameraOffPlaceholder({ name }: { name: string }) {
  return (
    <div className="flex flex-col items-center gap-3 px-3 text-center">
      <span className="flex size-20 items-center justify-center rounded-full bg-neutral-800 font-editorial text-3xl font-semibold text-neutral-100">
        {name.trim().charAt(0).toUpperCase() || "?"}
      </span>
      <p className="max-w-full truncate text-base font-medium text-neutral-100">
        {name}
      </p>
      <p className="flex items-center gap-1.5 text-xs text-neutral-400">
        <VideoOffIcon aria-hidden="true" className="size-3.5" />
        Camera off
      </p>
    </div>
  );
}

function MediaControls() {
  const {
    cameraTrack,
    isCameraEnabled,
    isMicrophoneEnabled,
    localParticipant,
    microphoneTrack,
  } = useLocalParticipant();
  const [pending, setPending] = useState<"camera" | "microphone">();
  const [error, setError] = useState<string>();

  async function toggle(device: "camera" | "microphone") {
    setPending(device);
    setError(undefined);
    try {
      if (device === "microphone") {
        await localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled);
      } else {
        await localParticipant.setCameraEnabled(
          !isCameraEnabled,
          VIDEO_CAPTURE_720P,
        );
      }
    } catch {
      setError(
        device === "microphone"
          ? "Your microphone could not be changed."
          : "Your camera could not be changed.",
      );
    } finally {
      setPending(undefined);
    }
  }

  const micLabel = isMicrophoneEnabled
    ? "Mute microphone"
    : "Unmute microphone";
  const cameraLabel = isCameraEnabled ? "Turn camera off" : "Turn camera on";

  return (
    <div className="absolute inset-x-0 bottom-3 z-10 flex flex-col items-center gap-2">
      {error ? (
        <p
          className="rounded-md bg-destructive px-2 py-1 text-xs text-white"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      <fieldset className="m-0 flex gap-2 border-0 p-0">
        <legend className="sr-only">Your camera and microphone</legend>
        <Button
          aria-label={micLabel}
          aria-pressed={!isMicrophoneEnabled}
          className="rounded-full"
          disabled={pending !== undefined || !microphoneTrack}
          size="icon-lg"
          title={micLabel}
          type="button"
          variant={isMicrophoneEnabled ? "secondary" : "destructive"}
          onClick={() => void toggle("microphone")}
        >
          {isMicrophoneEnabled ? <MicIcon /> : <MicOffIcon />}
        </Button>
        <Button
          aria-label={cameraLabel}
          aria-pressed={!isCameraEnabled}
          className="rounded-full"
          disabled={pending !== undefined || !cameraTrack}
          size="icon-lg"
          title={cameraLabel}
          type="button"
          variant={isCameraEnabled ? "secondary" : "destructive"}
          onClick={() => void toggle("camera")}
        >
          {isCameraEnabled ? <VideoIcon /> : <VideoOffIcon />}
        </Button>
      </fieldset>
    </div>
  );
}

function DebateVideos({ join }: { join: JoinResult }) {
  const { sides } = join;
  const participants = useRoomParticipants(join);
  const cameraTracks = useTracks([Track.Source.Camera]);
  const debatersBySide = assignDebaters(participants, join);
  const connection = useConnectionState();

  return (
    <section className="grid min-h-0 grid-cols-2 bg-background">
      {sides.map((side, slot) => {
        const participant = debatersBySide.get(slot);
        const track = cameraTracks.find(
          (candidate) =>
            candidate.participant.identity === participant?.identity,
        );
        const label = participant && displayNameOf(participant, join);
        const isOwnTile =
          participant !== undefined && isViewer(participant, join);
        const cameraOff =
          participant !== undefined &&
          isSourceOff(participant, Track.Source.Camera);
        const micMuted =
          participant !== undefined &&
          isSourceOff(participant, Track.Source.Microphone);

        return (
          <article
            className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)]"
            key={side}
          >
            <header
              className={
                "px-3 py-2 text-center " +
                (slot === 0 ? "bg-emerald-50/80" : "bg-red-50/70")
              }
            >
              <h2
                className={
                  "font-editorial text-base font-semibold [overflow-wrap:anywhere] sm:text-lg " +
                  (slot === 0 ? "text-emerald-900" : "text-red-900")
                }
              >
                {side}
              </h2>
            </header>
            <figure className="relative m-0 min-h-0 overflow-hidden bg-neutral-950 text-white">
              {label ? (
                <figcaption className="absolute top-3 left-3 z-20 flex items-center gap-1.5">
                  <Badge
                    className={
                      "h-auto rounded-md px-2 py-1 text-sm " +
                      (slot === 0
                        ? "bg-emerald-50/80 text-emerald-900"
                        : "bg-red-50/70 text-red-900")
                    }
                  >
                    {label}
                  </Badge>
                  {micMuted ? (
                    <Badge
                      className="bg-neutral-900/80 text-white"
                      title="Microphone muted"
                    >
                      <MicOffIcon aria-hidden="true" />
                      <span className="sr-only">Microphone muted</span>
                    </Badge>
                  ) : null}
                  {cameraOff ? (
                    <Badge
                      className="bg-neutral-900/80 text-white"
                      title="Camera off"
                    >
                      <VideoOffIcon aria-hidden="true" />
                      <span className="sr-only">Camera off</span>
                    </Badge>
                  ) : null}
                </figcaption>
              ) : null}
              <div className="relative flex size-full items-center justify-center">
                {!participant ? (
                  <p className="px-3 text-center text-sm text-neutral-300">
                    Side available
                  </p>
                ) : cameraOff ? (
                  <CameraOffPlaceholder
                    name={label || (isOwnTile ? join.displayName : "Debater")}
                  />
                ) : track && connection === ConnectionState.Connected ? (
                  <LiveVideo key={participant.identity} track={track} />
                ) : (
                  <ConnectingIndicator />
                )}
              </div>
              {isOwnTile && join.role === "debater" ? <MediaControls /> : null}
            </figure>
          </article>
        );
      })}
    </section>
  );
}

function RoomChat({
  chatMessages,
  onChatMessage,
  canSend,
  initialDisplayName,
  lobbyId,
  participantIdentity,
  token,
  topicId,
}: {
  chatMessages: ChatMessage[];
  onChatMessage: (message: ChatMessage) => void;
  canSend: boolean;
  initialDisplayName?: string;
  lobbyId: string;
  participantIdentity: string;
  token: string;
  topicId: string;
}) {
  const room = useRoomContext();
  const [isSending, setIsSending] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string>();
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [hasDisplayName, setHasDisplayName] = useState(
    Boolean(initialDisplayName),
  );
  const [isNaming, setIsNaming] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const receiveMessage = useCallback(
    (data: { payload: Uint8Array }) => {
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder().decode(data.payload));
      } catch {
        return;
      }
      const result = chatMessageSchema.safeParse(decoded);
      if (!result.success) return;
      onChatMessage(result.data);
    },
    [onChatMessage],
  );
  useDataChannel("impromptu.chat", receiveMessage);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = draft.trim();
    if (!canSend || !value) return;

    setError(undefined);
    try {
      if (!hasDisplayName) {
        setIsNaming(true);
        await room.localParticipant.setName(value);
        updateRoomPreferences(topicId, { displayName: value });
        setHasDisplayName(true);
      } else {
        setIsSending(true);
        onChatMessage(
          await sendRoomChatMessage({
            lobbyId,
            message: value,
            token,
            topicId,
          }),
        );
      }
      setDraft("");
      requestAnimationFrame(() => input.current?.focus());
    } catch (cause) {
      setError(
        hasDisplayName
          ? cause instanceof ApiError
            ? cause.message
            : "Message could not be sent."
          : "Display name could not be saved.",
      );
    } finally {
      setIsNaming(false);
      setIsSending(false);
    }
  }

  return (
    <section className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] bg-background">
      <MessageScrollerProvider autoScroll>
        <MessageScroller>
          <MessageScrollerViewport>
            <MessageScrollerContent className="gap-4 p-4">
              {chatMessages.length === 0 ? (
                <p className="my-auto text-center text-sm text-muted-foreground">
                  {canSend
                    ? "No messages yet. Start the conversation."
                    : "No spectator messages yet."}
                </p>
              ) : (
                chatMessages.map((message) => {
                  const name = message.senderName;
                  const isOwnMessage =
                    message.senderIdentity === participantIdentity;
                  const sentAt = new Date(message.timestamp);

                  return (
                    <MessageScrollerItem
                      key={message.id}
                      messageId={message.id}
                    >
                      <Message align={isOwnMessage ? "end" : "start"}>
                        <MessageContent>
                          <MessageHeader className="gap-2">
                            <span className="truncate">{name}</span>
                            <time
                              className="shrink-0 font-normal"
                              dateTime={sentAt.toISOString()}
                            >
                              {chatTimeFormatter.format(sentAt)}
                            </time>
                          </MessageHeader>
                          <Bubble
                            variant={isOwnMessage ? "default" : "secondary"}
                          >
                            <BubbleContent>{message.message}</BubbleContent>
                          </Bubble>
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                  );
                })
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton className="gap-1.5 px-3" size="sm">
            <ArrowDownIcon />
            New Messages
          </MessageScrollerButton>
        </MessageScroller>
      </MessageScrollerProvider>

      {canSend ? (
        <form
          className="grid gap-2 bg-muted/40 p-3"
          onSubmit={(event) => void submit(event)}
        >
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <label className="sr-only" htmlFor="room-chat-input">
            {hasDisplayName ? "Message" : "Display name"}
          </label>
          <div className="flex items-center gap-2">
            {hasDisplayName ? (
              <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
                <PopoverTrigger
                  render={
                    <Button
                      aria-label="Add emoji"
                      size="icon"
                      type="button"
                      variant="outline"
                    />
                  }
                >
                  <SmileIcon />
                </PopoverTrigger>
                <PopoverContent align="start" className="w-fit p-0" side="top">
                  <EmojiPicker
                    className="h-80"
                    onEmojiSelect={({ emoji }) => {
                      setDraft((current) => current + emoji);
                      setEmojiOpen(false);
                      requestAnimationFrame(() => input.current?.focus());
                    }}
                  >
                    <EmojiPickerSearch />
                    <EmojiPickerContent />
                    <EmojiPickerFooter />
                  </EmojiPicker>
                </PopoverContent>
              </Popover>
            ) : null}
            <Input
              autoComplete={hasDisplayName ? "off" : "nickname"}
              id="room-chat-input"
              maxLength={hasDisplayName ? 500 : 40}
              name={hasDisplayName ? "message" : "displayName"}
              placeholder={
                hasDisplayName ? "Message the room" : "Choose a display name"
              }
              ref={input}
              required
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button
              aria-label={hasDisplayName ? "Send message" : undefined}
              disabled={isSending || isNaming || draft.trim().length === 0}
              size={hasDisplayName ? "icon" : "default"}
              type="submit"
            >
              {hasDisplayName ? <SendIcon /> : "Continue"}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

type VotingStatus = {
  roundId?: string | null;
  votingEndsAt?: string | null;
  voteCounts?: [number, number];
  selectedVote?: "0" | "1" | null;
  results?: RoundResults | null;
  voteEligible?: boolean;
};

function ParticipantStatus({
  join,
  onPrivateLobbyNotFound,
  onStatus,
}: {
  join: JoinResult;
  onPrivateLobbyNotFound: (cause: unknown) => boolean;
  onStatus: (status: {
    hostIdentity: string | null;
    state: LobbyState;
    currentPrompt?: RoundPrompt;
    readiness?: DebaterReadiness;
    roundEndsAt?: string | null;
    roundId?: string | null;
    votingEndsAt?: string | null;
    voteCounts?: [number, number];
    selectedVote?: "0" | "1" | null;
    results?: RoundResults | null;
    voteEligible?: boolean;
  }) => void;
}) {
  const { topicId, lobbyId, token } = join;
  const connection = useConnectionState();
  const room = useRoomContext();
  const [error, setError] = useState<string>();
  const [completedRounds, setCompletedRounds] = useState<CompletedRound[]>();
  const requestId = useRef(0);
  const connectedOnce = useRef(false);
  const unavailable = useRef(false);
  const refresh = useCallback(() => {
    if (unavailable.current) return;
    const currentRequest = ++requestId.current;
    void getRoomParticipants({ topicId, lobbyId, token }).then(
      (status) => {
        if (currentRequest === requestId.current) {
          onStatus(status);
          setCompletedRounds(status.completedRounds ?? []);
          setError(undefined);
        }
      },
      (cause: unknown) => {
        if (currentRequest !== requestId.current) return;
        if (onPrivateLobbyNotFound(cause)) {
          unavailable.current = true;
          return;
        }
        setError(
          cause instanceof ApiError
            ? cause.message
            : "Participants could not be loaded. Try again.",
        );
      },
    );
  }, [lobbyId, onPrivateLobbyNotFound, onStatus, token, topicId]);
  useEffect(() => {
    if (connection === ConnectionState.Connected) connectedOnce.current = true;
    if (!connectedOnce.current) return undefined;
    refresh();
    const interval = setInterval(refresh, 2000);
    return () => {
      clearInterval(interval);
      requestId.current += 1;
    };
  }, [connection, refresh]);
  useEffect(() => {
    // Metadata is a notification, not authoritative state. A delayed broadcast
    // must never move a newer round back to an earlier phase.
    room.on(RoomEvent.RoomMetadataChanged, refresh);
    return () => {
      room.off(RoomEvent.RoomMetadataChanged, refresh);
    };
  }, [refresh, room]);
  useEffect(() => {
    const received = (
      _payload: Uint8Array,
      _participant: unknown,
      _kind: unknown,
      topic?: string,
    ) => {
      if (topic === "impromptu.readiness") refresh();
    };
    room.on(RoomEvent.DataReceived, received);
    room.on(RoomEvent.ParticipantDisconnected, refresh);
    room.on(RoomEvent.ParticipantConnected, refresh);
    return () => {
      room.off(RoomEvent.DataReceived, received);
      room.off(RoomEvent.ParticipantDisconnected, refresh);
      room.off(RoomEvent.ParticipantConnected, refresh);
    };
  }, [refresh, room]);
  return (
    <div className="relative flex items-center">
      <RoundHistory
        rounds={completedRounds}
        error={!!error}
        onRetry={refresh}
      />
      {error ? (
        <Alert
          className="absolute top-full right-0 z-20 mt-2 w-72 bg-background"
          variant="destructive"
        >
          <AlertDescription>{error}</AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={refresh}>
            Retry participant list
          </Button>
        </Alert>
      ) : null}
    </div>
  );
}

function LobbyStatus({
  readiness,
  changingReadiness,
  onReady,
  join,
  onStart,
  starting,
  children,
}: {
  children?: ReactNode;
  readiness?: DebaterReadiness;
  changingReadiness: boolean;
  onReady: (ready: boolean) => void;
  join: JoinResult;
  onStart: () => void;
  starting: boolean;
}) {
  const connected = useConnectionState() === ConnectionState.Connected;
  const participants = useRoomParticipants(join);
  const debaterCount = assignDebaters(participants, join).size;
  const hasSpectator = participants.some(
    (participant) => !publishes(participant, join),
  );
  const isLobbyHost = join.hostIdentity === join.participantIdentity;

  if (join.state !== "WAITING") return null;
  const ownReadiness = readiness?.debaters.find(
    (p) => p.identity === join.participantIdentity,
  );
  const bothReady =
    readiness?.debaters.length === 2 &&
    readiness.debaters.every(
      (p) =>
        p.ready &&
        participants.some(
          (participant) =>
            participant.identity === p.identity &&
            publishes(participant, join) &&
            sideOf(participant, join) === String(p.sideIndex),
        ),
    );
  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        {([0, 1] as const).map((side) => {
          const debater = readiness?.debaters.find((p) => p.sideIndex === side);
          return (
            <Badge
              key={side}
              variant={debater?.ready ? "default" : "secondary"}
            >
              {debater?.displayName ?? `Debater ${side + 1}`}:{" "}
              {debater?.ready ? "Ready" : "Not ready"}
            </Badge>
          );
        })}
        {join.role === "debater" ? (
          <Button
            type="button"
            variant="outline"
            aria-pressed={ownReadiness?.ready ?? false}
            disabled={!connected || !ownReadiness || changingReadiness}
            onClick={() => onReady(!ownReadiness?.ready)}
          >
            {changingReadiness
              ? "Updating readiness…"
              : ownReadiness?.ready
                ? "Not Ready"
                : "Ready"}
          </Button>
        ) : null}
      </div>
      {isLobbyHost ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={
              !connected ||
              starting ||
              changingReadiness ||
              debaterCount !== 2 ||
              !hasSpectator ||
              !bothReady
            }
            type="button"
            onClick={onStart}
          >
            {starting ? "Starting…" : "Start debate"}
          </Button>
          {children}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          Waiting for the host to start.
        </p>
      )}
      {!bothReady ? (
        <p className="text-sm text-muted-foreground">
          Both debaters must be ready before the round can start.
        </p>
      ) : null}
    </div>
  );
}

function ParticipantRoster({
  join,
  onChangeRole,
  onPrivateLobbyNotFound,
}: {
  join: JoinResult;
  onChangeRole: ChangeRole;
  onPrivateLobbyNotFound: (cause: unknown) => boolean;
}) {
  const participants = useRoomParticipants(join);
  const debatersBySide = assignDebaters(participants, join);
  const spectators = participants.filter(
    (participant) => !publishes(participant, join),
  );
  spectators.sort(
    (first, second) =>
      Number(isHost(second, join)) - Number(isHost(first, join)),
  );
  const viewerIsDebater = join.role === "debater";
  const canChangeRole = join.state === "WAITING";
  const viewer = participants.find((participant) =>
    isViewer(participant, join),
  );
  const viewerName = (viewer && displayNameOf(viewer, join)) ?? "";
  const [claimedSide, setClaimedSide] = useState<0 | 1>();
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string>();

  function nameOf(participant: RoomParticipant) {
    const name =
      displayNameOf(participant, join) ||
      (publishes(participant, join) ? "Debater" : "Spectator");
    return isViewer(participant, join) ? `${name} (you)` : name;
  }

  async function changeRole(input: JoinInput) {
    if (!canChangeRole) return;
    setChanging(true);
    setError(undefined);
    try {
      const message = await onChangeRole(input);
      if (message) setError(message);
    } catch (cause) {
      if (onPrivateLobbyNotFound(cause)) return;
      setError(
        cause instanceof ApiError
          ? cause.message
          : "Your role could not be changed. Try again.",
      );
    } finally {
      setChanging(false);
      setClaimedSide(undefined);
    }
  }

  function claimSide(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (claimedSide === undefined) return;
    const displayName = new FormData(event.currentTarget).get("displayName");
    if (typeof displayName !== "string" || !displayName.trim()) return;
    void changeRole({
      displayName: displayName.trim(),
      intent: "debater",
      sideIndex: claimedSide,
    });
  }

  return (
    <section aria-label="Participants" className="grid gap-3">
      <div className="grid grid-cols-2 gap-6">
        <section aria-labelledby="debaters-heading" className="min-w-0">
          <h2
            className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
            id="debaters-heading"
          >
            <span>Debaters</span>{" "}
            <span className="tabular-nums">{debatersBySide.size} of 2</span>
          </h2>
          <ul className="mt-2 grid gap-1.5">
            {join.sides.map((side, index) => {
              const sideIndex = index === 0 ? 0 : 1;
              const participant = debatersBySide.get(sideIndex);
              const isOwnSide =
                participant !== undefined && isViewer(participant, join);

              return (
                <li
                  className={
                    "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 " +
                    sideTints[sideIndex]
                  }
                  key={side}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {participant ? nameOf(participant) : "Open"}
                    </p>
                    <p className="truncate text-xs opacity-80">{side}</p>
                  </div>
                  {participant && isHost(participant, join) ? (
                    <span className="text-xs text-muted-foreground">Host</span>
                  ) : null}
                  {!participant && !viewerIsDebater && canChangeRole ? (
                    <Button
                      className={
                        sideIndex === 0
                          ? "bg-emerald-100 text-emerald-900 hover:bg-emerald-200"
                          : "bg-red-100 text-red-900 hover:bg-red-200"
                      }
                      disabled={changing}
                      size="xs"
                      type="button"
                      variant="secondary"
                      onClick={() => setClaimedSide(sideIndex)}
                    >
                      Debate<span className="sr-only">: {side}</span>
                    </Button>
                  ) : null}
                  {isOwnSide && canChangeRole ? (
                    <Button
                      disabled={changing}
                      size="xs"
                      type="button"
                      variant="secondary"
                      onClick={() => void changeRole({ intent: "spectator" })}
                    >
                      Spectate
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
        <section aria-labelledby="spectators-heading" className="min-w-0">
          <h2
            className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
            id="spectators-heading"
          >
            <span>Spectators</span>{" "}
            <span className="tabular-nums">{spectators.length}</span>
          </h2>
          {spectators.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">
              No spectators yet.
            </p>
          ) : (
            <ul className="mt-2 grid max-h-28 gap-1 overflow-y-auto text-sm">
              {spectators.map((participant) => (
                <li
                  className="flex min-w-0 items-center gap-2 rounded-md bg-sky-50 px-2 py-1 text-sky-950"
                  key={participant.identity}
                >
                  <span className="truncate">{nameOf(participant)}</span>
                  {isHost(participant, join) ? (
                    <span className="text-xs text-muted-foreground">Host</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <Dialog
        open={canChangeRole && claimedSide !== undefined}
        onOpenChange={(open) => {
          if (!open) setClaimedSide(undefined);
        }}
      >
        <DialogContent>
          {claimedSide !== undefined ? (
            <form className="grid gap-4" onSubmit={claimSide}>
              <DialogHeader>
                <DialogTitle className="font-editorial text-xl">
                  Debate this topic
                </DialogTitle>
                <DialogDescription>{join.topicTitle}</DialogDescription>
              </DialogHeader>
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">
                  Your position
                </p>
                <p className="font-medium">{join.sides[claimedSide]}</p>
              </div>
              <div>
                <label className="sr-only" htmlFor="room-display-name">
                  Display name
                </label>
                <Input
                  autoComplete="nickname"
                  defaultValue={
                    viewerName && viewerName !== "Spectator"
                      ? viewerName
                      : undefined
                  }
                  id="room-display-name"
                  maxLength={40}
                  name="displayName"
                  pattern=".*\S.*"
                  placeholder="Display name"
                  required
                  title="Enter a display name."
                />
              </div>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setClaimedSide(undefined)}
                >
                  Cancel
                </Button>
                <Button disabled={changing} type="submit">
                  Debate
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

type AudienceTab = "vote" | "participants";

function RoundVotePanel({
  canVote,
  voting,
  votingClosed,
  onVote,
  join,
}: {
  canVote: boolean;
  voting: VotingStatus;
  votingClosed: boolean;
  onVote: (status: VotingStatus) => void;
  join: JoinResult;
}) {
  const { sides } = join;
  const [isVoting, setIsVoting] = useState(false);
  const votePending = useRef(false);
  const [voteFeedback, setVoteFeedback] = useState<string>();
  const [error, setError] = useState<string>();
  const voteSequence = useRef(0);
  useEffect(
    () => () => {
      voteSequence.current += 1;
    },
    [],
  );
  const rawVote = voting.selectedVote;
  const selectedVote =
    canVote && (rawVote === "0" || rawVote === "1") ? rawVote : undefined;
  const voteCounts = voting.voteCounts ?? [0, 0];
  const voteTotal = voteCounts.reduce((total, count) => total + count, 0);

  async function vote(value: readonly string[]) {
    if (
      !canVote ||
      votingClosed ||
      !voting.roundId ||
      !voting.votingEndsAt ||
      Date.now() >= Date.parse(voting.votingEndsAt) ||
      votePending.current
    )
      return;
    const choice = value[0] === "0" || value[0] === "1" ? value[0] : null;
    const sequence = ++voteSequence.current;
    votePending.current = true;
    setVoteFeedback(undefined);

    setError(undefined);
    setIsVoting(true);
    try {
      const result = await submitVote(join.topicId, {
        lobbyId: join.lobbyId,
        token: join.token,
        roundId: voting.roundId,
        choice,
      });
      if (sequence !== voteSequence.current) return;
      onVote(result);
      setVoteFeedback(
        choice === null ? "Your vote was removed." : "Your vote was received.",
      );
    } catch {
      if (sequence === voteSequence.current)
        setError("Your vote could not be recorded.");
    } finally {
      if (sequence === voteSequence.current) {
        votePending.current = false;
        setIsVoting(false);
      }
    }
  }

  return (
    <section className="grid gap-3">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-editorial text-lg font-semibold">
            Audience vote
          </h2>
          {votingClosed ? (
            <span className="text-sm text-muted-foreground">
              Voting is closed
            </span>
          ) : join.state === "VOTING" && voting.votingEndsAt ? (
            <RoundCountdown
              endsAt={voting.votingEndsAt}
              label="Voting time remaining"
            />
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          {votingClosed
            ? "Voting has ended. Results are final."
            : canVote
              ? "Vote for the debater who presented the stronger argument. Tap again to undo."
              : "Audience votes appear here as spectators choose the stronger argument."}
        </p>
      </div>
      {votingClosed && voting.results ? (
        <section
          aria-label="Round results"
          className="grid gap-3 rounded-lg border p-3"
        >
          <h3 className="font-editorial text-lg font-semibold">
            Round results
          </h3>
          <output className="font-medium" aria-live="polite">
            {voting.results.winningSide === null
              ? "The round is a tie."
              : `${voting.results.debaters[voting.results.winningSide].name} wins the round.`}
          </output>
          <dl className="grid gap-2">
            {voting.results.debaters.map((debater, index) => (
              <div
                className="flex items-center justify-between gap-3"
                key={index}
              >
                <dt>
                  <span className="font-medium">{debater.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {sides[index]}
                  </span>
                </dt>
                <dd className="tabular-nums">
                  {debater.votes} {debater.votes === 1 ? "vote" : "votes"}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : canVote ? (
        <ToggleGroup
          className="flex w-full gap-2"
          disabled={isVoting || votingClosed || !voting.votingEndsAt}
          value={selectedVote ? [selectedVote] : []}
          onValueChange={(value) => void vote(value)}
        >
          {sides.map((side, index) => (
            <ToggleGroupItem
              className={voteSurface + " " + voteSurfaceColors[index]}
              key={side}
              style={{ flexGrow: (voteCounts[index] ?? 0) + 1 }}
              value={String(index)}
            >
              <span className="min-w-0 leading-tight [overflow-wrap:anywhere]">
                {side}
              </span>
              <span className="shrink-0 tabular-nums">
                {voteCounts[index]} {voteCounts[index] === 1 ? "vote" : "votes"}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : (
        <dl
          className="flex w-full gap-2 text-sm"
          title={
            join.role === "debater"
              ? "Only spectators can vote."
              : votingClosed
                ? "Voting is closed"
                : join.state === "VOTING"
                  ? "You are not eligible to vote this round."
                  : "Voting opens when the round ends."
          }
        >
          {sides.map((side, index) => (
            <div
              className={voteSurface + " " + voteSurfaceColors[index]}
              key={side}
              style={{ flexGrow: (voteCounts[index] ?? 0) + 1 }}
            >
              <dt className="min-w-0 leading-tight [overflow-wrap:anywhere]">
                {side}
              </dt>
              <dd className="shrink-0 font-medium tabular-nums">
                {voteCounts[index]} {voteCounts[index] === 1 ? "vote" : "votes"}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {votingClosed && !voting.results ? (
        <output aria-live="polite">Loading round results…</output>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {voteTotal}
        {voteTotal === 1 ? " spectator vote" : " spectator votes"}
      </p>
      {(isVoting || voteFeedback) && (
        <output aria-live="polite">
          {isVoting ? "Submitting vote…" : voteFeedback}
        </output>
      )}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}

function AudiencePanel({
  chatMessages,
  onChatMessage,
  activeTab,
  canVote,
  voting,
  votingClosed,
  onVote,
  join,
  onChangeRole,
  onPrivateLobbyNotFound,
  onTabChange: setActiveTab,
  lobbyControls,
}: {
  chatMessages: ChatMessage[];
  onChatMessage: (message: ChatMessage) => void;
  activeTab: AudienceTab;
  lobbyControls: ReactNode;
  canVote: boolean;
  voting: VotingStatus;
  votingClosed: boolean;
  onVote: (status: VotingStatus) => void;
  join: JoinResult;
  onChangeRole: ChangeRole;
  onPrivateLobbyNotFound: (cause: unknown) => boolean;
  onTabChange: (tab: AudienceTab) => void;
}) {
  const { participantIdentity } = join;
  const participants = useRoomParticipants(join);
  const debaterCount = assignDebaters(participants, join).size;
  const spectators = participants.filter((p) => !publishes(p, join));

  return (
    <aside className="flex min-h-0 min-w-0 flex-col bg-background">
      <section className="bg-primary/5 px-4 py-3">
        <dl className="grid grid-cols-2 gap-6">
          <div>
            <dt className="text-xs text-muted-foreground">Sides filled</dt>
            <dd className="font-editorial text-2xl font-semibold">
              {debaterCount} of 2
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Spectators</dt>
            <dd className="font-editorial text-2xl font-semibold">
              {spectators.length}
            </dd>
          </div>
        </dl>
        {lobbyControls}
      </section>

      <div
        aria-label="Audience views"
        className="grid shrink-0 grid-cols-2 border-b px-4"
        role="tablist"
      >
        <button
          aria-controls="audience-tab-panel"
          aria-selected={activeTab === "vote"}
          className={
            "border-b-2 px-3 py-2 text-sm font-medium " +
            (activeTab === "vote"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground")
          }
          id="audience-vote-tab"
          role="tab"
          tabIndex={activeTab === "vote" ? 0 : -1}
          type="button"
          onClick={() => setActiveTab("vote")}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
              event.preventDefault();
              setActiveTab("participants");
              event.currentTarget.parentElement
                ?.querySelector<HTMLButtonElement>("#audience-participants-tab")
                ?.focus();
            }
          }}
        >
          Vote
        </button>
        <button
          aria-controls="audience-tab-panel"
          aria-selected={activeTab === "participants"}
          className={
            "border-b-2 px-3 py-2 text-sm font-medium " +
            (activeTab === "participants"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground")
          }
          id="audience-participants-tab"
          role="tab"
          tabIndex={activeTab === "participants" ? 0 : -1}
          type="button"
          onClick={() => setActiveTab("participants")}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
              event.preventDefault();
              setActiveTab("vote");
              event.currentTarget.parentElement
                ?.querySelector<HTMLButtonElement>("#audience-vote-tab")
                ?.focus();
            }
          }}
        >
          Participants{" "}
          <span className="tabular-nums">{participants.length}</span>
        </button>
      </div>
      <div
        aria-labelledby={`audience-${activeTab}-tab`}
        className="max-h-[40%] min-h-0 shrink-0 overflow-y-auto px-4 py-3"
        id="audience-tab-panel"
        role="tabpanel"
        tabIndex={0}
      >
        {activeTab === "participants" ? (
          <ParticipantRoster
            join={join}
            onChangeRole={onChangeRole}
            onPrivateLobbyNotFound={onPrivateLobbyNotFound}
          />
        ) : (
          <RoundVotePanel
            key={`${voting.roundId ?? "initial"}:${join.state}`}
            canVote={canVote}
            voting={voting}
            votingClosed={votingClosed}
            onVote={onVote}
            join={join}
          />
        )}
      </div>
      <RoomChat
        chatMessages={chatMessages}
        onChatMessage={onChatMessage}
        canSend={join.role === "spectator"}
        initialDisplayName={
          roomPreferences(join.topicId).displayName ??
          (join.displayName === "Spectator" ? undefined : join.displayName)
        }
        lobbyId={join.lobbyId}
        participantIdentity={participantIdentity}
        token={join.token}
        topicId={join.topicId}
      />
    </aside>
  );
}

export function RoundCountdown({
  endsAt,
  label = "Round time remaining",
}: {
  endsAt: string;
  label?: string;
}) {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const seconds = Math.max(0, Math.ceil((Date.parse(endsAt) - now) / 1000));
  const remaining = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <div
      className="grid justify-items-center gap-0.5"
      role="timer"
      aria-label={label}
    >
      <span className="text-xs text-muted-foreground">Time remaining</span>
      <span className="font-editorial text-2xl font-semibold tabular-nums sm:text-3xl">
        {remaining}
      </span>
    </div>
  );
}

function LeaveButton({
  join,
  leaving,
  onLeaving,
  onError,
  onPrivateLobbyNotFound,
}: {
  join: JoinResult;
  leaving: boolean;
  onLeaving: (leaving: boolean) => void;
  onError: (message: string) => void;
  onPrivateLobbyNotFound: (cause: unknown) => boolean;
}) {
  const room = useRoomContext();
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);
  const isCreator = join.isCreator && Boolean(join.lobbyName);

  async function leave() {
    setSubmitting(true);
    onLeaving(true);
    try {
      await room.disconnect();
      if (isCreator) {
        await closeLobby(join.topicId, join.lobbyId, join.token);
      } else {
        await leaveTopic(join.topicId, join.lobbyId, join.token);
      }
      forgetRoom(join.topicId);
      await navigate("/");
    } catch (cause) {
      if (onPrivateLobbyNotFound(cause)) return;
      onLeaving(false);
      setSubmitting(false);
      onError(
        cause instanceof Error
          ? cause.message
          : isCreator
            ? "The lobby could not be closed."
            : "The lobby could not be left.",
      );
    }
  }

  return (
    <Button
      aria-label={
        leaving || submitting
          ? isCreator
            ? "Closing lobby"
            : "Leaving lobby"
          : isCreator
            ? "Close lobby"
            : "Leave lobby"
      }
      className="size-12"
      title={isCreator ? "Close lobby" : "Leave lobby"}
      disabled={leaving || submitting}
      size="icon-lg"
      type="button"
      variant="destructive"
      onClick={() => void leave()}
    >
      <LogOutIcon aria-hidden="true" className="size-5" />
    </Button>
  );
}

function MediaPermissionGuard({
  failed,
  join,
}: {
  failed: boolean;
  join: JoinResult;
}) {
  const room = useRoomContext();
  const navigate = useNavigate();
  const handled = useRef(false);

  useEffect(() => {
    if (!failed || handled.current) return;
    handled.current = true;
    forgetRoom(join.topicId);

    void (async () => {
      await room.disconnect();
      await leaveTopic(join.topicId, join.lobbyId, join.token).catch(() => {});
      await navigate("/", {
        replace: true,
        state: { mediaPermissionFailure: true },
      });
    })();
  }, [failed, join.lobbyId, join.token, join.topicId, navigate, room]);

  return null;
}

function SessionRestorer({ join }: { join: JoinResult }) {
  const room = useRoomContext();
  const connection = useConnectionState();
  const restored = useRef(false);

  useEffect(() => {
    if (connection !== ConnectionState.Connected || restored.current) return;
    restored.current = true;
    if (join.role !== "spectator") return;
    const preferences = roomPreferences(join.topicId);
    void (async () => {
      try {
        if (preferences.displayName) {
          await room.localParticipant.setName(preferences.displayName);
        }
      } catch {
        // The spectator can enter their name again.
      }
    })();
  }, [connection, join.role, join.topicId, room]);

  return null;
}

export function DebateExperience({ join: initialJoin }: { join: JoinResult }) {
  const [join, setJoin] = useState(initialJoin);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const rememberChatMessage = useCallback((message: ChatMessage) => {
    setChatMessages((current) =>
      current.some((item) => item.id === message.id)
        ? current
        : [...current, message],
    );
  }, []);

  const navigate = useNavigate();
  const [roomError, setRoomError] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaving) rememberRoom(join);
  }, [join, leaving]);
  const [privateLobbyClosed, setPrivateLobbyClosed] = useState(false);
  const [mediaPermissionFailed, setMediaPermissionFailed] = useState(false);
  const [startingDebate, setStartingDebate] = useState(false);
  const [readiness, setReadiness] = useState<DebaterReadiness>();
  const [changingReadiness, setChangingReadiness] = useState(false);
  const readinessPending = useRef(false);
  const [roundSettingsOpen, setRoundSettingsOpen] = useState(false);
  const [topicDialogOpen, setTopicDialogOpen] = useState(false);
  const [endMode, setEndMode] = useState(
    () =>
      roomPreferences(initialJoin.topicId, initialJoin.sessionId ?? null)
        .endMode ?? "manual",
  );
  const [durationMinutes, setDurationMinutes] = useState(
    () =>
      roomPreferences(initialJoin.topicId, initialJoin.sessionId ?? null)
        .durationMinutes ?? 5,
  );
  const [preparingRound, setPreparingRound] = useState(false);
  const [prepareRetry, setPrepareRetry] = useState<string | null>(null);
  const preparePending = useRef(false);
  const [roundEndsAt, setRoundEndsAt] = useState<string | null>();
  const [voting, setVoting] = useState<VotingStatus>({});
  const [currentPrompt, setCurrentPrompt] = useState<RoundPrompt>();
  const currentRound = useRef({ id: voting.roundId, state: join.state });
  useEffect(() => {
    currentRound.current = { id: voting.roundId, state: join.state };
  }, [voting.roundId, join.state]);

  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!voting.votingEndsAt) return undefined;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, Date.parse(voting.votingEndsAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [voting.votingEndsAt]);
  const votingClosed =
    join.state === "ENDED" ||
    !!voting.results ||
    (join.state === "VOTING" &&
      (voting.votingEndsAt === null ||
        (!!voting.votingEndsAt && now >= Date.parse(voting.votingEndsAt))));
  const [endingRound, setEndingRound] = useState(false);
  const endPending = useRef(false);
  const startPending = useRef(false);
  async function endActiveRound() {
    if (
      endPending.current ||
      join.state !== "DEBATE_IN_PROGRESS" ||
      !voting.roundId ||
      roundEndsAt !== null
    )
      return;
    endPending.current = true;
    setEndingRound(true);
    setRoomError(undefined);
    try {
      const result = await endRound(join.topicId, {
        roundId: voting.roundId,
        lobbyId: join.lobbyId,
        token: join.token,
      });
      if (
        currentRound.current.id === voting.roundId &&
        currentRound.current.state === "DEBATE_IN_PROGRESS"
      ) {
        updateLobbyState(result.state);
      }
    } catch (cause) {
      if (!onPrivateLobbyNotFound(cause))
        setRoomError(
          cause instanceof Error
            ? cause.message
            : "The round could not be ended. Try again.",
        );
    } finally {
      endPending.current = false;
      setEndingRound(false);
    }
  }
  // Kept outside the room, which remounts when a role change issues a new token.
  const [audienceTab, setAudienceTab] = useState<AudienceTab>("vote");
  const isDebater = join.role === "debater";
  const [joinedBeforeVoting] = useState(() => join.state !== "VOTING");
  const eligibleToVote = join.voteEligible ?? joinedBeforeVoting;
  const onPrivateLobbyNotFound = useCallback(
    (cause: unknown) => {
      if (!isPrivateLobbyNotFound(cause)) return false;
      forgetRoom(join.topicId);
      setLeaving(true);
      if (join.isCreator) {
        void navigate("/", { replace: true });
      } else {
        setPrivateLobbyClosed(true);
      }
      return true;
    },
    [join.isCreator, join.topicId, navigate],
  );
  const updateLobbyState = useCallback((state: LobbyState) => {
    if (state === "DEBATE_IN_PROGRESS") setVoting({});
    setJoin((current) =>
      current.state === state ? current : { ...current, state },
    );
  }, []);
  const updateLobbyStatus = useCallback(
    (status: {
      hostIdentity: string | null;
      state: LobbyState;
      currentPrompt?: RoundPrompt;
      readiness?: DebaterReadiness;
      roundEndsAt?: string | null;
      roundId?: string | null;
      votingEndsAt?: string | null;
      voteCounts?: [number, number];
      selectedVote?: "0" | "1" | null;
      results?: RoundResults | null;
      voteEligible?: boolean;
    }) => {
      setReadiness(status.readiness);
      setRoundEndsAt(status.roundEndsAt);
      if (status.currentPrompt) setCurrentPrompt(status.currentPrompt);
      setVoting(status);
      setNow(Date.now());
      setJoin((current) => ({
        ...current,
        hostIdentity: status.hostIdentity,
        state: status.state,
        ...(status.currentPrompt
          ? {
              topicTitle: status.currentPrompt.title,
              sides: status.currentPrompt.sides,
            }
          : {}),
        ...(status.voteEligible !== undefined
          ? { voteEligible: status.voteEligible }
          : {}),
      }));
    },
    [],
  );

  async function changeReadiness(ready: boolean) {
    if (!readiness || readinessPending.current || join.state !== "WAITING")
      return;
    readinessPending.current = true;
    setChangingReadiness(true);
    setRoomError(undefined);
    try {
      const result = await setDebaterReadiness(join.topicId, {
        lobbyId: join.lobbyId,
        token: join.token,
        roundId: readiness.roundId,
        version: readiness.version,
        ready,
      });
      setReadiness((current) =>
        current?.version === result.version ? result : current,
      );
    } catch (cause) {
      if (!onPrivateLobbyNotFound(cause))
        setRoomError(
          cause instanceof Error
            ? cause.message
            : "Readiness could not be updated. Try again.",
        );
    } finally {
      readinessPending.current = false;
      setChangingReadiness(false);
    }
  }

  async function prepareRound() {
    const targetRoundId = prepareRetry ?? voting.roundId;
    if (preparePending.current || !targetRoundId) return;
    preparePending.current = true;
    setPreparingRound(true);
    setRoomError(undefined);
    try {
      await prepareNextRoundRequest(join.topicId, {
        lobbyId: join.lobbyId,
        token: join.token,
        roundId: targetRoundId,
      });
      setPrepareRetry(null);
      if (
        currentRound.current.id === targetRoundId &&
        (currentRound.current.state === "ENDED" ||
          currentRound.current.state === "WAITING")
      ) {
        setRoundEndsAt(null);
        setVoting({
          roundId: targetRoundId,
          votingEndsAt: null,
          voteCounts: [0, 0],
          selectedVote: null,
          results: null,
          voteEligible: false,
        });
        setJoin((current) => ({
          ...current,
          state: "WAITING",
          voteEligible: undefined,
        }));
        updateRoomPreferences(join.topicId, { vote: undefined });
      }
    } catch (cause) {
      if (onPrivateLobbyNotFound(cause)) return;
      if (currentRound.current.id !== targetRoundId) return;
      if (cause instanceof ApiError && cause.status === 503)
        setPrepareRetry(targetRoundId);
      setRoomError(
        cause instanceof Error
          ? cause.message
          : "The next round could not be prepared. Try again.",
      );
    } finally {
      preparePending.current = false;
      setPreparingRound(false);
    }
  }

  async function startDebate() {
    if (startPending.current) return;
    if (
      endMode === "timer" &&
      (!Number.isInteger(durationMinutes) ||
        durationMinutes < 1 ||
        durationMinutes > 60)
    ) {
      setRoomError("Choose a whole number of minutes between 1 and 60.");
      return;
    }
    const requestedRoundId = voting.roundId ?? null;
    startPending.current = true;
    setStartingDebate(true);
    setRoomError(undefined);
    try {
      const result = await startDebateRequest(join.topicId, {
        ...(endMode === "timer"
          ? { durationSeconds: durationMinutes * 60 }
          : {}),
        lobbyId: join.lobbyId,
        token: join.token,
        roundId: requestedRoundId,
      });
      if (
        (currentRound.current.id ?? null) === requestedRoundId &&
        currentRound.current.state === "WAITING"
      ) {
        updateLobbyState(result.state);
      }
    } catch (cause) {
      if (onPrivateLobbyNotFound(cause)) return;
      setRoomError(
        cause instanceof ApiError
          ? cause.message
          : "The debate could not be started. Try again.",
      );
    } finally {
      startPending.current = false;
      setStartingDebate(false);
    }
  }

  // A role change is a fresh join in the same lobby: the backend re-checks
  // availability and verifies the old token to preserve the participant identity.
  // Reconnecting with new grants keeps the host recognizable to every viewer.
  async function changeRole(input: JoinInput) {
    const result = await joinTopic(join.topicId, {
      ...input,
      lobbyId: join.lobbyId,
      previousToken: join.token,
    });
    if ("code" in result) return result.message;

    const previous = join;
    setRoomError(undefined);
    if (result.role === "debater") {
      updateRoomPreferences(join.topicId, { vote: undefined });
    }
    setReadiness(undefined);
    setJoin({
      ...result,
      isCreator: previous.isCreator,
      joinCode: previous.joinCode,
    });
    if (previous.participantIdentity !== result.participantIdentity)
      void leaveTopic(previous.topicId, previous.lobbyId, previous.token).catch(
        () => {},
      );
    return undefined;
  }

  return (
    <main className="grid h-svh min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-muted/30">
      <LiveKitRoom
        key={join.token}
        audio={isDebater}
        connect={!leaving}
        serverUrl={join.livekitUrl}
        style={{ display: "contents" }}
        token={join.token}
        video={isDebater ? VIDEO_CAPTURE_720P : false}
        onError={(error) => setRoomError(error.message)}
        onMediaDeviceFailure={() => {
          if (!isDebater) return;
          setLeaving(true);
          setMediaPermissionFailed(true);
        }}
      >
        <MediaPermissionGuard failed={mediaPermissionFailed} join={join} />
        <SessionRestorer join={join} />
        <Dialog open={privateLobbyClosed}>
          <DialogContent showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>The lobby was closed</DialogTitle>
              <DialogDescription>
                This lobby is no longer available.
              </DialogDescription>
            </DialogHeader>
            <Button
              type="button"
              onClick={() => void navigate("/", { replace: true })}
            >
              Go to home
            </Button>
          </DialogContent>
        </Dialog>
        <header className="grid min-w-0 grid-cols-1 items-center gap-3 bg-[#fbfcfe] px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-6 sm:px-6">
          <div className="min-w-0">
            <p className="font-editorial text-base font-semibold text-primary">
              {PRODUCT.name}
            </p>
            <h1 className="font-editorial text-xl leading-snug font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-2xl">
              {join.topicTitle}
            </h1>
            {join.lobbyName && join.lobbyName !== join.topicTitle ? (
              <p className="text-sm text-muted-foreground">
                Lobby: {join.lobbyName}
              </p>
            ) : null}
            {join.state === "DEBATE_IN_PROGRESS" ? (
              <p className="col-span-full text-sm text-muted-foreground sm:row-start-3">
                Debate in progress ...
              </p>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-end justify-self-end gap-1 sm:gap-2">
            <ParticipantStatus
              join={join}
              onPrivateLobbyNotFound={onPrivateLobbyNotFound}
              onStatus={updateLobbyStatus}
            />
            <InvitationTools join={join} />
            {join.state === "WAITING" ? (
              <DevicePreview className="size-12" />
            ) : null}
            <LeaveButton
              join={join}
              leaving={leaving}
              onLeaving={setLeaving}
              onError={setRoomError}
              onPrivateLobbyNotFound={onPrivateLobbyNotFound}
            />
          </div>
          {join.state === "VOTING" || join.state === "ENDED" ? (
            <output
              aria-live="polite"
              className="text-sm text-muted-foreground"
            >
              {votingClosed
                ? "Voting is closed"
                : !isDebater && !eligibleToVote
                  ? "Voting is in progress. You joined after voting opened and cannot vote this round."
                  : "Audience voting is open"}
            </output>
          ) : null}
          {roomError ? (
            <Alert className="col-span-full" variant="destructive">
              <AlertDescription>{roomError}</AlertDescription>
            </Alert>
          ) : null}
        </header>

        <div className="grid min-h-0 min-w-0 grid-rows-[minmax(10rem,26svh)_minmax(0,1fr)] sm:grid-rows-[minmax(12rem,36svh)_minmax(0,1fr)] lg:grid-cols-[minmax(0,2fr)_minmax(20rem,1fr)] lg:grid-rows-1">
          <DebateVideos join={join} />
          <AudiencePanel
            chatMessages={chatMessages}
            onChatMessage={rememberChatMessage}
            lobbyControls={
              <>
                <LobbyStatus
                  readiness={readiness}
                  changingReadiness={changingReadiness}
                  onReady={(ready) => void changeReadiness(ready)}
                  join={join}
                  onStart={() => void startDebate()}
                  starting={startingDebate}
                >
                  <Dialog
                    open={topicDialogOpen}
                    onOpenChange={setTopicDialogOpen}
                  >
                    <DialogTrigger
                      render={<Button type="button" variant="secondary" />}
                    >
                      Change topic
                    </DialogTrigger>
                    <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-3xl">
                      <DialogHeader>
                        <DialogTitle>Change topic</DialogTitle>
                        <DialogDescription>
                          Choose a preset or write a new question and sides. The
                          saved topic is shared with everyone in this lobby.
                        </DialogDescription>
                      </DialogHeader>
                      <RoundPromptEditor
                        prompt={
                          currentPrompt ?? {
                            title: join.topicTitle,
                            sides: join.sides,
                            category: "Miscellaneous",
                          }
                        }
                        topicId={join.topicId}
                        lobbyId={join.lobbyId}
                        token={join.token}
                        roundId={voting.roundId ?? null}
                        onSaved={() => {
                          setReadiness(undefined);
                          setTopicDialogOpen(false);
                        }}
                      />
                    </DialogContent>
                  </Dialog>
                  <Dialog
                    open={roundSettingsOpen}
                    onOpenChange={setRoundSettingsOpen}
                  >
                    <DialogTrigger
                      render={<Button type="button" variant="secondary" />}
                    >
                      Round settings
                    </DialogTrigger>
                    <span className="text-sm text-muted-foreground">
                      {endMode === "timer"
                        ? `${durationMinutes} minute timer`
                        : "Manual ending"}
                    </span>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>Round settings</DialogTitle>
                        <DialogDescription>
                          End the round manually or set a timer. The timer
                          begins when you start the debate.
                        </DialogDescription>
                      </DialogHeader>
                      <form
                        className="grid gap-4"
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (
                            endMode === "timer" &&
                            (!Number.isInteger(durationMinutes) ||
                              durationMinutes < 1 ||
                              durationMinutes > 60)
                          )
                            return;
                          updateRoomPreferences(join.topicId, {
                            endMode,
                            durationMinutes,
                          });
                          setRoundSettingsOpen(false);
                        }}
                      >
                        <div className="mt-2 grid gap-3 pb-1">
                          <div className="grid gap-1.5">
                            <label htmlFor="round-end-mode">End round by</label>
                            <select
                              id="round-end-mode"
                              className="h-10 rounded-lg border border-input bg-background px-3 text-sm"
                              value={endMode}
                              onChange={(event) =>
                                setEndMode(
                                  event.target.value === "timer"
                                    ? "timer"
                                    : "manual",
                                )
                              }
                            >
                              <option value="manual">End round button</option>
                              <option value="timer">Timer</option>
                            </select>
                          </div>
                          {endMode === "timer" && (
                            <div className="grid gap-1.5">
                              <label htmlFor="round-duration">
                                Round duration in minutes
                              </label>
                              <Input
                                id="round-duration"
                                aria-describedby="round-duration-help"
                                type="number"
                                required
                                min={1}
                                max={60}
                                step={1}
                                value={durationMinutes}
                                onChange={(event) =>
                                  setDurationMinutes(Number(event.target.value))
                                }
                              />
                              <span
                                id="round-duration-help"
                                className="text-xs text-muted-foreground"
                              >
                                Choose between 1 and 60 minutes. The timer
                                starts with the debate.
                              </span>
                            </div>
                          )}
                        </div>
                        <DialogFooter>
                          <Button type="submit">Done</Button>
                        </DialogFooter>
                      </form>
                    </DialogContent>
                  </Dialog>
                </LobbyStatus>
                {join.state === "DEBATE_IN_PROGRESS" && roundEndsAt ? (
                  <RoundCountdown endsAt={roundEndsAt} />
                ) : null}
                {join.state === "DEBATE_IN_PROGRESS" &&
                join.hostIdentity === join.participantIdentity &&
                roundEndsAt === null ? (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button
                      disabled={endingRound || !voting.roundId}
                      type="button"
                      onClick={() => void endActiveRound()}
                    >
                      {endingRound ? "Ending round…" : "End round"}
                    </Button>
                  </div>
                ) : null}
                {join.state === "ENDED" ||
                (prepareRetry &&
                  voting.roundId === prepareRetry &&
                  join.state === "WAITING") ? (
                  <PrepareNextRound
                    isHost={join.hostIdentity === join.participantIdentity}
                    pending={preparingRound}
                    ready={!!voting.roundId}
                    retry={!!prepareRetry}
                    onPrepare={() => void prepareRound()}
                  />
                ) : null}
              </>
            }
            voting={voting}
            votingClosed={votingClosed}
            onVote={setVoting}
            activeTab={audienceTab}
            canVote={
              !isDebater &&
              (voting.voteEligible ?? eligibleToVote) &&
              join.state === "VOTING"
            }
            onTabChange={setAudienceTab}
            join={join}
            onChangeRole={changeRole}
            onPrivateLobbyNotFound={onPrivateLobbyNotFound}
          />
          <RoomAudioRenderer />
        </div>
      </LiveKitRoom>
    </main>
  );
}

export default function Debate() {
  const actionResult = useActionData<typeof clientAction>();
  const { topicId } = useParams();
  const saved = topicId ? recalledRoom(topicId) : undefined;
  const location = useLocation();
  const handoff =
    typeof location.state === "object" &&
    location.state !== null &&
    "joinResult" in location.state
      ? joinResultSchema.safeParse(location.state.joinResult)
      : undefined;
  const incoming = handoff?.success ? handoff.data : actionResult;
  const result =
    saved &&
    (!incoming ||
      (!("code" in incoming) &&
        incoming.participantIdentity === saved.participantIdentity &&
        incoming.lobbyId === saved.lobbyId &&
        incoming.sessionId === saved.sessionId))
      ? saved
      : incoming;
  if (!result) return <Navigate to="/" replace />;

  if ("code" in result) return <Navigate to="/" replace />;

  return (
    <DebateExperience
      join={result}
      key={`${result.participantIdentity}:${result.sessionId ?? "legacy"}`}
    />
  );
}
