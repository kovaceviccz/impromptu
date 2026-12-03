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
      className="col-span-full flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background p-3"
    >
      <p className="text-sm text-muted-foreground">
        {isHost
          ? "Continue in this lobby with the same participants. Debater positions can change while waiting."
          : "Waiting for the host to prepare the next round."}
      </p>
      {isHost ? (
        <Button type="button" disabled={pending || !ready} onClick={onPrepare}>
          {pending
            ? "Preparing next round…"
            : retry
              ? "Retry preparation"
              : "Prepare Next Round"}
        </Button>
      ) : null}
    </section>
  );
}
