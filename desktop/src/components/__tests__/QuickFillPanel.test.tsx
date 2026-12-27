// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickFillPanel } from "../QuickFillPanel";

afterEach(cleanup);

const body = [
  "Compare {{subject_repo}} with {{tool_repo}}.",
  "{{tool_repo}} can assist {{subject_repo}}.",
].join("\n");

function input(slot: string): HTMLElement {
  return screen.getByRole("textbox", { name: slot });
}

describe("Library Quick Fill #120", () => {
  it("does not copy unresolved slots and copies the exact inspected preview", async () => {
    const copy = vi.fn().mockResolvedValue(undefined);
    render(<QuickFillPanel title="Comparison" body={body} onCopy={copy} onClose={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Copy filled prompt" });
    expect(button).toBeDisabled();
    expect(screen.getByText(/Fill all required slots/)).toHaveTextContent("subject_repo, tool_repo");
    fireEvent.change(input("subject_repo"), {
      target: { value: "Nobodyworld/dev-dependency-governor" },
    });
    expect(button).toBeDisabled();
    fireEvent.change(input("tool_repo"), {
      target: { value: "Nobodyworld/demo-command-tools" },
    });
    const preview = screen.getByRole("textbox", { name: "Filled prompt preview" });
    const expected = [
      "Compare Nobodyworld/dev-dependency-governor with Nobodyworld/demo-command-tools.",
      "Nobodyworld/demo-command-tools can assist Nobodyworld/dev-dependency-governor.",
    ].join("\n");
    expect(preview).toHaveValue(expected);
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    expect(copy).toHaveBeenCalledWith(expected);
    expect(await screen.findByText("Filled prompt copied.")).toBeVisible();
  });

  it("keeps the inspected snapshot fixed while a clipboard write is pending", async () => {
    let finishCopy!: () => void;
    const copy = vi.fn(() => new Promise<void>((resolve) => { finishCopy = resolve; }));
    const close = vi.fn();
    render(<QuickFillPanel title="Comparison" body={body} onCopy={copy} onClose={close} />);
    fireEvent.change(input("subject_repo"), { target: { value: "subject" } });
    fireEvent.change(input("tool_repo"), { target: { value: "tool" } });
    const preview = screen.getByRole("textbox", { name: "Filled prompt preview" }) as HTMLTextAreaElement;
    const expected = preview.value;
    const button = screen.getByRole("button", { name: "Copy filled prompt" });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(input("subject_repo")).toBeDisabled();
    expect(input("tool_repo")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close Quick Fill" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reset values" })).toBeDisabled();
    fireEvent.change(input("subject_repo"), { target: { value: "later" } });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "Close Quick Fill" }));
    expect(preview).toHaveValue(expected);
    expect(copy).toHaveBeenCalledExactlyOnceWith(expected);
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByText("Filled prompt copied.")).not.toBeInTheDocument();
    await act(async () => { finishCopy(); });
    expect(screen.getByText("Filled prompt copied.")).toBeVisible();
    expect(preview).toHaveValue(expected);
    expect(input("subject_repo")).toBeEnabled();
    fireEvent.change(input("subject_repo"), { target: { value: "later" } });
    expect(screen.queryByText("Filled prompt copied.")).not.toBeInTheDocument();
  });

  it.each(["success", "failure"])("suppresses stale clipboard %s after the source changes", async (outcome) => {
    let finishCopy!: () => void;
    let failCopy!: (error: Error) => void;
    const copy = vi.fn(() => new Promise<void>((resolve, reject) => {
      finishCopy = resolve;
      failCopy = reject;
    }));
    const props = { title: "Original", body: "Original {{repo}}", onCopy: copy, onClose: vi.fn() };
    const { rerender } = render(<QuickFillPanel {...props} />);
    fireEvent.change(input("repo"), { target: { value: "chosen" } });
    fireEvent.click(screen.getByRole("button", { name: "Copy filled prompt" }));
    expect(copy).toHaveBeenCalledExactlyOnceWith("Original chosen");
    rerender(<QuickFillPanel {...props} title="Updated" body="Updated {{repo}}" />);
    expect(screen.getByRole("textbox", { name: "Filled prompt preview" })).toHaveValue("Updated chosen");
    expect(screen.getByRole("button", { name: "Copying…" })).toBeDisabled();
    await act(async () => {
      if (outcome === "success") finishCopy();
      else failCopy(new Error("clipboard denied"));
    });
    expect(screen.queryByText("Filled prompt copied.")).not.toBeInTheDocument();
    expect(screen.queryByText("Copy failed. Clipboard contents were not confirmed.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy filled prompt" })).toBeEnabled();
  });

  it("changing one variable never cascades into the other slot", () => {
    render(<QuickFillPanel title="Comparison" body={body}
      onCopy={vi.fn().mockResolvedValue(undefined)} onClose={vi.fn()} />);
    fireEvent.change(input("subject_repo"), { target: { value: "Nobodyworld/dev-dependency-governor" } });
    fireEvent.change(input("tool_repo"), { target: { value: "Nobodyworld/demo-command-tools" } });
    fireEvent.change(input("tool_repo"), { target: { value: "Nobodyworld/demo-workflow" } });
    const preview = screen.getByRole("textbox", { name: "Filled prompt preview" }) as HTMLTextAreaElement;
    expect(preview.value).toContain("Nobodyworld/demo-workflow");
    expect(preview.value).toContain("Nobodyworld/dev-dependency-governor");
    expect(preview.value).not.toContain("Nobodyworld/demo-command-tools");
    expect(preview.value.split("Nobodyworld/dev-dependency-governor")).toHaveLength(3);
    expect(preview.value.split("Nobodyworld/demo-workflow")).toHaveLength(3);
  });

  it("rejects nested template markers, preserves the source and allows reset", () => {
    const copy = vi.fn().mockResolvedValue(undefined);
    const original = body;
    render(<QuickFillPanel title="Comparison" body={body} onCopy={copy} onClose={vi.fn()} />);
    fireEvent.change(input("subject_repo"), { target: { value: "{{unsafe}}" } });
    fireEvent.change(input("tool_repo"), { target: { value: "Nobodyworld/demo-command-tools" } });
    expect(screen.getByRole("alert")).toHaveTextContent("without template markers");
    expect(screen.getByRole("button", { name: "Copy filled prompt" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Reset values" }));
    expect(input("subject_repo")).toHaveValue("");
    expect(input("tool_repo")).toHaveValue("");
    expect(original).toBe(body);
    expect(copy).not.toHaveBeenCalled();
  });

  it("reports copy failure without claiming success", async () => {
    const copy = vi.fn().mockRejectedValue(new Error("clipboard denied"));
    render(<QuickFillPanel title="Comparison" body={body} onCopy={copy} onClose={vi.fn()} />);
    fireEvent.change(input("subject_repo"), { target: { value: "Nobodyworld/dev-dependency-governor" } });
    fireEvent.change(input("tool_repo"), { target: { value: "Nobodyworld/demo-command-tools" } });
    fireEvent.click(screen.getByRole("button", { name: "Copy filled prompt" }));
    expect(await screen.findByText("Copy failed. Clipboard contents were not confirmed.")).toBeVisible();
    expect(screen.queryByText("Filled prompt copied.")).not.toBeInTheDocument();
  });

  it("preserves plain text and closes without mutating saved content", () => {
    const onClose = vi.fn();
    render(<QuickFillPanel title="Sample" body={"Text {{subject_repo}} and {{tool_repo}}"}
      onCopy={vi.fn().mockResolvedValue(undefined)} onClose={onClose} />);
    expect(screen.getByRole("textbox", { name: "Filled prompt preview" })).toHaveAttribute("readonly");
    expect(input("subject_repo")).toHaveAttribute("data-feedback-private");
    expect(input("tool_repo")).toHaveAttribute("data-feedback-redact");
    fireEvent.click(screen.getByRole("button", { name: "Close Quick Fill" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("Library #120 saved repository picker", () => {
  const subject = "Nobodyworld/dev-dependency-governor";
  const tool = "Nobodyworld/demo-command-tools";
  const alternative = "Nobodyworld/demo-workflow";

  afterEach(() => window.localStorage.clear());

  it("remembers two slots independently, switches one with one click and restores on reopen", () => {
    window.localStorage.clear();
    const props = { templateId: "synthetic-prompt-1", title: "Comparison", body,
      onCopy: vi.fn().mockResolvedValue(undefined), onClose: vi.fn() };
    const first = render(<QuickFillPanel {...props} />);
    fireEvent.change(input("subject_repo"), { target: { value: subject } });
    fireEvent.click(screen.getByRole("button", { name: "Remember repository for subject_repo" }));
    fireEvent.change(input("tool_repo"), { target: { value: tool } });
    fireEvent.click(screen.getByRole("button", { name: "Remember repository for tool_repo" }));
    fireEvent.change(input("tool_repo"), { target: { value: alternative } });
    fireEvent.click(screen.getByRole("button", { name: "Remember repository for tool_repo" }));
    fireEvent.click(screen.getByRole("button", { name: `Use saved ${tool} for tool_repo` }));
    expect(input("subject_repo")).toHaveValue(subject);
    expect(input("tool_repo")).toHaveValue(tool);
    fireEvent.click(screen.getByRole("button", { name: `Use saved ${alternative} for tool_repo` }));
    expect(input("subject_repo")).toHaveValue(subject);
    expect(input("tool_repo")).toHaveValue(alternative);
    expect(screen.getByRole("textbox", { name: "Filled prompt preview" })).toHaveValue(
      `Compare ${subject} with ${alternative}.\n${alternative} can assist ${subject}.`,
    );
    first.unmount();
    render(<QuickFillPanel {...props} />);
    expect(input("subject_repo")).toHaveValue(subject);
    expect(input("tool_repo")).toHaveValue(alternative);
    expect(window.localStorage.getItem("prompt-vault:quick-fill-choices:v1")).not.toContain(body);
  });

  it("never silently saves one-off values and provides explicit favorite/forget controls", () => {
    window.localStorage.clear();
    render(<QuickFillPanel templateId="synthetic-prompt-2" title="Comparison" body={body}
      onCopy={vi.fn().mockResolvedValue(undefined)} onClose={vi.fn()} />);
    fireEvent.change(input("subject_repo"), { target: { value: "plain literal" } });
    expect(screen.getByRole("button", { name: "Remember repository for subject_repo" })).toBeDisabled();
    expect(window.localStorage.getItem("prompt-vault:quick-fill-choices:v1")).toBeNull();
    fireEvent.change(input("subject_repo"), { target: { value: subject } });
    fireEvent.click(screen.getByRole("button", { name: "Remember repository for subject_repo" }));
    const privateSearch = screen.getByRole("searchbox", { name: "Find saved repositories for subject_repo" });
    expect(privateSearch).toHaveAttribute("data-feedback-private");
    expect(privateSearch).toHaveAttribute("data-feedback-redact");
    fireEvent.click(screen.getByRole("button", { name: `Pin ${subject}` }));
    expect(screen.getByRole("button", { name: `Unpin ${subject}` })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: `Forget ${subject}` }));
    expect(screen.queryByRole("button", { name: `Use saved ${subject} for subject_repo` })).not.toBeInTheDocument();
    // Forgetting a display catalog entry does not mutate an already rendered prompt.
    expect(input("subject_repo")).toHaveValue(subject);
  });

  it("rejects broken saved state without overwriting it or preventing manual copy", async () => {
    const key = "prompt-vault:quick-fill-choices:v1";
    window.localStorage.setItem(key, "{bad-json");
    const copy = vi.fn().mockResolvedValue(undefined);
    render(<QuickFillPanel templateId="synthetic-prompt-3" title="Comparison" body={body}
      onCopy={copy} onClose={vi.fn()} />);
    expect(screen.getByText("Saved choices could not be read. Existing preferences were not overwritten."))
      .toHaveAttribute("role", "alert");
    fireEvent.change(input("subject_repo"), { target: { value: subject } });
    fireEvent.change(input("tool_repo"), { target: { value: tool } });
    fireEvent.click(screen.getByRole("button", { name: "Remember repository for tool_repo" }));
    expect(screen.getByText(/Saved choices were not changed:/))
      .toHaveAttribute("role", "alert");
    expect(window.localStorage.getItem(key)).toBe("{bad-json");
    fireEvent.click(screen.getByRole("button", { name: "Copy filled prompt" }));
    await waitFor(() => expect(copy).toHaveBeenCalledOnce());
  });
});

describe("Library #154 bulk repository choices", () => {
  const key = "prompt-vault:quick-fill-choices:v1";
  afterEach(() => window.localStorage.clear());

  function openImport(): HTMLElement {
    fireEvent.click(screen.getByText("Import repository names"));
    return screen.getByRole("textbox", { name: "Repository names to import" });
  }

  it("keeps the reviewed spelling when a saved name is typed with different casing", async () => {
    const copy = vi.fn().mockResolvedValue(undefined);
    const props = { templateId: "portfolio-fixture", title: "Comparison", body, onCopy: copy, onClose: vi.fn() };
    const view = render(<QuickFillPanel {...props} />);
    const [subject, tool] = ["Fixture/Subject", "Fixture/Tool"];
    fireEvent.change(openImport(), { target: { value: [subject, tool].join("\n") } });
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    fireEvent.click(screen.getByRole("button", { name: "Add reviewed repositories" }));
    fireEvent.click(screen.getByRole("button", { name: `Use saved ${tool} for tool_repo` }));
    fireEvent.change(input("subject_repo"), { target: { value: subject.toUpperCase() } });
    fireEvent.click(screen.getByRole("button", { name: "Remember repository for subject_repo" }));
    expect(input("subject_repo")).toHaveValue(subject);
    expect(input("tool_repo")).toHaveValue(tool);
    expect(screen.getByRole("button", { name: `Use saved ${subject} for subject_repo` })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("2 of 512 repository names saved.")).toBeVisible();
    const expected = `Compare ${subject} with ${tool}.\n${tool} can assist ${subject}.`;
    expect(screen.getByRole("textbox", { name: "Filled prompt preview" })).toHaveValue(expected);
    fireEvent.click(screen.getByRole("button", { name: "Copy filled prompt" }));
    await waitFor(() => expect(copy).toHaveBeenCalledExactlyOnceWith(expected));
    view.unmount();
    render(<QuickFillPanel {...props} />);
    expect(screen.getByRole("textbox", { name: "Filled prompt preview" })).toHaveValue(expected);
  });

  it("reviews an import, pages through matches, searches and swaps only one slot", async () => {
    const copy = vi.fn().mockResolvedValue(undefined);
    render(<QuickFillPanel templateId="portfolio-fixture" title="Comparison" body={body}
      onCopy={copy} onClose={vi.fn()} />);
    const names = Array.from({ length: 40 }, (_, index) => `Fixture/repo-${String(index).padStart(3, "0")}`);
    const importer = openImport();
    fireEvent.change(importer, { target: { value: names.join("\n") + "\nfixture/REPO-000" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    expect(screen.getByText("40 new; 1 duplicates; 0 invalid.")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "New repository names" })).toHaveValue(names.join("\n"));
    expect(window.localStorage.getItem(key)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add reviewed repositories" }));
    expect(screen.getByText("Added 40 repositories to the local catalog.")).toBeVisible();
    expect(input("subject_repo")).toHaveFocus();
    expect(input("subject_repo")).toHaveValue("");
    expect(input("tool_repo")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Next repositories for subject_repo" }));
    expect(screen.getByRole("button", { name: `Use saved ${names[8]} for subject_repo` })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: `Use saved ${names[8]} for subject_repo` }));
    expect(input("subject_repo")).toHaveFocus();
    fireEvent.change(screen.getByRole("searchbox", { name: "Find saved repositories for tool_repo" }), { target: { value: "039" } });
    fireEvent.click(screen.getByRole("button", { name: `Use saved ${names[39]} for tool_repo` }));
    expect(input("subject_repo")).toHaveValue(names[8]);
    expect(input("tool_repo")).toHaveValue(names[39]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find repositories to manage" }), { target: { value: "039" } });
    fireEvent.click(screen.getByRole("button", { name: `Pin ${names[39]}` }));
    expect(screen.getByRole("button", { name: `Unpin ${names[39]}` })).toBeVisible();
    const expected = `Compare ${names[8]} with ${names[39]}.\n${names[39]} can assist ${names[8]}.`;
    expect(screen.getByRole("textbox", { name: "Filled prompt preview" })).toHaveValue(expected);
    fireEvent.click(screen.getByRole("button", { name: "Copy filled prompt" }));
    await waitFor(() => expect(copy).toHaveBeenCalledExactlyOnceWith(expected));
  });

  it("blocks invalid and changed previews and never writes before explicit confirmation", () => {
    render(<QuickFillPanel templateId="portfolio-fixture" title="Comparison" body={body}
      onCopy={vi.fn()} onClose={vi.fn()} />);
    const importer = openImport();
    fireEvent.change(importer, { target: { value: "Fixture/valid\nnot a repository" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    expect(screen.getByText("Invalid lines: 2.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Add reviewed repositories" })).toBeDisabled();
    expect(window.localStorage.getItem(key)).toBeNull();
    fireEvent.change(importer, { target: { value: "Fixture/valid" } });
    expect(screen.queryByRole("button", { name: "Add reviewed repositories" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    const external = JSON.stringify({ schema: "prompt-vault-quick-fill-choices/1",
      repositories: ["Fixture/external"], favorites: [], recent: [], templates: {} });
    window.localStorage.setItem(key, external);
    fireEvent.click(screen.getByRole("button", { name: "Add reviewed repositories" }));
    expect(screen.getByText(/changed since preview/)).toBeVisible();
    expect(window.localStorage.getItem(key)).toBe(external);
    expect(importer).toHaveValue("Fixture/valid");
    expect(importer).toHaveFocus();
  });
});
