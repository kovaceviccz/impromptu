import { useEffect, useState } from "react";
import { z } from "zod";

const noteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
});
const evidenceSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  description: z.string(),
  category: z.string(),
});
const mutedSchema = z.object({ identity: z.string(), name: z.string() });
export const notesSchema = z.array(noteSchema);
export const evidenceListSchema = z.array(evidenceSchema);
export const mutedListSchema = z.array(mutedSchema);
export type Note = z.infer<typeof noteSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type MutedParticipant = z.infer<typeof mutedSchema>;

// Read after mounting so server markup and initial client markup agree.
// A failed read never triggers a write that could erase existing data.
export function useLocalLibrary<T>(key: string, schema: z.ZodType<T[]>) {
  const [items, setItems] = useState<T[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    function load() {
      try {
        const raw = localStorage.getItem(key);
        setItems(raw ? schema.parse(JSON.parse(raw)) : []);
        setError("");
      } catch {
        setError(
          "Saved data could not be loaded. Browser storage may be unavailable or damaged.",
        );
      }
      setReady(true);
    }
    load();
    function changed(event: StorageEvent) {
      if (event.key === key || event.key === null) load();
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [key, schema]);
  function save(next: T[]) {
    setItems(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setError("");
    } catch {
      setError(
        "Changes are not saved. Browser storage is full or unavailable. Keep this page open and copy your work.",
      );
    }
  }
  return { items, save, ready, error };
}
