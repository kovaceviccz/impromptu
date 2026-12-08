// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PreparationLibrary, PreparationTools } from "./preparation-tools";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response("{}", { status: 401 })),
  );
  localStorage.clear();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("creates, edits, selects, deletes and reloads notes", async () => {
  const view = await renderLibrary();
  fireEvent.click(screen.getByText("New note"));
  fireEvent.change(screen.getByLabelText("Note title"), {
    target: { value: "Opening" },
  });
  fireEvent.change(screen.getByLabelText("Note content"), {
    target: { value: "My first argument" },
  });
  fireEvent.click(screen.getByText("New note"));
  fireEvent.change(screen.getByLabelText("Note title"), {
    target: { value: "Rebuttal" },
  });
  const stored = JSON.parse(localStorage.getItem("impromptu.notes.v1")!);
  fireEvent.change(screen.getByLabelText("Saved notes"), {
    target: { value: stored[0].id },
  });
  expect(screen.getByLabelText("Note content")).toHaveValue(
    "My first argument",
  );
  view.unmount();
  await renderLibrary();
  expect(screen.getByLabelText("Note title")).toHaveValue("Opening");
  fireEvent.click(screen.getByText("Delete note"));
  expect(screen.getByLabelText("Note title")).toHaveValue("Rebuttal");
  expect(JSON.parse(localStorage.getItem("impromptu.notes.v1")!)).toHaveLength(
    1,
  );
});

it("creates, categorizes, edits, reloads and deletes evidence", async () => {
  const view = await renderLibrary();
  fireEvent.click(screen.getByText("Evidence library"));
  fireEvent.click(screen.getByText("New evidence"));
  for (const [label, value] of [
    ["Evidence title", "Study"],
    ["Source URL", "example.org/study"],
    ["Description", "Supporting finding"],
    ["Topic or category", "Science"],
  ]) {
    fireEvent.change(screen.getByLabelText(label!), { target: { value } });
  }
  fireEvent.click(screen.getByText("Save evidence"));
  expect(screen.getByRole("link")).toHaveAttribute(
    "href",
    "https://example.org/study",
  );
  fireEvent.change(screen.getByLabelText("Filter by category"), {
    target: { value: "Science" },
  });
  expect(screen.getByText("Study")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Edit evidence"));
  fireEvent.change(screen.getByLabelText("Evidence title"), {
    target: { value: "Updated study" },
  });
  fireEvent.click(screen.getByText("Save evidence"));
  view.unmount();
  await renderLibrary();
  fireEvent.click(screen.getByText("Evidence library"));
  expect(screen.getByText("Updated study")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Delete evidence"));
  expect(screen.queryByText("Updated study")).not.toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem("impromptu.evidence.v1")!)).toEqual(
    [],
  );
});

it("reports storage failure and retains unsaved note content", async () => {
  await renderLibrary();
  fireEvent.click(screen.getByText("New note"));
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  fireEvent.change(screen.getByLabelText("Note content"), {
    target: { value: "Do not lose this" },
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Changes are not saved");
  expect(screen.getByLabelText("Note content")).toHaveValue("Do not lose this");
});

it("does not overwrite corrupted storage on load", async () => {
  localStorage.setItem("impromptu.notes.v1", "broken");
  render(<PreparationLibrary />);
  await screen.findByRole("alert");
  expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
  expect(localStorage.getItem("impromptu.notes.v1")).toBe("broken");
});

it("keeps notes and evidence when deletion is cancelled", async () => {
  vi.mocked(window.confirm).mockReturnValue(false);
  await renderLibrary();
  fireEvent.click(screen.getByText("New note"));
  fireEvent.change(screen.getByLabelText("Note title"), {
    target: { value: "Keep me" },
  });
  fireEvent.click(screen.getByText("Delete note"));
  expect(screen.getByLabelText("Note title")).toHaveValue("Keep me");
  localStorage.setItem(
    "impromptu.evidence.v1",
    JSON.stringify([
      {
        id: "source",
        title: "Keep source",
        url: "https://example.com",
        description: "Finding",
        category: "Science",
      },
    ]),
  );
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(screen.getByText("New note")).toBeEnabled());
  fireEvent.click(screen.getByText("Evidence library"));
  fireEvent.click(screen.getByText("Delete evidence"));
  expect(screen.getByText("Keep source")).toBeInTheDocument();
});

it("filters evidence by category without losing other entries", async () => {
  localStorage.setItem(
    "impromptu.evidence.v1",
    JSON.stringify([
      {
        id: "one",
        title: "Science source",
        url: "https://example.com/1",
        description: "First finding",
        category: "Science",
      },
      {
        id: "two",
        title: "History source",
        url: "https://example.com/2",
        description: "Second finding",
        category: "History",
      },
    ]),
  );
  await renderLibrary();
  fireEvent.click(screen.getByText("Evidence library"));
  fireEvent.change(screen.getByLabelText("Filter by category"), {
    target: { value: "Science" },
  });
  expect(screen.getByText("Science source")).toBeInTheDocument();
  expect(screen.queryByText("History source")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Filter by category"), {
    target: { value: "" },
  });
  expect(screen.getByText("History source")).toBeInTheDocument();
  expect(
    JSON.parse(localStorage.getItem("impromptu.evidence.v1")!),
  ).toHaveLength(2);
});

it("rejects non-web source URLs and accepts a corrected bare domain", async () => {
  await renderLibrary();
  fireEvent.click(screen.getByText("Evidence library"));
  fireEvent.click(screen.getByText("New evidence"));
  fireEvent.change(screen.getByLabelText("Evidence title"), {
    target: { value: "Source" },
  });
  fireEvent.change(screen.getByLabelText("Description"), {
    target: { value: "Evidence" },
  });
  for (const value of [
    "not a URL",
    "javascript:alert(1)",
    "ftp://example.com",
  ]) {
    fireEvent.change(screen.getByLabelText("Source URL"), {
      target: { value },
    });
    fireEvent.click(screen.getByText("Save evidence"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Enter a website address",
    );
    expect(localStorage.getItem("impromptu.evidence.v1")).toBeNull();
  }
  fireEvent.change(screen.getByLabelText("Source URL"), {
    target: { value: "example.com" },
  });
  fireEvent.click(screen.getByText("Save evidence"));
  expect(screen.getByRole("link")).toHaveAttribute(
    "href",
    "https://example.com/",
  );
});

async function renderLibrary() {
  const view = render(<PreparationLibrary />);
  await waitFor(() => expect(screen.getByText("New note")).toBeEnabled());
  return view;
}

it("opens a stable preparation dialog while saved notes are loading", async () => {
  let finishLoading!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finishLoading = resolve;
  });
  vi.mocked(fetch).mockImplementation(() => pending);
  localStorage.setItem(
    "impromptu.notes.v1",
    JSON.stringify([{ id: "opening", title: "Opening", body: "My argument" }]),
  );
  render(<PreparationTools iconOnly />);
  fireEvent.click(screen.getByRole("button", { name: "Preparation" }));
  const dialog = screen.getByRole("dialog", { name: "Debate preparation" });
  expect(dialog).toHaveClass("h-[min(44rem,calc(100svh-2rem))]");
  expect(screen.getByText("Loading preparation…")).toBeVisible();
  expect(screen.queryByLabelText("Note content")).not.toBeInTheDocument();
  finishLoading(new Response("{}", { status: 401 }));
  expect(await screen.findByLabelText("Note content")).toHaveValue(
    "My argument",
  );
  expect(screen.getByRole("dialog", { name: "Debate preparation" })).toBe(
    dialog,
  );
});
