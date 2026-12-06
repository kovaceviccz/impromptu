// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RoundPromptEditor } from "./round-prompt-editor";
import { changeRoundPrompt, getPrompts } from "~/api";
import { topicPresets } from "@impromptu/api/contracts";

vi.mock("~/api", () => ({
  getPrompts: vi.fn<typeof import("~/api").getPrompts>(),
  changeRoundPrompt: vi.fn<typeof import("~/api").changeRoundPrompt>(),
}));
beforeEach(() => {
  vi.mocked(getPrompts).mockResolvedValue(
    topicPresets.map((preset) => ({
      ...preset,
      sides: [preset.sides[0], preset.sides[1]],
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const prompt = {
  title: "Original prompt",
  sides: ["Yes", "No"] as [string, string],
  category: "Society" as const,
};
const session = {
  topicId: "topic",
  lobbyId: "lobby",
  token: "private-session",
  roundId: "previous-round",
};

it("selects a preset, permits custom edits, and saves to the same lobby and round", async () => {
  vi.mocked(changeRoundPrompt).mockResolvedValue(prompt);
  render(<RoundPromptEditor {...session} prompt={prompt} />);
  await screen.findByRole("option", { name: "Is lying ever moral?" });
  fireEvent.change(screen.getByLabelText("Choose a preset", { exact: true }), {
    target: { value: "moral-lying" },
  });
  const preset = topicPresets.find((item) => item.id === "moral-lying")!;
  expect(screen.getByLabelText("Prompt", { exact: true })).toHaveValue(
    preset.title,
  );
  expect(screen.getByLabelText("Affirmative position")).toHaveValue(
    preset.sides[0],
  );
  expect(screen.getByLabelText("Opposing position")).toHaveValue(
    preset.sides[1],
  );
  expect(screen.getByLabelText("Category", { exact: true })).toHaveValue(
    preset.category,
  );
  fireEvent.change(screen.getByLabelText("Prompt", { exact: true }), {
    target: { value: "  Custom question?  " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save prompt" }));
  await screen.findByText("Prompt saved for this round.");
  expect(changeRoundPrompt).toHaveBeenCalledWith(session.topicId, {
    lobbyId: session.lobbyId,
    token: session.token,
    roundId: session.roundId,
    prompt: {
      title: "Custom question?",
      sides: [...preset.sides],
      category: preset.category,
    },
  });
});

it.each(["   ", "x".repeat(81)])(
  "rejects an invalid custom prompt before requesting a change",
  (title) => {
    render(<RoundPromptEditor {...session} prompt={{ ...prompt, title }} />);
    fireEvent.submit(screen.getByRole("form", { name: "Round prompt" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Enter a prompt of up to 80 characters",
    );
    expect(changeRoundPrompt).not.toHaveBeenCalled();
  },
);

it("prevents duplicate submissions and retries a failed save without losing the draft", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(changeRoundPrompt).mockImplementationOnce(
    () =>
      new Promise((_, failure) => {
        reject = failure;
      }),
  );
  render(<RoundPromptEditor {...session} prompt={prompt} />);
  const form = screen.getByRole("form", { name: "Round prompt" });
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(changeRoundPrompt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Saving prompt…" })).toBeDisabled();
  await act(async () =>
    reject(new Error("The lobby changed. Refresh it and try again.")),
  );
  expect(screen.getByRole("alert")).toHaveTextContent("The lobby changed");
  expect(screen.getByLabelText("Prompt", { exact: true })).toHaveValue(
    prompt.title,
  );
  vi.mocked(changeRoundPrompt).mockResolvedValue(prompt);
  fireEvent.submit(form);
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
  );
  expect(await screen.findByText("Prompt saved for this round.")).toBeVisible();
});

it("uses the edited server library rather than bundled presets", async () => {
  vi.mocked(getPrompts).mockResolvedValue([
    {
      id: "new-library-prompt",
      title: "An administrator's new question?",
      sides: ["For", "Against"],
      category: "Society",
    },
  ]);
  render(<RoundPromptEditor {...session} prompt={prompt} />);
  await screen.findByRole("option", {
    name: "An administrator's new question?",
  });
  expect(
    screen.queryByRole("option", { name: "Is lying ever moral?" }),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Choose a preset", { exact: true }), {
    target: { value: "new-library-prompt" },
  });
  expect(screen.getByLabelText("Prompt", { exact: true })).toHaveValue(
    "An administrator's new question?",
  );
});

it("lets custom editing continue after a library failure and retries loading", async () => {
  vi.mocked(getPrompts)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([]);
  render(<RoundPromptEditor {...session} prompt={prompt} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "write a custom prompt",
  );
  expect(screen.getByLabelText("Prompt", { exact: true })).toBeEnabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Retry loading prompts" }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
  );
});
