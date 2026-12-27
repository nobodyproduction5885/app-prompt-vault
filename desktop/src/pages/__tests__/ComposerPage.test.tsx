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
import { ComposerPage } from "../ComposerPage";

const api = vi.hoisted(() => ({
  listComponentRecords: vi.fn(),
  listCompositionRecords: vi.fn(),
  saveComponent: vi.fn(),
  saveComposition: vi.fn(),
  compileComposition: vi.fn(),
}));

const clipboard = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn(),
}));

const toast = vi.hoisted(() => ({
  addToast: vi.fn(),
}));

vi.mock("../../services/composerApi", () => api);
vi.mock("../../lib/clipboard", () => clipboard);
vi.mock("../../components/Toast", () => ({
  useToast: () => toast,
}));

const component = {
  id: "context",
  version: "1.0.0",
  title: "Repository context",
  category: "context",
  body: "SOURCE COMPONENT TEXT",
};

describe("ComposerPage", () => {
  beforeEach(() => {
    api.listComponentRecords.mockReset().mockResolvedValue([
      { promptId: "component-prompt", component },
    ]);
    api.listCompositionRecords.mockReset().mockResolvedValue([]);
    api.saveComponent.mockReset();
    api.saveComposition.mockReset();
    api.compileComposition.mockReset().mockResolvedValue({
      ok: true,
      composition: {
        id: "daily",
        version: "1.0.0",
        title: "Daily",
        separator: "\n\n",
        components: [
          {
            componentId: "context",
            componentVersion: "1.0.0",
            enabled: true,
            priority: 100,
            order: 1,
          },
        ],
      },
      compiled: {
        text: "SOURCE COMPONENT TEXT",
        digest:
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        components: [
          {
            id: "context",
            version: "1.0.0",
            priority: 100,
            order: 1,
            digest:
              "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          },
        ],
      },
    });
    clipboard.copyTextToClipboard.mockReset().mockResolvedValue(undefined);
    toast.addToast.mockReset();
  });

  afterEach(() => cleanup());

  async function selectComponentAndFillComposition(): Promise<void> {
    render(<ComposerPage />);
    await screen.findAllByText("Repository context");

    const checkbox = screen.getAllByRole("checkbox")[0];
    fireEvent.click(checkbox);

    const id = screen.getByLabelText("Composition ID");
    fireEvent.change(id, { target: { value: "daily" } });
    const versions = screen.getAllByLabelText("Version", { selector: "input" });
    fireEvent.change(versions.at(-1)!, {
      target: { value: "1.0.0" },
    });
  }

  it("copies the exact deterministic preview and allows transient editing without source mutation", async () => {
    await selectComponentAndFillComposition();
    fireEvent.click(screen.getByRole("button", { name: "Compile preview" }));

    const output = await screen.findByRole("textbox", { name: /^Editable compiled output/ });
    expect(output).toHaveValue("SOURCE COMPONENT TEXT");

    fireEvent.change(output, { target: { value: "EDITED COPY ONLY" } });
    expect(
      screen.getByText(/Edited locally for this copy only/),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Copy exact preview" }));
    await waitFor(() =>
      expect(clipboard.copyTextToClipboard).toHaveBeenCalledWith(
        "EDITED COPY ONLY",
      ),
    );
    expect(api.saveComponent).not.toHaveBeenCalled();
  });

  it("supports one-action deterministic compile-to-clipboard", async () => {
    await selectComponentAndFillComposition();
    fireEvent.click(screen.getByRole("button", { name: "Compile & copy" }));

    await waitFor(() =>
      expect(clipboard.copyTextToClipboard).toHaveBeenCalledWith(
        "SOURCE COMPONENT TEXT",
      ),
    );
    expect(api.compileComposition).toHaveBeenCalledTimes(1);
  });
});
