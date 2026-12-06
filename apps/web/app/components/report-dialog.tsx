import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { ReportButton } from "~/components/report-button";
import { Textarea } from "~/components/ui/textarea";
import { submitReport } from "../api";

const lobbyReportReasons = [
  "Inappropriate prompt",
  "Spam",
  "Scam or fraud",
  "Cheating",
  "Harassment",
  "Unsafe content",
  "Impersonation",
];

const userReportReasons = [
  "Hate speech",
  "Harassment",
  "Inappropriate username",
  "Spam",
  "Cheating",
  "Griefing or AFK",
  "Impersonation",
  "Other",
];

type ReportDialogProps = {
  targetType: "lobby" | "user";
  targetId: string;
  targetName: string;
  reasons: readonly string[];
  reportButtonSize?: "icon-xs" | "icon-lg";
  reportButtonVariant?: "ghost" | "secondary";
  reportButtonClassName?: string;
  reportIconClassName?: string;
};

function ReportDialog({
  targetType,
  targetId,
  targetName,
  reasons,
  reportButtonSize = "icon-xs",
  reportButtonVariant = "ghost",
  reportButtonClassName,
  reportIconClassName,
}: ReportDialogProps) {
  const [open, setOpen] = useState(false);
  const [selectedReason, setSelectedReason] = useState("");
  const [details, setDetails] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  function openDialog() {
    setSelectedReason("");
    setDetails("");
    setSubmitted(false);
    setError(undefined);
    setOpen(true);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <ReportButton
        className={reportButtonClassName}
        label={`Report ${targetType}: ${targetName}`}
        size={reportButtonSize}
        variant={reportButtonVariant}
        iconClassName={reportIconClassName}
        onClick={openDialog}
      />
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!selectedReason || submitting) return;
            setSubmitting(true);
            setError(undefined);
            void submitReport({
              targetType,
              targetId,
              targetName,
              reason: selectedReason,
              details,
            })
              .then(() => setSubmitted(true))
              .catch((cause: unknown) =>
                setError(
                  cause instanceof Error
                    ? cause.message
                    : "The report could not be submitted. Try again.",
                ),
              )
              .finally(() => setSubmitting(false));
          }}
        >
          <DialogHeader>
            <DialogTitle>Report {targetType}</DialogTitle>
            <DialogDescription>
              {submitted
                ? "Your report has been submitted."
                : `Why are you reporting "${targetName}"?`}
            </DialogDescription>
          </DialogHeader>
          {submitted ? (
            <output aria-live="polite">
              Thank you, your report has been submitted.
            </output>
          ) : (
            <div className="grid gap-4">
              {error ? (
                <p className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm font-medium">
                  Select a reason
                </legend>
                {reasons.map((reason) => (
                  <label
                    className="relative flex min-h-10 cursor-pointer items-center gap-3 rounded-lg bg-muted/60 px-3 py-2 text-sm font-medium transition-colors hover:bg-secondary has-checked:bg-primary/10 has-checked:text-primary has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
                    key={reason}
                  >
                    <input
                      checked={selectedReason === reason}
                      className="absolute inset-0 size-full cursor-pointer opacity-0"
                      name={`report-${targetType}-${targetId}`}
                      required
                      type="radio"
                      value={reason}
                      onChange={(event) =>
                        setSelectedReason(event.currentTarget.value)
                      }
                    />
                    {reason}
                  </label>
                ))}
              </fieldset>
              <label
                className="grid gap-1.5 text-sm"
                htmlFor={`report-details-${targetType}-${targetId}`}
              >
                Additional details (optional)
                <Textarea
                  id={`report-details-${targetType}-${targetId}`}
                  name={`report-details-${targetType}-${targetId}`}
                  placeholder="Share more context"
                  value={details}
                  onChange={(event) => setDetails(event.currentTarget.value)}
                />
              </label>
            </div>
          )}
          <DialogFooter>
            {submitted ? (
              <Button type="button" onClick={() => setOpen(false)}>
                Done
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setOpen(false)}
                >
                  Cancel
                </Button>
                <Button disabled={!selectedReason || submitting} type="submit">
                  {submitting ? "Submitting..." : "Submit report"}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LobbyReportDialog({
  topicId,
  topicTitle,
  reportButtonSize,
  reportButtonVariant,
  reportButtonClassName,
  reportIconClassName,
}: {
  topicId: string;
  topicTitle: string;
  reportButtonSize?: ReportDialogProps["reportButtonSize"];
  reportButtonVariant?: ReportDialogProps["reportButtonVariant"];
  reportButtonClassName?: string;
  reportIconClassName?: string;
}) {
  return (
    <ReportDialog
      reportButtonClassName={reportButtonClassName}
      reportButtonSize={reportButtonSize}
      reportButtonVariant={reportButtonVariant}
      reportIconClassName={reportIconClassName}
      targetId={topicId}
      targetName={topicTitle}
      targetType="lobby"
      reasons={lobbyReportReasons}
    />
  );
}

function UserReportDialog({
  userId,
  userName,
  reportButtonClassName,
}: {
  userId: string;
  userName: string;
  reportButtonClassName?: string;
}) {
  return (
    <ReportDialog
      reportButtonClassName={reportButtonClassName}
      targetId={userId}
      targetName={userName}
      targetType="user"
      reasons={userReportReasons}
    />
  );
}

export { LobbyReportDialog, UserReportDialog };
