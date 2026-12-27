// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClipboardCompilerPanel } from "../ClipboardCompilerPanel";
import { ACTIVE_COMPILER_SESSION_KEY } from "../../services/compilerSessionStore";

const clipboard = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn(),
  readTextFromClipboard: vi.fn(),
}));

const toast = vi.hoisted(() => ({
  addToast: vi.fn(),
}));

vi.mock("../../lib/clipboard", () => clipboard);
vi.mock("../Toast", () => ({
  useToast: () => toast,
}));

describe("ClipboardCompilerPanel", () => {
  beforeEach(() => {
    localStorage.clear();
    clipboard.copyTextToClipboard.mockReset().mockResolvedValue(undefined);
    clipboard.readTextFromClipboard.mockReset().mockResolvedValue("CLIPBOARD TEXT");
    toast.addToast.mockReset();
  });

  afterEach(() => cleanup());

  it("starts without reading or writing the clipboard and only captures supplied text explicitly", async () => {
    render(<ClipboardCompilerPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByRole("button", { name: "End session" });

    expect(clipboard.readTextFromClipboard).not.toHaveBeenCalled();
    expect(clipboard.copyTextToClipboard).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Supplied capture text"), {
      target: { value: "Alpha" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Append supplied text" }),
    );

    expect(await screen.findByDisplayValue("Alpha")).toBeVisible();
    expect(localStorage.getItem(ACTIVE_COMPILER_SESSION_KEY)).toContain("Alpha");
    expect(clipboard.copyTextToClipboard).not.toHaveBeenCalled();
  });

  it("reads the system clipboard only after the explicit append-current-clipboard action", async () => {
    render(<ClipboardCompilerPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByRole("button", { name: "End session" });
    expect(clipboard.readTextFromClipboard).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Append current clipboard" }),
    );
    await waitFor(() =>
      expect(clipboard.readTextFromClipboard).toHaveBeenCalledTimes(1),
    );
    expect(await screen.findByDisplayValue("CLIPBOARD TEXT")).toBeVisible();
  });

  it("clear and end never overwrite the clipboard", async () => {
    render(<ClipboardCompilerPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByRole("button", { name: "End session" });
    fireEvent.change(screen.getByLabelText("Supplied capture text"), {
      target: { value: "Alpha" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Append supplied text" }),
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Clear session" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Clear session" }));
    await waitFor(() => expect(screen.queryByLabelText("Capture 1 text")).not.toBeInTheDocument());
    expect(clipboard.copyTextToClipboard).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "End session" }));
    expect(clipboard.copyTextToClipboard).not.toHaveBeenCalled();
    await waitFor(() => expect(localStorage.getItem(ACTIVE_COMPILER_SESSION_KEY)).toBeNull());
  });

  it("persists and resumes an explicit active session across remount", async () => {
    const first = render(<ClipboardCompilerPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByRole("button", { name: "End session" });
    fireEvent.change(screen.getByLabelText("Supplied capture text"), {
      target: { value: "Persist me" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Append supplied text" }),
    );
    await screen.findByDisplayValue("Persist me");

    first.unmount();
    render(<ClipboardCompilerPanel />);
    expect(await screen.findByDisplayValue("Persist me")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "End session" }),
    ).toBeVisible();
  });

  it("copies exactly the editable compiled preview", async () => {
    render(<ClipboardCompilerPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByRole("button", { name: "End session" });
    fireEvent.change(screen.getByLabelText("Supplied capture text"), {
      target: { value: "Alpha" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Append supplied text" }),
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Compile preview" })).toBeEnabled());
    fireEvent.click(
      screen.getByRole("button", { name: "Compile preview" }),
    );
    const output = await screen.findByRole("textbox", { name: /^Editable compiler output/ });
    expect(output).toHaveValue("Alpha");

    fireEvent.change(output, { target: { value: "Edited Alpha" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Copy exact compiler preview" }),
    );

    await waitFor(() =>
      expect(clipboard.copyTextToClipboard).toHaveBeenCalledWith(
        "Edited Alpha",
      ),
    );
  });
});
