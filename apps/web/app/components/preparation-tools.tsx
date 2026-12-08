import { NotebookPenIcon } from "lucide-react";
import { usePreparationLibrary } from "~/lib/preparation-library";
import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "~/components/ui/dialog";
import {
  evidenceListSchema,
  notesSchema,
  type Note,
  type Evidence,
} from "~/lib/local-library";

export function PreparationTools({
  iconOnly = false,
  className,
}: {
  iconOnly?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (
          next ||
          !unsaved ||
          window.confirm("Some changes are not saved yet. Close anyway?")
        )
          setOpen(next);
      }}
    >
      <DialogTrigger
        render={
          <Button
            className={className}
            aria-label="Preparation"
            title="Preparation"
            size={iconOnly ? "icon" : "default"}
            variant="secondary"
          />
        }
      >
        <NotebookPenIcon aria-hidden="true" />
        {iconOnly ? null : "Preparation"}
      </DialogTrigger>
      <DialogContent className="h-[min(44rem,calc(100svh-2rem))] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Debate preparation</DialogTitle>
          <DialogDescription>
            Notes and sources save to your account when logged in, or to this
            browser as a guest. They are private to you.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto">
          <PreparationLibrary onUnsavedChange={setUnsaved} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PreparationLibrary({
  onUnsavedChange,
}: { onUnsavedChange?: (value: boolean) => void } = {}) {
  const [tab, setTab] = useState<"notes" | "evidence">("notes");
  const notes = usePreparationLibrary("notes", notesSchema);
  const evidence = usePreparationLibrary("evidence", evidenceListSchema);
  const library = tab === "notes" ? notes : evidence;
  const unsaved = notes.hasUnsavedChanges() || evidence.hasUnsavedChanges();
  useEffect(() => {
    onUnsavedChange?.(unsaved);
  }, [onUnsavedChange, unsaved]);
  return (
    <div className="grid content-start gap-4">
      <div className="flex gap-2" aria-label="Preparation sections">
        <Button
          variant={tab === "notes" ? "default" : "outline"}
          onClick={() => setTab("notes")}
        >
          Notes
        </Button>
        <Button
          variant={tab === "evidence" ? "default" : "outline"}
          onClick={() => setTab("evidence")}
        >
          Evidence library
        </Button>
      </div>
      <output className="min-h-4 text-xs text-muted-foreground">
        {!library.ready && !library.error
          ? "Loading preparation…"
          : library.status}
      </output>
      {library.error && (
        <div className="grid gap-2">
          <p role="alert">{library.error}</p>
          {library.ready && (
            <Button variant="outline" onClick={library.retry}>
              Retry saving
            </Button>
          )}
          <Button
            variant="outline"
            disabled={library.saving}
            onClick={() => {
              if (
                !library.hasUnsavedChanges() ||
                window.confirm(
                  "Discard unsaved changes and reload the saved version? Copy your work first.",
                )
              )
                void library.reload();
            }}
          >
            Reload saved version
          </Button>
        </div>
      )}
      {library.accountId && library.importCount > 0 && (
        <div className="rounded border p-3">
          <p className="text-sm">
            This browser has {library.importCount} guest {tab} not in your
            account.
          </p>
          <Button
            variant="outline"
            disabled={library.saving}
            onClick={library.importLocal}
          >
            Import browser {tab} to my account
          </Button>
        </div>
      )}
      {!library.ready && !library.error ? (
        <div aria-hidden="true" className="grid gap-3">
          <div className="h-12 rounded-lg bg-muted" />
          <div className="h-16 rounded-lg bg-muted" />
          <div className="h-52 rounded-lg bg-muted" />
        </div>
      ) : null}
      {library.ready &&
        (tab === "notes" ? (
          <Notes library={notes} />
        ) : (
          <EvidenceLibrary library={evidence} />
        ))}
    </div>
  );
}

function Notes({
  library,
}: {
  library: ReturnType<typeof usePreparationLibrary<Note>>;
}) {
  const { items, save, ready } = library;
  const [selected, select] = useState<string>();
  const note = items.find((item) => item.id === selected) ?? items[0];
  function create() {
    const item = { id: crypto.randomUUID(), title: "", body: "" };
    save([...items, item]);
    select(item.id);
  }
  return (
    <section className="grid gap-3" aria-label="Personal notes">
      <Button disabled={!ready} onClick={create}>
        New note
      </Button>
      {note ? (
        <>
          {items.length > 1 && (
            <label>
              Saved notes
              <select
                className="mt-1 w-full rounded border p-2"
                value={note.id}
                onChange={(event) => select(event.target.value)}
              >
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title || "Untitled note"}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label htmlFor="note-title">
            Note title
            <Input
              id="note-title"
              placeholder="Give this note a title"
              maxLength={120}
              value={note.title}
              onChange={(event) =>
                save(
                  items.map((item) =>
                    item.id === note.id
                      ? { ...item, title: event.target.value }
                      : item,
                  ),
                )
              }
            />
          </label>
          <label htmlFor="note-body">
            Note content
            <Textarea
              id="note-body"
              className="min-h-52"
              value={note.body}
              onChange={(event) =>
                save(
                  items.map((item) =>
                    item.id === note.id
                      ? { ...item, body: event.target.value }
                      : item,
                  ),
                )
              }
            />
          </label>
          <Button
            variant="outline"
            onClick={() => {
              if (window.confirm("Delete this note?"))
                save(items.filter((item) => item.id !== note.id));
            }}
          >
            Delete note
          </Button>
        </>
      ) : (
        <p>No notes yet. Create one to prepare your arguments.</p>
      )}
    </section>
  );
}

function EvidenceLibrary({
  library,
}: {
  library: ReturnType<typeof usePreparationLibrary<Evidence>>;
}) {
  const { items, save, ready } = library;
  const [category, setCategory] = useState("");
  const [draft, setDraft] = useState<Evidence>();
  const [urlError, setUrlError] = useState("");
  function field(key: keyof Evidence, value: string) {
    if (key === "url") setUrlError("");
    if (draft) setDraft({ ...draft, [key]: value });
  }
  const categories = [
    ...new Set(items.map((item) => item.category).filter(Boolean)),
  ].sort();
  return (
    <section className="grid gap-3" aria-label="Personal evidence">
      <Button
        disabled={!ready}
        onClick={() =>
          setDraft({
            id: crypto.randomUUID(),
            title: "",
            url: "",
            description: "",
            category: "",
          })
        }
      >
        New evidence
      </Button>
      {draft && (
        <form
          className="grid gap-3 rounded border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            const source = draft.url.trim();
            let url: URL;
            try {
              const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(source);
              url = new URL(hasScheme ? source : "https://" + source);
              if (
                !["http:", "https:"].includes(url.protocol) ||
                url.username ||
                url.password ||
                /\s/.test(source) ||
                (!url.hostname.includes(".") && url.hostname !== "localhost")
              ) {
                throw new Error("Invalid source URL");
              }
            } catch {
              setUrlError(
                "Enter a website address, such as example.com or https://example.com/source.",
              );
              return;
            }
            setUrlError("");
            const item = {
              ...draft,
              title: draft.title.trim(),
              url: url.href,
              description: draft.description.trim(),
              category: draft.category.trim(),
            };
            if (!item.title || !item.description) return;
            save(
              items.some((entry) => entry.id === item.id)
                ? items.map((entry) => (entry.id === item.id ? item : entry))
                : [...items, item],
            );
            setDraft(undefined);
            setCategory("");
          }}
        >
          <label htmlFor="evidence-title">
            Evidence title
            <Input
              id="evidence-title"
              required
              maxLength={160}
              value={draft.title}
              onChange={(event) => field("title", event.target.value)}
            />
          </label>
          <label htmlFor="evidence-url">
            Source URL
            <Input
              id="evidence-url"
              required
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              aria-invalid={Boolean(urlError)}
              aria-describedby={urlError ? "evidence-url-error" : undefined}
              placeholder="example.com/source"
              value={draft.url}
              onChange={(event) => field("url", event.target.value)}
            />
          </label>
          {urlError && (
            <p id="evidence-url-error" role="alert">
              {urlError}
            </p>
          )}
          <label htmlFor="evidence-description">
            Description
            <Textarea
              id="evidence-description"
              required
              value={draft.description}
              onChange={(event) => field("description", event.target.value)}
            />
          </label>
          <label htmlFor="evidence-category">
            Topic or category
            <Input
              id="evidence-category"
              maxLength={100}
              value={draft.category}
              onChange={(event) => field("category", event.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <Button type="submit">Save evidence</Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDraft(undefined)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      <label>
        Filter by category
        <select
          className="mt-1 w-full rounded border p-2"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
        >
          <option value="">All categories</option>
          {categories.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      {items
        .filter((item) => !category || item.category === category)
        .map((item) => (
          <article key={item.id} className="grid gap-2 rounded border p-3">
            <h3 className="font-semibold">{item.title}</h3>
            <p className="text-xs text-muted-foreground">
              {item.category || "Uncategorized"}
            </p>
            {/^(https?):\/\//i.test(item.url) ? (
              <a
                className="break-all underline"
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {item.url}
              </a>
            ) : (
              <span>{item.url}</span>
            )}
            <p className="whitespace-pre-wrap break-words">
              {item.description}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setDraft(item)}>
                Edit evidence
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  if (window.confirm("Delete this evidence?")) {
                    save(items.filter((entry) => entry.id !== item.id));
                    if (draft?.id === item.id) setDraft(undefined);
                    setCategory("");
                  }
                }}
              >
                Delete evidence
              </Button>
            </div>
          </article>
        ))}
      {items.length === 0 && (
        <p>No evidence yet. Save a source for your next debate.</p>
      )}
    </section>
  );
}
