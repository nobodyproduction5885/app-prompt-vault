// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PromptAutocompleteEditor } from "../PromptAutocompleteEditor";
import { FRAGMENT_STORAGE_KEY, localFragmentStore } from "../../services/promptFragmentStore";
import { installFragmentLockFixture } from "../../services/__tests__/fragmentLockFixture";
import { PROMPT_FRAGMENT_STARTER_CORPUS } from "../../../../src/domain/promptFragmentCorpus";
import { nextFragmentWordEnd, promptFragmentDigest } from "../../../../src/domain/promptFragments";

const session = "d0faaf7c-15ed-4dab-8d67-7060955dac69";
const base = PROMPT_FRAGMENT_STARTER_CORPUS.find((fragment) => fragment.id === "local/read-only-review")!;
function Harness(): React.JSX.Element {
  const [value, setValue] = useState("");
  return <PromptAutocompleteEditor value={value} onChange={setValue} sessionId={session}
    data-feedback-id="fixture" data-feedback-private data-feedback-redact />;
}
function type(value: string): HTMLTextAreaElement {
  const input = screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement;
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
  return input;
}
function fill(name: string, value: string): void {
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
}

describe("fragment refinement UI", () => {
  beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); installFragmentLockFixture(); });
  afterEach(cleanup);

  it("authors, inspects, versions and toggles exact local snapshots", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Manage fragments (0 versions)"));
    fireEvent.click(screen.getByRole("button", { name: "Create local fragment" }));
    fill("Fragment id", "local/fixture"); fill("Fragment title", "Synthetic fixture");
    expect(fireEvent.keyDown(screen.getByRole("textbox", { name: "Fragment id" }), { key: "Enter" })).toBe(false);
    fill("Fragment body", "A first body."); fill("Fragment triggers", "fixture expansion");
    fireEvent.click(screen.getByRole("button", { name: "Save fragment version" }));
    const original = localFragmentStore().read().records[0];
    expect(original.fragment.body).toBe("A first body.");
    fireEvent.click(screen.getByText("Synthetic fixture · local/fixture · v1.0.0"));
    expect(screen.getByText(original.digest)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "New version of local/fixture v1.0.0" }));
    expect(screen.getByRole("textbox", { name: "Fragment id" })).toHaveAttribute("readonly");
    fill("Fragment version", "1.0.1"); fill("Fragment body", "A second body.");
    fireEvent.click(screen.getByRole("button", { name: "Save fragment version" }));
    expect(localFragmentStore().read().records[0]).toEqual(original);
    expect(localFragmentStore().read().records[1].fragment.body).toBe("A second body.");
    fireEvent.click(screen.getByRole("checkbox", { name: "Enable local/fixture v1.0.0" }));
    expect(localFragmentStore().read().disabledVersions).toEqual(["local/fixture@1.0.0"]);
    expect(localFragmentStore().read().records[0].digest).toBe(original.digest);
  });

  it("keeps invalid authoring drafts editable and refuses historical overwrite", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    fireEvent.click(screen.getByText("Manage fragments (6 versions)"));
    fireEvent.click(screen.getByRole("button", { name: "Create local fragment" }));
    fireEvent.click(screen.getByRole("button", { name: "Save fragment version" }));
    expect(screen.getByRole("textbox", { name: "Fragment id" })).toBeEnabled();
    fill("Fragment id", base.id); fill("Fragment title", "Attempted overwrite");
    fill("Fragment body", "Different"); fill("Fragment triggers", "read only");
    fireEvent.click(screen.getByRole("button", { name: "Save fragment version" }));
    expect(screen.getByText(/That exact version already exists/)).toBeVisible();
    expect(localFragmentStore().read().records.find((record) => record.fragment.id === base.id)?.digest).toBe(promptFragmentDigest(base));
  });

  it("requires opt-in and rejects an unreviewed organization JSON file without touching local fragments", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Manage fragments (0 versions)"));
    fireEvent.click(screen.getByText("Import one reviewed organization rule (manual pilot)"));
    const input = screen.getByLabelText("Reviewed organization task bundle") as HTMLInputElement;
    expect(input).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Local fragment autocomplete" }));
    expect(input).toBeEnabled();
    const before = localStorage.getItem(FRAGMENT_STORAGE_KEY);
    const file = new File(['{"untrusted":true}'], "untrusted.json", { type: "application/json" });
    Object.defineProperty(file, "text", { value: async () => '{"untrusted":true}' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText(/does not match the reviewed bundle SHA-256/)).toBeVisible());
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(before);
    expect(localFragmentStore().read().records).toHaveLength(6);
    expect(input.value).toBe("");
  });

  it("accepts words and remainder as separate partial events with exact reversible selections", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    const input = type("Keep prefix.\n\tread o");
    const firstEnd = nextFragmentWordEnd(base.body, 0);
    const secondEnd = nextFragmentWordEnd(base.body, firstEnd);
    fireEvent.click(screen.getByRole("button", { name: "Accept next word" }));
    expect(input).toHaveValue("Keep prefix.\n\t" + base.body.slice(0, firstEnd));
    fireEvent.click(screen.getByRole("button", { name: "Accept next word" }));
    expect(input).toHaveValue("Keep prefix.\n\t" + base.body.slice(0, secondEnd));
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(input.selectionStart).toBe("Keep prefix.\n\t".length + firstEnd);
    expect(input.selectionEnd).toBe(input.selectionStart);
    expect(localFragmentStore().read().receipts.map((receipt) => receipt.status)).toEqual(["accepted", "undone"]);
    fireEvent.keyDown(input, { key: "z", ctrlKey: true, shiftKey: true });
    expect(input).toHaveValue("Keep prefix.\n\t" + base.body.slice(0, secondEnd));
    expect(input.selectionStart).toBe(input.value.length);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Accept remaining text" }));
    expect(input).toHaveValue("Keep prefix.\n\t" + base.body);
    expect(localFragmentStore().read().receipts.map((receipt) => receipt.acceptance?.kind)).toEqual(["partial", "partial", "partial"]);
    for (let index = 0; index < 3; index++) fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(input).toHaveValue("Keep prefix.\n\tread o");
    expect(localFragmentStore().read().receipts.every((receipt) => receipt.status === "undone")).toBe(true);
  });

  it("resolves fragment slots as plain text without reinterpreting ordinary prompt variables", () => {
    const store = localFragmentStore();
    store.install([{ ...base, body: "Review {{repo}}. {{notes}}", slots: [{ name: "repo", required: true }, { name: "notes", required: false }] }]);
    store.setEnabled(true);
    render(<Harness />);
    const input = type("read o");
    fireEvent.click(screen.getByRole("button", { name: "Fill fragment slots" }));
    expect(input).toHaveValue("read o");
    expect(screen.getByRole("button", { name: "Accept resolved fragment" })).toBeDisabled();
    fill("Slot repo (required)", '<b>fixture</b> $&');
    fireEvent.click(screen.getByRole("button", { name: "Leave notes empty" }));
    fireEvent.click(screen.getByText("Resolved preview"));
    expect(screen.getByText('Review <b>fixture</b> $&.')).toBeVisible();
    expect(document.querySelector("b")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Accept resolved fragment" }));
    expect(input).toHaveValue('Review <b>fixture</b> $&. ');
    expect(store.read().receipts[0].acceptance?.kind).toBe("resolved-slots");
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(input).toHaveValue("read o");
    type("Keep {{repo}} visible");
    expect(input).toHaveValue("Keep {{repo}} visible");
    expect(input.checkValidity()).toBe(true);
    expect(screen.queryByRole("button", { name: /Edit slot/ })).toBeNull();
  });

  it("stops a partial continuation when autocomplete or its exact version is disabled", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    type("read o");
    fireEvent.click(screen.getByRole("button", { name: "Accept next word" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Local fragment autocomplete" }));
    expect(screen.queryByRole("button", { name: "Accept next word" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Local fragment autocomplete" }));
    expect(screen.getByRole("button", { name: "Accept next word" })).toBeVisible();
    fireEvent.click(screen.getByText("Manage fragments (6 versions)"));
    fireEvent.click(screen.getByText(`${base.title} · ${base.id} · v${base.version}`));
    fireEvent.click(screen.getByRole("checkbox", { name: `Enable ${base.id} v${base.version}` }));
    expect(screen.queryByRole("button", { name: "Accept next word" })).toBeNull();
  });

  it("prevents context inputs from implicitly submitting the enclosing prompt form", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Suggestion context"));
    expect(fireEvent.keyDown(screen.getByRole("textbox", { name: "Context repository" }), { key: "Enter" })).toBe(false);
  });

  it("refuses stale undo atomically, retains text and retries after explicit reload", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    const input = type("read o");
    fireEvent.keyDown(input, { key: "Tab" });
    localFragmentStore().setVersionEnabled(base.id, base.version, false);
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(input).toHaveValue(base.body);
    expect(localFragmentStore().read().receipts[0].status).toBe("accepted");
    expect(screen.getByRole("alert")).toHaveTextContent("Text and history are unchanged");
    fireEvent.click(screen.getByRole("button", { name: "Reload autocomplete" }));
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(input).toHaveValue("read o");
    expect(localFragmentStore().read().receipts[0].status).toBe("undone");
  });

  it("detects storage changes without polling and keeps ordinary edits available", () => {
    localFragmentStore().setEnabled(true);
    render(<Harness />);
    const input = type("read o");
    localFragmentStore().setEnabled(false);
    fireEvent(window, new StorageEvent("storage", { key: FRAGMENT_STORAGE_KEY }));
    expect(screen.queryByRole("button", { name: "Accept fragment" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Fragment state changed");
    expect(type("Ordinary edit")).toHaveValue("Ordinary edit");
    expect(input).toBeEnabled();
  });

  it("refuses a second mounted fragment editor and hosts without locks", () => {
    localFragmentStore().setEnabled(true);
    const first = render(<Harness />);
    const second = render(<Harness />);
    expect(within(second.container).getByRole("alert")).toHaveTextContent("Another editor owns fragments");
    expect(within(second.container).getByRole("checkbox", { name: "Local fragment autocomplete" })).toBeDisabled();
    first.unmount(); second.unmount();
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    render(<Harness />);
    expect(screen.getByRole("alert")).toHaveTextContent("cannot coordinate fragment editing safely");
    expect(type("Still editable")).toHaveValue("Still editable");
  });
});
