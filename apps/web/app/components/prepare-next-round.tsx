import { Button } from "./ui/button";

export function PrepareNextRound({
  isHost,
  pending,
  ready,
  retry,
  onPrepare,
}: {
  isHost: boolean;
  pending: boolean;
  ready: boolean;
  retry: boolean;
  onPrepare: () => void;
}) {
  return (
    <section
      aria-label="Next round"
      className="mt-3 flex flex-wrap items-center gap-2"
    >
      {isHost ? (
        <Button type="button" disabled={pending || !ready} onClick={onPrepare}>
          {pending
            ? "Continuing to next round…"
            : retry
              ? "Retry next round"
              : "Continue to Next Round"}
        </Button>
      ) : null}
      <p className="text-sm text-muted-foreground">
        {isHost
          ? "Continue with this group. Change debaters while waiting."
          : "Waiting for the host to continue to the next round."}
      </p>
    </section>
  );
}
