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
import { afterEach, expect, it, vi } from "vitest";
import { RoundPromptEditor } from "./round-prompt-editor";
import { changeRoundPrompt } from "~/api";
import { topicPresets } from "@impromptu/api/contracts";

vi.mock("~/api", () => ({
  changeRoundPrompt: vi.fn<typeof import("~/api").changeRoundPrompt>(),
}));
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
  fireEvent.change(screen.getByLabelText("Choose a preset", { exact: true }), {
    target: { value: "moral-lying" },
  });
  const preset = topicPresets.find((item) => item.id === "moral-lying")!;
  expect(screen.getByLabelText("Prompt", { exact: true })).toHaveValue(
    preset.title,
  );
  expect(screen.getByLabelText("Side 1")).toHaveValue(preset.sides[0]);
  expect(screen.getByLabelText("Side 2")).toHaveValue(preset.sides[1]);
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
