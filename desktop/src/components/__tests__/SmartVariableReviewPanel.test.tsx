// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SmartVariableReviewPanel } from "../SmartVariableReviewPanel";

afterEach(cleanup);

const original = [
  "Review Nobodyworld/dev-dependency-governor and Nobodyworld/demo-command-tools.",
  "dev-dependencygovernor and the governor refer to the subject.",
  "Toolkit is the tool, not the governor.",
].join("\n");

function spell(name: string, slot: string): void {
  const label = screen.getByText((_, element) =>
    element?.tagName === "STRONG" &&
    element.textContent?.startsWith(name + " — ") === true);
  const container = label.closest(".smart-variable-review__group");
  if (!container) throw new Error("Synthetic review group missing");
  fireEvent.change(within(container as HTMLElement).getByRole("combobox", { name: "Group slot for " + name }), {
    target: { value: slot },
  });
  fireEvent.click(within(container as HTMLElement).getByRole("button", { name: "Approve this spelling" }));
}

describe("SmartVariableReviewPanel", () => {
  it("requires explicit per-spelling review of two independent slots and exact source snapshot", () => {
    const apply = vi.fn();
    render(<SmartVariableReviewPanel body={original} onApply={apply} onClose={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Apply reviewed template to draft" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", {
      name: "Possible nicknames for nobodyworld/dev-dependency-governor",
    }), { target: { value: "the governor" } });
    fireEvent.change(screen.getByRole("textbox", {
      name: "Possible nicknames for nobodyworld/demo-command-tools",
    }), { target: { value: "Toolkit" } });

    spell("Nobodyworld/dev-dependency-governor", "subject_repo");
    spell("dev-dependencygovernor", "subject_repo");
    spell("the governor", "subject_repo");
    spell("Nobodyworld/demo-command-tools", "tool_repo");
    spell("Toolkit", "tool_repo");

    const expected = [
      "Review {{subject_repo}} and {{tool_repo}}.",
      "{{subject_repo}} and {{subject_repo}} refer to the subject.",
      "{{tool_repo}} is the tool, not {{subject_repo}}.",
    ].join("\n");
    expect(screen.getByRole("textbox", { name: "Reviewed full template preview" })).toHaveValue(expected);
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply reviewed template to draft" }));
    expect(apply).toHaveBeenCalledExactlyOnceWith(original, expected);
  });

  it("one-click binds independent repository groups without a dropdown or implicit alias approval", () => {
    const apply = vi.fn();
    const view = render(<SmartVariableReviewPanel body={original} onApply={apply} onClose={vi.fn()} />);
    const subject = screen.getByRole("button", {
      name: "Bind all Nobodyworld/dev-dependency-governor to subject_repo",
    });
    const tool = screen.getByRole("button", {
      name: "Bind all Nobodyworld/demo-command-tools to tool_repo",
    });

    fireEvent.click(subject);
    expect(subject).toHaveAttribute("aria-pressed", "true");
    expect(tool).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("textbox", { name: "Reviewed full template preview" }))
      .toHaveValue(original.replaceAll("Nobodyworld/dev-dependency-governor", "{{subject_repo}}"));
    expect(apply).not.toHaveBeenCalled();

    fireEvent.click(tool);
    expect(tool).toHaveAttribute("aria-pressed", "true");
    const reviewed = original
      .replaceAll("Nobodyworld/dev-dependency-governor", "{{subject_repo}}")
      .replaceAll("Nobodyworld/demo-command-tools", "{{tool_repo}}");
    expect(screen.getByRole("textbox", { name: "Reviewed full template preview" }))
      .toHaveValue(reviewed);
    fireEvent.click(screen.getByRole("button", { name: "Apply reviewed template to draft" }));
    expect(apply).toHaveBeenCalledExactlyOnceWith(original, reviewed);

    view.rerender(<SmartVariableReviewPanel body={original + "\nchanged"} onApply={apply} onClose={vi.fn()} />);
    expect(subject).toBeDisabled();
    expect(tool).toBeDisabled();
    expect(screen.getByRole("button", { name: "Apply reviewed template to draft" }))
      .toBeDisabled();
  });

  it("can bind individual occurrences without trusting a group's default and preserves ignored text", () => {
    const apply = vi.fn();
    render(<SmartVariableReviewPanel body={original} onApply={apply} onClose={vi.fn()} />);
    const at = original.indexOf("Nobodyworld/dev-dependency-governor");
    const occurrence = screen.getByRole("combobox", { name: "Bind occurrence at " + at });
    const descriptionId = occurrence.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(descriptionId!)).toHaveTextContent(
      "Nobodyworld/dev-dependency-governor",
    );
    fireEvent.change(occurrence, {
      target: { value: "subject_repo" },
    });
    expect(screen.getByRole("textbox", { name: "Reviewed full template preview" }))
      .toHaveValue(original.replace("Nobodyworld/dev-dependency-governor", "{{subject_repo}}"));
    fireEvent.click(screen.getByRole("button", { name: "Apply reviewed template to draft" }));
    expect(apply).toHaveBeenCalledOnce();
  });

  it("does not apply stale source offsets after the caller edits a draft", () => {
    const apply = vi.fn();
    const view = render(<SmartVariableReviewPanel body={original} onApply={apply} onClose={vi.fn()} />);
    const at = original.indexOf("Nobodyworld/dev-dependency-governor");
    fireEvent.change(screen.getByRole("combobox", { name: "Bind occurrence at " + at }), {
      target: { value: "subject_repo" },
    });
    view.rerender(<SmartVariableReviewPanel body={original + "\nnew user edits"} onApply={apply} onClose={vi.fn()} />);
    expect(screen.getByText("The editor changed. Close and reopen the review to rescan.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Apply reviewed template to draft" })).toBeDisabled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("rejects duplicate repository candidates without altering an approved snapshot", () => {
    const apply = vi.fn();
    render(<SmartVariableReviewPanel body={original} onApply={apply} onClose={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Additional repository display name" }), {
      target: { value: "nobodyworld/demo-command-tools" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add repository" }));
    expect(screen.getByText("Duplicate repository identity.")).toBeVisible();
    expect(apply).not.toHaveBeenCalled();
  });
});
