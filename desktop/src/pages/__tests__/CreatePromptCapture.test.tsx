// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreatePromptPage } from "../CreatePromptPage";

const api = vi.hoisted(() => ({ createPrompt: vi.fn() }));
vi.mock("../../services/promptApi", () => api);
vi.mock("../../components/Toast", () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));
vi.mock("../../services/fragmentEditorAccess", () => ({
  prepareFragmentSessionLink: () => vi.fn(),
}));
vi.mock("../../components/PromptAutocompleteEditor", () => ({
  PromptAutocompleteEditor: ({
    value, onChange,
  }: { value: string; onChange: (text: string) => void }) => (
    <textarea aria-label="Prompt" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));

function renderCreate(): void {
  render(<MemoryRouter initialEntries={["/create"]}><Routes>
    <Route path="/create" element={<CreatePromptPage />} />
    <Route path="/" element={<p>Saved</p>} />
  </Routes></MemoryRouter>);
}

function fileWithText(name: string, contents: string): File {
  const bytes = new TextEncoder().encode(contents);
  const file = new File([bytes], name, { type: "text/plain" });
  Object.defineProperty(file, "arrayBuffer", { configurable: true, value: async () => bytes.buffer });
  return file;
}

describe("CreatePromptPage quick capture", () => {
  const readText = vi.fn();
  beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { readText },
    });
    api.createPrompt.mockResolvedValue({ id: "captured", latestVersion: { id: "v1" } });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("pastes exact clipboard text locally; only an explicit Save calls the prompt API", async () => {
    const body = "# Review\n{{subject_repo}} vs {{tool_repo}}\n";
    readText.mockResolvedValue(body);
    renderCreate();
    fireEvent.click(screen.getByRole("button", { name: "Paste from clipboard" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue(body));
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Review");
    expect(api.createPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save prompt" }));
    await waitFor(() => expect(api.createPrompt).toHaveBeenCalledTimes(1));
    expect(api.createPrompt.mock.calls[0][0]).toMatchObject({
      title: "Review", body, semanticVersion: "1.0.0",
    });
  });

  it("imports one UTF-8 Markdown file for review without automatically writing", async () => {
    renderCreate();
    const body = "# Imported example\nkeep all whitespace \n";
    fireEvent.change(screen.getByLabelText("Select a prompt text file"), {
      target: { files: [fileWithText("example.md", body)] },
    });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue(body));
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Imported example");
    expect(api.createPrompt).not.toHaveBeenCalled();
  });

  it("requires confirmation before replacing an unsaved or recovered draft", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderCreate();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Keep this" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), {
      target: { value: "Keep this source" },
    });
    readText.mockResolvedValue("Replacement");
    fireEvent.click(screen.getByRole("button", { name: "Paste from clipboard" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue("Keep this source");
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Keep this");
    expect(api.createPrompt).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("rejects unsupported or malformed text imports while retaining the current draft", async () => {
    renderCreate();
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), {
      target: { value: "Safe draft" },
    });
    fireEvent.change(screen.getByLabelText("Select a prompt text file"), {
      target: { files: [fileWithText("structured.json", '{"prompts":[]}')] },
    });
    expect(await screen.findByText("Choose a .txt, .md or .markdown file.")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue("Safe draft");
    expect(api.createPrompt).not.toHaveBeenCalled();
  });

  it("supports dropping one Markdown file without an automatic prompt write", async () => {
    renderCreate();
    const body = "# Dropped template\n{{subject_repo}}";
    fireEvent.drop(screen.getByRole("group", { name: "Quick capture prompt text" }), {
      dataTransfer: { files: [fileWithText("drop.md", body)] },
    });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue(body));
    expect(api.createPrompt).not.toHaveBeenCalled();
  });

  it("protects edits made while a file read is pending and refuses an early Save", async () => {
    renderCreate();
    const bytes = new TextEncoder().encode("# Incoming");
    let finish!: (value: ArrayBuffer) => void;
    const file = fileWithText("incoming.md", "# Incoming");
    Object.defineProperty(file, "arrayBuffer", {
      configurable: true,
      value: () => new Promise<ArrayBuffer>((resolve) => { finish = resolve; }),
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.change(screen.getByLabelText("Select a prompt text file"), {
      target: { files: [file] },
    });
    expect(screen.getByRole("button", { name: "Save prompt" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Keep newer draft" },
    });
    fireEvent.submit(document.querySelector("form")!);
    expect(api.createPrompt).not.toHaveBeenCalled();
    finish(bytes.buffer);
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Keep newer draft");
    expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue("");
    confirm.mockRestore();
  });

  it("converts two explicitly reviewed independent repository roles and supports undo after draft reload", async () => {
    renderCreate();
    const raw = "Compare Nobodyworld/app-prompt-vault and Nobodyworld/demo-command-tools.";
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), {
      target: { value: raw },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Compare tools" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review repository mentions" }));

    for (const [name, slot] of [
      ["Nobodyworld/app-prompt-vault", "subject_repo"],
      ["Nobodyworld/demo-command-tools", "tool_repo"],
    ]) {
      const offset = raw.indexOf(name);
      fireEvent.change(screen.getByRole("combobox", { name: "Bind occurrence at " + offset }), {
        target: { value: slot },
      });
    }

    expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue(raw);
    expect(api.createPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply reviewed template to draft" }));
    expect(screen.getByRole("textbox", { name: "Prompt" }))
      .toHaveValue("Compare {{subject_repo}} and {{tool_repo}}.");
    cleanup();
    renderCreate();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Prompt" }))
      .toHaveValue("Compare {{subject_repo}} and {{tool_repo}}."));
    fireEvent.click(screen.getByRole("button", { name: "Undo variable conversion" }));
    expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue(raw);
    expect(api.createPrompt).not.toHaveBeenCalled();
  });

  it("moves keyboard focus into reviewed mentions, then restores the opener on close and apply", () => {
    renderCreate();
    const body = "Compare Nobodyworld/app-prompt-vault to another tool.";
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), {
      target: { value: body },
    });
    const toggle = screen.getByRole("button", { name: "Review repository mentions" });
    toggle.focus();
    fireEvent.click(toggle);
    expect(screen.getByRole("heading", { name: "Review repository names" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Close review" }));
    expect(toggle).toHaveFocus();
    expect(screen.queryByRole("heading", { name: "Review repository names" })).not.toBeInTheDocument();

    fireEvent.click(toggle);
    const occurrence = body.indexOf("Nobodyworld/app-prompt-vault");
    fireEvent.change(screen.getByRole("combobox", { name: "Bind occurrence at " + occurrence }), {
      target: { value: "subject_repo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply reviewed template to draft" }));
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("textbox", { name: "Prompt" }))
      .toHaveValue("Compare {{subject_repo}} to another tool.");
    expect(api.createPrompt).not.toHaveBeenCalled();
  });

  it("explains clipboard denial while preserving direct manual text editing", async () => {
    readText.mockRejectedValue(new Error("Clipboard permission denied."));
    renderCreate();
    fireEvent.click(screen.getByRole("button", { name: "Paste from clipboard" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Clipboard permission denied.");
    fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), {
      target: { value: "Manual editing still works." },
    });
    expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue("Manual editing still works.");
  });
});
