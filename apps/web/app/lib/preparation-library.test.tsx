// @vitest-environment jsdom
import { preparationCollectionSchema } from "@impromptu/api/contracts";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, getPreparation, savePreparation } from "~/api";
import { usePreparationLibrary } from "./preparation-library";
import { notesSchema } from "./local-library";
vi.mock("~/api", async (original) => ({
  ...(await original<typeof import("~/api")>()),
  getPreparation: vi.fn<typeof getPreparation>(),
  savePreparation: vi.fn<typeof savePreparation>(),
}));
const accountId = "d3000000-0000-4000-8000-000000000001";
const note = {
  id: "fe68c063-f89a-4665-9c14-30e74d7cb984",
  title: "Opening",
  body: "Argument",
};
beforeEach(() => {
  localStorage.clear();
  vi.mocked(getPreparation).mockResolvedValue({
    accountId,
    revision: 0,
    items: [],
  });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it("loads account notes and imports browser notes only after an explicit action", async () => {
  localStorage.setItem("impromptu.notes.v1", JSON.stringify([note]));
  vi.mocked(savePreparation).mockImplementation(async (_kind, input) => ({
    ...preparationCollectionSchema.parse(input),
    revision: 1,
  }));
  const { result } = renderHook(() =>
    usePreparationLibrary("notes", notesSchema),
  );
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.items).toEqual([]);
  expect(result.current.importCount).toBe(1);
  expect(savePreparation).not.toHaveBeenCalled();
  act(() => result.current.importLocal());
  await waitFor(() =>
    expect(result.current.status).toBe("Saved to your account"),
  );
  expect(savePreparation).toHaveBeenCalledWith("notes", {
    accountId,
    revision: 0,
    items: [note],
  });
  expect(localStorage.getItem("impromptu.notes.v1")).toContain("Opening");
});
it("serializes typing while a save is in flight and uses the returned revision", async () => {
  let resolve!: (value: {
    accountId: string;
    revision: number;
    items: (typeof note)[];
  }) => void;
  vi.mocked(savePreparation)
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValueOnce({
      accountId,
      revision: 2,
      items: [{ ...note, body: "Latest" }],
    });
  const { result } = renderHook(() =>
    usePreparationLibrary("notes", notesSchema),
  );
  await waitFor(() => expect(result.current.ready).toBe(true));
  act(() => result.current.save([note]));
  act(() => result.current.save([{ ...note, body: "Latest" }]));
  expect(savePreparation).toHaveBeenCalledTimes(1);
  await act(async () => resolve({ accountId, revision: 1, items: [note] }));
  await waitFor(() => expect(result.current.saving).toBe(false));
  expect(savePreparation).toHaveBeenLastCalledWith("notes", {
    accountId,
    revision: 1,
    items: [{ ...note, body: "Latest" }],
  });
  expect(result.current.items[0]?.body).toBe("Latest");
});
it("retains unsaved drafts on conflict and does not overwrite account changes", async () => {
  vi.mocked(savePreparation).mockRejectedValue(
    new ApiError("Changed on another device", 409),
  );
  const { result } = renderHook(() =>
    usePreparationLibrary("notes", notesSchema),
  );
  await waitFor(() => expect(result.current.ready).toBe(true));
  act(() => result.current.save([note]));
  await waitFor(() =>
    expect(result.current.error).toBe("Changed on another device"),
  );
  expect(result.current.items).toEqual([note]);
  expect(result.current.hasUnsavedChanges()).toBe(true);
  expect(localStorage.getItem("impromptu.notes.v1")).toBeNull();
});
it("refreshes clean data when focus returns after switching accounts", async () => {
  vi.mocked(getPreparation).mockResolvedValueOnce({
    accountId,
    revision: 1,
    items: [note],
  });
  const { result } = renderHook(() =>
    usePreparationLibrary("notes", notesSchema),
  );
  await waitFor(() => expect(result.current.items).toEqual([note]));
  const other = "d3000000-0000-4000-8000-000000000002";
  vi.mocked(getPreparation).mockResolvedValue({
    accountId: other,
    revision: 0,
    items: [],
  });
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() => expect(result.current.accountId).toBe(other));
  expect(result.current.items).toEqual([]);
});
it("uses browser storage for guests but not when account loading fails", async () => {
  vi.mocked(getPreparation).mockResolvedValue(null);
  const view = renderHook(() => usePreparationLibrary("notes", notesSchema));
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  act(() => view.result.current.save([note]));
  expect(JSON.parse(localStorage.getItem("impromptu.notes.v1")!)).toEqual([
    note,
  ]);
  expect(savePreparation).not.toHaveBeenCalled();
  view.unmount();
  vi.mocked(getPreparation).mockRejectedValue(new Error("Offline"));
  const failed = renderHook(() => usePreparationLibrary("notes", notesSchema));
  await waitFor(() => expect(failed.result.current.error).toBe("Offline"));
  expect(failed.result.current.ready).toBe(false);
  expect(failed.result.current.items).toEqual([]);
});
