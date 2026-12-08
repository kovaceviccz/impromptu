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
          {pending ? "Preparing…" : retry ? "Retry next round" : "Next round"}
        </Button>
      ) : null}
      {!isHost ? (
        <output className="text-xs text-muted-foreground">
          Waiting for next round.
        </output>
      ) : null}
    </section>
  );
}
