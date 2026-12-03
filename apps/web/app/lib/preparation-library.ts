import { useCallback, useEffect, useRef, useState } from "react";
import type { z } from "zod";
import type { PreparationKind } from "@impromptu/api/contracts";
import { getPreparation, savePreparation } from "~/api";

export function usePreparationLibrary<T extends { id: string }>(
  kind: PreparationKind,
  schema: z.ZodType<T[]>,
) {
  const key = `impromptu.${kind}.v1`;
  const [items, setItems] = useState<T[]>([]);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [localItems, setLocalItems] = useState<T[]>([]);
  const context = useRef<{ accountId: string; revision: number } | null>(null);
  const queued = useRef<T[] | null>(null);
  const busy = useRef(false);
  const dirty = useRef(false);
  const mounted = useRef(false);
  const generation = useRef(0);

  const reload = useCallback(async () => {
    const current = ++generation.current;
    try {
      const result = await getPreparation(kind);
      if (!mounted.current || current !== generation.current) return;
      let browserItems: T[] = [];
      try {
        const raw = localStorage.getItem(key);
        browserItems = raw ? schema.parse(JSON.parse(raw)) : [];
      } catch {
        // Account saving does not depend on guest storage being available.
        if (!result)
          throw new Error(
            "Browser data could not be loaded. Check browser storage before continuing.",
          );
      }
      const next = result ? schema.parse(result.items) : browserItems;
      context.current = result
        ? { accountId: result.accountId, revision: result.revision }
        : null;
      queued.current = null;
      dirty.current = false;
      setItems(next);
      setAccountId(result?.accountId ?? null);
      setLocalItems(result ? browserItems : []);
      setError("");
      setReady(true);
    } catch (cause) {
      if (mounted.current && current === generation.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Preparation could not be loaded. Try again.",
        );
    }
  }, [key, kind, schema]);

  useEffect(() => {
    mounted.current = true;
    // oxlint-disable-next-line react/set-state-in-effect -- Hydrates state from the authenticated API and guest browser storage.
    void reload();
    function refresh() {
      if (!dirty.current && !busy.current) {
        setReady(false);
        void reload();
      }
    }
    function leaving(event: BeforeUnloadEvent) {
      if (dirty.current || busy.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    }
    window.addEventListener("focus", refresh);
    window.addEventListener("beforeunload", leaving);
    return () => {
      mounted.current = false;
      generation.current += 1;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("beforeunload", leaving);
    };
  }, [reload]);

  async function flush() {
    if (busy.current || !context.current || !queued.current) return;
    busy.current = true;
    if (mounted.current) {
      setSaving(true);
      setError("");
    }
    try {
      while (queued.current) {
        const next = queued.current;
        queued.current = null;
        try {
          const saved = await savePreparation(kind, {
            ...context.current,
            items: next,
          });
          context.current = {
            accountId: saved.accountId,
            revision: saved.revision,
          };
        } catch (cause) {
          queued.current ??= next;
          throw cause;
        }
      }
      dirty.current = false;
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Changes could not be saved. Keep this panel open and retry.",
        );
    } finally {
      busy.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function save(next: T[]) {
    if (!ready) return;
    setItems(next);
    dirty.current = true;
    if (context.current) {
      queued.current = next;
      void flush();
    } else {
      try {
        localStorage.setItem(key, JSON.stringify(next));
        dirty.current = false;
        setError("");
      } catch {
        setError(
          "Changes are not saved. Browser storage is full or unavailable. Keep this page open and copy your work.",
        );
      }
    }
  }

  function importLocal() {
    const existing = new Set(items.map((item) => item.id));
    save([...items, ...localItems.filter((item) => !existing.has(item.id))]);
  }
  return {
    items,
    save,
    ready,
    error,
    saving,
    accountId,
    importCount: localItems.filter(
      (item) => !items.some((entry) => entry.id === item.id),
    ).length,
    importLocal,
    retry: () => (context.current ? void flush() : save(items)),
    reload: () => {
      setReady(false);
      return reload();
    },
    hasUnsavedChanges: () => dirty.current || busy.current,
    status: error
      ? "Not saved"
      : saving
        ? "Saving to your account…"
        : accountId
          ? "Saved to your account"
          : "Automatically saved in this browser",
  };
}
