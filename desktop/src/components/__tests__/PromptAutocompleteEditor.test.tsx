// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PromptAutocompleteEditor } from "../PromptAutocompleteEditor";
import { FRAGMENT_STORAGE_KEY, localFragmentStore } from "../../services/promptFragmentStore";
import { PROMPT_FRAGMENT_STARTER_CORPUS } from "../../../../src/domain/promptFragmentCorpus";
import { installFragmentLockFixture } from "../../services/__tests__/fragmentLockFixture";

const session = "d0faaf7c-15ed-4dab-8d67-7060955dac69";
const readOnly = PROMPT_FRAGMENT_STARTER_CORPUS.find((entry) => entry.id === "local/read-only-review")!;
function Harness({ initial = "" }: { initial?: string }): React.JSX.Element {
  const [value, setValue] = useState(initial);
  return <form onSubmit={(event) => { event.preventDefault(); throw new Error("Unexpected submission"); }}>
    <PromptAutocompleteEditor value={value} onChange={setValue} sessionId={session}
      data-feedback-id="editor-test" data-feedback-private data-feedback-redact />
    <button type="submit">Save</button>
  </form>;
}
function type(value: string): HTMLTextAreaElement {
  const input = screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
  return input;
}

describe("shared prompt autocomplete editor", () => {
  beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); installFragmentLockFixture(); });
  afterEach(cleanup);

  it("is opt-in and leaves the textarea unchanged while showing ghost text", () => {
    render(<Harness />);
    const input = type("read o");
    expect(screen.queryByRole("button", { name: "Accept fragment" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Local fragment autocomplete" }));
    expect(screen.getByRole("button", { name: "Accept fragment" })).toBeVisible();
    expect(document.querySelector(".prompt-autocomplete__ghost")).toHaveTextContent(readOnly.body);
    expect(input).toHaveValue("read o");
    expect(localFragmentStore().read().receipts).toHaveLength(0);
  });

  it("accepts only the final line, and standard undo/redo restores exact text and provenance", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    const before = "Keep this prefix.\n\tread o";
    const input = type(before);
    fireEvent.keyDown(input, { key: "Tab" });
    const expanded = `Keep this prefix.\n\t${readOnly.body}`;
    expect(input).toHaveValue(expanded);
    expect(input.selectionStart).toBe(expanded.length);
    expect(input.selectionEnd).toBe(expanded.length);
    expect(localFragmentStore().read().receipts[0]).toMatchObject({ fragmentId: readOnly.id, version: "1.0.0", status: "accepted" });
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(input).toHaveValue(before);
    expect(localFragmentStore().read().receipts[0].status).toBe("undone");
    expect(screen.queryByRole("button", { name: "Accept fragment" })).toBeNull();
    fireEvent.keyDown(input, { key: "z", ctrlKey: true, shiftKey: true });
    expect(input).toHaveValue(expanded);
    expect(localFragmentStore().read().receipts[0].status).toBe("accepted");
  });

  it("keeps accepted text editable and undoes continued typing before the expansion", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    const input = type("read o");
    fireEvent.click(screen.getByRole("button", { name: "Accept fragment" }));
    type(`${readOnly.body} Edited.`);
    fireEvent.keyDown(input, { key: "z", metaKey: true });
    expect(input).toHaveValue(readOnly.body);
    fireEvent.keyDown(input, { key: "z", metaKey: true });
    expect(input).toHaveValue("read o");
  });

  it("dismisses with Escape, narrows on further typing and replaces with a different suggestion", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    const input = type("read o");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Accept fragment" })).toBeNull();
    expect(input).toHaveValue("read o");
    type("read on");
    expect(screen.getByRole("button", { name: "Accept fragment" })).toBeVisible();
    type("repo pre");
    expect(screen.getByRole("status")).toHaveTextContent("Repository preflight");
  });

  it("does not accept Shift+Tab, modified Tab, IME Tab or a selection/mid-text caret", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    const input = type("read o");
    for (const modifiers of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }]) {
      expect(fireEvent.keyDown(input, { key: "Tab", ...modifiers })).toBe(true);
      expect(input).toHaveValue("read o");
    }
    input.setSelectionRange(0, 2);
    fireEvent.select(input);
    expect(screen.queryByRole("button", { name: "Accept fragment" })).toBeNull();
  });

  it("exposes ambiguity for explicit selection without a Tab default", () => {
    const store = localFragmentStore();
    store.install([readOnly, { ...readOnly, id: "local/alternate", title: "Alternate review", body: "A different visible expansion." }]);
    store.setEnabled(true);
    render(<Harness />);
    const input = type("read o");
    expect(screen.getByRole("status")).toHaveTextContent("Several fragments match");
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
    expect(input).toHaveValue("read o");
    fireEvent.click(screen.getByText("Alternate review · v1.0.0"));
    fireEvent.click(screen.getByRole("button", { name: "Use Alternate review" }));
    expect(input).toHaveValue("A different visible expansion.");
  });

  it("fails closed for stale/disabled suggestions and storage failures", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    const input = type("read o");
    localFragmentStore().setVersionEnabled(readOnly.id, readOnly.version, false);
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("read o");
    expect(screen.getByRole("alert")).toHaveTextContent("No text was inserted");
    expect(localFragmentStore().read().receipts).toHaveLength(0);
  });

  it("keeps ordinary editing available when storage is corrupt", () => {
    localStorage.setItem(FRAGMENT_STORAGE_KEY, "{corrupt");
    render(<Harness />);
    expect(type("Ordinary editable text")).toHaveValue("Ordinary editable text");
    expect(screen.getByRole("checkbox")).toBeDisabled();
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe("{corrupt");
  });

  it("handles browser history input events as an editor undo transaction", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    const input = type("read o");
    fireEvent.keyDown(input, { key: "Tab" });
    fireEvent(input, new InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, cancelable: true }));
    expect(input).toHaveValue("read o");
    fireEvent(input, new InputEvent("beforeinput", { inputType: "historyRedo", bubbles: true, cancelable: true }));
    expect(input).toHaveValue(readOnly.body);
  });

  it("does not intercept Tab for an expansion that would change no text", () => {
    const store = localFragmentStore();
    store.install([{ ...readOnly, body: "read only" }]);
    store.setEnabled(true);
    render(<Harness />);
    const input = type("read only");
    expect(screen.queryByRole("button", { name: "Accept fragment" })).toBeNull();
    expect(fireEvent.keyDown(input, { key: "Tab" })).toBe(true);
  });
});
