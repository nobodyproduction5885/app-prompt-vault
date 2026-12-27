// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { CreatePromptPage } from "../CreatePromptPage";
import { EditPromptPage } from "../EditPromptPage";
import { localFragmentStore } from "../../services/promptFragmentStore";
import { PROMPT_FRAGMENT_STARTER_CORPUS } from "../../../../src/domain/promptFragmentCorpus";
import { installFragmentLockFixture } from "../../services/__tests__/fragmentLockFixture";

const api = vi.hoisted(() => ({ createPrompt: vi.fn(), addPromptVersion: vi.fn(), getPromptById: vi.fn(), listPromptVersions: vi.fn(), updatePrompt: vi.fn() }));
vi.mock("../../services/promptApi", () => api);
vi.mock("../../components/Toast", () => ({ useToast: () => ({ addToast: vi.fn() }) }));
const prompt = { id: "prompt-1", slug: "test", title: "Test prompt", tags: [], createdAt: "2026-01-01", updatedAt: "2026-01-01", latestVersion: { id: "version-1", semanticVersion: "1.0.0", body: "Keep this line.\n", updatedAt: "2026-01-01" } };
const readOnly = PROMPT_FRAGMENT_STARTER_CORPUS.find((entry) => entry.id === "local/read-only-review")!;
function route(path: string): void {
  render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/create" element={<CreatePromptPage />} />
    <Route path="/edit/:id" element={<EditPromptPage />} />
    <Route path="/" element={<p>Saved destination</p>} />
  </Routes></MemoryRouter>);
}

describe.each(["create", "edit"] as const)("%s autocomplete integration", (mode) => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
    installFragmentLockFixture();
    api.createPrompt.mockResolvedValue(prompt);
    api.addPromptVersion.mockResolvedValue({ id: "version-2" });
    api.getPromptById.mockResolvedValue(prompt);
    api.listPromptVersions.mockResolvedValue([prompt.latestVersion]);
    api.updatePrompt.mockResolvedValue(prompt);
  });
  afterEach(cleanup);

  async function open(): Promise<HTMLTextAreaElement> {
    route(mode === "create" ? "/create" : "/edit/prompt-1");
    const input = await screen.findByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement;
    expect(input).toHaveAttribute("data-feedback-id", `prompt-vault.editor.${mode}.body`);
    expect(input).toHaveAttribute("data-feedback-private", "true");
    expect(input).toHaveAttribute("data-feedback-redact", "true");
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Test prompt" } });
    return input;
  }

  if (mode === "create") {
    it("restores a saved draft session before the first fragment editor mount", async () => {
      const saved = {
        fragmentSessionId: "d0faaf7c-15ed-4dab-8d67-7060955dac69",
        title: "Retained synthetic draft",
        body: "Previously typed synthetic text.",
        tags: "", category: "", isFavorite: false, rating: "",
      };
      localStorage.setItem("prompt-vault-create-form-v2", JSON.stringify(saved));
      localFragmentStore().setEnabled(true);

      route("/create");

      expect(await screen.findByRole("textbox", { name: "Prompt" })).toHaveValue(saved.body);
      expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue(saved.title);
      await waitFor(() => expect(screen.getByRole("checkbox", { name: "Local fragment autocomplete" })).toBeEnabled());
      expect(screen.queryByText(/Another editor owns fragments/)).toBeNull();
      // The old post-mount draft restore would remount the keyed editor,
      // making a second non-waiting Web Lock request before release settled.
      expect(navigator.locks.request).toHaveBeenCalledTimes(1);
      expect(JSON.parse(localStorage.getItem("prompt-vault-create-form-v2")!)).toMatchObject(saved);
      expect(api.createPrompt).not.toHaveBeenCalled();
    });
  }

  it("previews, dismisses, accepts and undoes without any prompt writes", async () => {
    localFragmentStore().setEnabled(true);
    const input = await open();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "Keep this line.\nread o" } });
    expect(input).toHaveValue("Keep this line.\nread o");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Accept fragment" })).toBeNull();
    fireEvent.change(input, { target: { value: "Keep this line.\nread on" } });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue(`Keep this line.\n${readOnly.body}`);
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(input).toHaveValue("Keep this line.\nread on");
    expect(api.createPrompt).not.toHaveBeenCalled();
    expect(api.addPromptVersion).not.toHaveBeenCalled();
    expect(api.updatePrompt).not.toHaveBeenCalled();
  });

  it("saves edited accepted text through the ordinary prompt API and links its receipt", async () => {
    localFragmentStore().setEnabled(true);
    const input = await open();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "read o" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept fragment" }));
    fireEvent.change(input, { target: { value: `${readOnly.body} Owner edit.` } });
    expect(api.createPrompt).not.toHaveBeenCalled();
    expect(api.addPromptVersion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: mode === "create" ? "Save prompt" : "Save changes" }));
    await screen.findByText("Saved destination");
    const save = mode === "create" ? api.createPrompt : api.addPromptVersion;
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toMatchObject({ body: `${readOnly.body} Owner edit.` });
    expect(save.mock.calls[0][0]).not.toHaveProperty("fragments");
    expect(save.mock.calls[0][0]).not.toHaveProperty("fragmentSessionId");
    expect(localFragmentStore().read().receipts[0]).toMatchObject({ promptId: "prompt-1", promptVersionId: mode === "create" ? "version-1" : "version-2", fragmentId: readOnly.id, version: "1.0.0" });
  });

  it("preserves ordinary opt-out save behavior without creating a fragment store", async () => {
    const input = await open();
    fireEvent.change(input, { target: { value: "Ordinary body" } });
    fireEvent.click(screen.getByRole("button", { name: mode === "create" ? "Save prompt" : "Save changes" }));
    await screen.findByText("Saved destination");
    expect(localFragmentStore().read()).toMatchObject({ enabled: false, records: [], receipts: [] });
  });

  it("creates a reviewed reusable template with independent slots, without writing before Save", async () => {
    const input = await open();
    const source = "Compare Nobodyworld/app-prompt-vault with Nobodyworld/demo-command-tools.";
    fireEvent.change(input, { target: { value: source } });
    fireEvent.click(screen.getByRole("button", { name: "Review repository mentions" }));
    expect(screen.getByRole("heading", { name: "Review repository names" })).toHaveFocus();
    for (const [repository, slot] of [
      ["Nobodyworld/app-prompt-vault", "subject_repo"],
      ["Nobodyworld/demo-command-tools", "tool_repo"],
    ]) {
      fireEvent.change(screen.getByRole("combobox", {
        name: "Bind occurrence at " + source.indexOf(repository),
      }), { target: { value: slot } });
    }
    const expected = "Compare {{subject_repo}} with {{tool_repo}}.";
    expect(screen.getByRole("textbox", { name: "Reviewed full template preview" }))
      .toHaveValue(expected);
    expect(api.createPrompt).not.toHaveBeenCalled();
    expect(api.addPromptVersion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply reviewed template to draft" }));
    expect(screen.getByRole("button", { name: "Review repository mentions" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue(expected);
    fireEvent.click(screen.getByRole("button", {
      name: mode === "create" ? "Save prompt" : "Save changes",
    }));
    await screen.findByText("Saved destination");
    const save = mode === "create" ? api.createPrompt : api.addPromptVersion;
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0]).toMatchObject({ body: expected });
  });

  it("preserves ordinary Prompt Vault template variables instead of treating them as fragment slots", async () => {
    const input = await open();
    fireEvent.change(input, { target: { value: "Hello {{name}} from {{team}}" } });
    fireEvent.click(screen.getByRole("button", { name: mode === "create" ? "Save prompt" : "Save changes" }));
    await screen.findByText("Saved destination");
    const save = mode === "create" ? api.createPrompt : api.addPromptVersion;
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toMatchObject({ body: "Hello {{name}} from {{team}}" });
  });

  it("does not attribute new receipts created while Save is pending to the earlier saved text", async () => {
    localFragmentStore().setEnabled(true);
    let finish!: (value: unknown) => void;
    const save = mode === "create" ? api.createPrompt : api.addPromptVersion;
    save.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const input = await open();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "read o" } });
    fireEvent.keyDown(input, { key: "Tab" });
    fireEvent.click(screen.getByRole("button", { name: mode === "create" ? "Save prompt" : "Save changes" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    fireEvent.change(input, { target: { value: "local han" } });
    fireEvent.keyDown(input, { key: "Tab" });
    finish(mode === "create" ? prompt : { id: "version-2" });
    if (mode === "create") await screen.findByText("Saved destination");
    else await screen.findByText(/Prompt saved\. Local fragment history could not be linked/);
    expect(localFragmentStore().read().receipts.every((receipt) => !receipt.promptVersionId)).toBe(true);
  });

  it("restores profile provenance when reopening an edit page", async () => {
    localFragmentStore().setEnabled(true);
    const input = await open();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "read o" } });
    fireEvent.keyDown(input, { key: "Tab" });
    fireEvent.click(screen.getByRole("button", { name: mode === "create" ? "Save prompt" : "Save changes" }));
    await screen.findByText("Saved destination");
    cleanup();
    route("/edit/prompt-1");
    await screen.findByRole("textbox", { name: "Prompt" });
    fireEvent.click(screen.getByText("Fragment history (1)"));
    await waitFor(() => expect(screen.getByText(/local\/read-only-review · v1.0.0 · accepted/)).toBeVisible());
  });
});
