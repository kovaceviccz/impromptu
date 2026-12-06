import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  roundPromptSchema,
  topicCategories,
  type TopicPrompt,
  type RoundPrompt,
} from "@impromptu/api/contracts";

import { changeRoundPrompt, getPrompts } from "~/api";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function RoundPromptEditor({
  prompt,
  topicId,
  lobbyId,
  token,
  roundId,
  onSaved,
}: {
  prompt: RoundPrompt;
  topicId: string;
  lobbyId: string;
  token: string;
  roundId: string | null;
  onSaved?: () => void;
}) {
  const id = useId();
  const [presets, setPresets] = useState<TopicPrompt[]>([]);
  const [libraryError, setLibraryError] = useState(false);
  const [libraryAttempt, setLibraryAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void getPrompts(controller.signal).then(
      (items) => {
        if (active) {
          setPresets(items);
          setLibraryError(false);
        }
      },
      () => {
        if (active) setLibraryError(true);
      },
    );
    return () => {
      active = false;
      controller.abort(
        `Prompt library request ${libraryAttempt} was superseded.`,
      );
    };
  }, [libraryAttempt]);
  const [draft, setDraft] = useState(prompt);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current) return;
    setSaved(false);
    const parsed = roundPromptSchema.safeParse(draft);
    if (!parsed.success) {
      setError(
        "Enter a prompt of up to 80 characters, two sides of up to 120 characters each, and a category.",
      );
      return;
    }
    saving.current = true;
    setPending(true);
    setError(undefined);
    try {
      await changeRoundPrompt(topicId, {
        lobbyId,
        token,
        roundId,
        prompt: parsed.data,
      });
      setSaved(true);
      onSaved?.();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The prompt could not be saved. Try again.",
      );
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void save(event)}
      aria-label="Round prompt"
      className="grid min-w-0 gap-3"
    >
      <fieldset
        disabled={pending}
        className="grid min-w-0 gap-3"
        onChange={() => setSaved(false)}
      >
        <legend className="mb-2 font-medium">Next round prompt</legend>
        <div className="grid min-w-0 gap-1.5">
          <label htmlFor={`${id}-preset`}>Choose a preset</label>
          <select
            id={`${id}-preset`}
            value={
              presets.find(
                (preset) =>
                  preset.title === draft.title &&
                  preset.sides[0] === draft.sides[0] &&
                  preset.sides[1] === draft.sides[1] &&
                  preset.category === draft.category,
              )?.id ?? ""
            }
            className="w-full min-w-0 rounded-lg border border-input bg-background p-2"
            onChange={(event) => {
              const preset = presets.find(
                (item) => item.id === event.target.value,
              );
              if (preset)
                setDraft({
                  title: preset.title,
                  sides: [preset.sides[0], preset.sides[1]],
                  category: preset.category,
                });
            }}
          >
            <option value="">Custom prompt</option>
            {presets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.title}
              </option>
            ))}
          </select>
        </div>
        {libraryError ? (
          <div className="grid gap-2">
            <p role="alert" className="text-sm text-destructive">
              The prompt library could not be loaded. You can still write a
              custom prompt.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => setLibraryAttempt((value) => value + 1)}
            >
              Retry loading prompts
            </Button>
          </div>
        ) : null}
        <label htmlFor={`${id}-title`} className="grid min-w-0 gap-1.5">
          <span>Prompt</span>
          <Input
            id={`${id}-title`}
            required
            maxLength={80}
            value={draft.title}
            onChange={(event) =>
              setDraft({ ...draft, title: event.target.value })
            }
          />
        </label>
        {([0, 1] as const).map((side) => (
          <label
            htmlFor={`${id}-side-${side}`}
            className="grid min-w-0 gap-1.5"
            key={side}
          >
            <span>
              {side === 0 ? "Affirmative position" : "Opposing position"}
            </span>
            <Input
              id={`${id}-side-${side}`}
              required
              maxLength={120}
              value={draft.sides[side]}
              onChange={(event) => {
                const sides: [string, string] = [...draft.sides];
                sides[side] = event.target.value;
                setDraft({ ...draft, sides });
              }}
            />
          </label>
        ))}
        <div className="grid min-w-0 gap-1.5">
          <label htmlFor={`${id}-category`}>Category</label>
          <select
            id={`${id}-category`}
            className="w-full min-w-0 rounded-lg border border-input bg-background p-2"
            value={draft.category}
            onChange={(event) => {
              const parsed = roundPromptSchema.shape.category.safeParse(
                event.target.value,
              );
              if (parsed.success) setDraft({ ...draft, category: parsed.data });
            }}
          >
            {topicCategories.map((category) => (
              <option key={category}>{category}</option>
            ))}
          </select>
        </div>
        <Button type="submit">
          {pending ? "Saving prompt…" : "Save prompt"}
        </Button>
      </fieldset>
      {saved ? <output>Prompt saved for this round.</output> : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}
