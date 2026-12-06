import { HistoryIcon } from "lucide-react";
import type { CompletedRound } from "@impromptu/api/contracts";

import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";

export function RoundHistory({
  rounds,
  error,
  onRetry,
}: {
  rounds: CompletedRound[] | undefined;
  error: boolean;
  onRetry: () => void;
}) {
  const label = `Round history${rounds?.length ? ` (${rounds.length})` : ""}`;
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            className="size-12 sm:w-auto sm:px-3"
            size="icon-lg"
            title={label}
            type="button"
            variant="secondary"
          />
        }
      >
        <HistoryIcon aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">{label}</span>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Round history</DialogTitle>
          <DialogDescription>
            Completed rounds in this lobby, from first to last. Expand a round
            to review its debaters and votes.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>
              Round history could not be loaded. Try again.
              {rounds?.length
                ? " Previously loaded rounds are still shown."
                : ""}
            </AlertDescription>
            <Button type="button" variant="outline" onClick={onRetry}>
              Retry round history
            </Button>
          </Alert>
        ) : rounds === undefined ? (
          <output>Loading round history…</output>
        ) : rounds.length === 0 ? (
          <p>No completed rounds yet. Finished rounds will appear here.</p>
        ) : null}
        {rounds?.length ? (
          <ol aria-label="Completed rounds" className="grid gap-3">
            {rounds.map((round, index) => (
              <li key={round.roundId}>
                <details className="rounded-lg border p-3">
                  <summary className="cursor-pointer font-medium [overflow-wrap:anywhere]">
                    Round {index + 1}: {round.prompt}
                  </summary>
                  <div className="mt-3 grid gap-3">
                    {round.winningSide === null ? (
                      <p className="font-medium">Tie</p>
                    ) : null}
                    <dl className="grid gap-2">
                      {round.debaters.map((debater, side) => (
                        <div className="flex justify-between gap-3" key={side}>
                          <dt className="min-w-0 [overflow-wrap:anywhere]">
                            <span className="font-medium">
                              {round.winningSide === side ? "Winner: " : ""}
                              {debater.name}
                            </span>
                            <span className="block text-muted-foreground">
                              {round.sides[side]}
                            </span>
                          </dt>
                          <dd className="shrink-0 tabular-nums">
                            {debater.votes}{" "}
                            {debater.votes === 1 ? "vote" : "votes"}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </details>
              </li>
            ))}
          </ol>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
