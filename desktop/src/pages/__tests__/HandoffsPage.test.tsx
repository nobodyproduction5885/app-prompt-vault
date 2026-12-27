// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HandoffsPage } from "../HandoffsPage";

const api = vi.hoisted(() => ({
  listHandoffRecipeRecords: vi.fn(),
  resolveHandoff: vi.fn(),
  saveHandoffRecipe: vi.fn(),
  exportDesktopHandoffCatalog: vi.fn(),
  installStarterHandoffRecipes: vi.fn(),
}));

const clipboard = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn(),
}));

const toast = vi.hoisted(() => ({
  addToast: vi.fn(),
}));

vi.mock("../../services/handoffApi", () => api);
vi.mock("../../lib/clipboard", () => clipboard);
vi.mock("../../components/Toast", () => ({
  useToast: () => toast,
}));

const recipe = {
  id: "repo-change",
  version: "1.0.0",
  description: "Synthetic recipe",
  projectIdentity: "app-prompt-vault",
  template: "Do {{param:mode}} work.",
  parameters: {
    mode: {
      type: "string",
      required: true,
    },
  },
  allowedScope: {
    commit: false,
    push: false,
    maxPublication: "none",
    transports: ["clipboard"],
  },
};

describe("HandoffsPage", () => {
  beforeEach(() => {
    api.listHandoffRecipeRecords.mockReset().mockResolvedValue([
      { promptId: "prompt-1", recipe },
    ]);
    api.resolveHandoff.mockReset().mockResolvedValue({
      ok: true,
      handoff: {
        protocol: "pv-handoff/1",
        recipe: "repo-change",
        recipeVersion: "1.0.0",
        project: "app-prompt-vault",
        task: "Synthetic task",
        exclusions: [],
        parameters: {},
        evidence: [],
        scope: {
          commit: false,
          push: false,
          publication: "none",
          transport: "clipboard",
        },
      },
      expandedText: "EXACT EXPANDED OUTPUT\n",
      expandedDigest:
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      dependencies: [
        {
          kind: "recipe",
          id: "repo-change",
          version: "1.0.0",
          digest:
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        },
      ],
      scope: {
        commit: false,
        push: false,
        publication: "none",
        transport: "clipboard",
      },
    });
    api.saveHandoffRecipe.mockReset().mockResolvedValue({
      created: true,
      promptId: "prompt-1",
      recipe,
    });
    api.installStarterHandoffRecipes.mockReset().mockResolvedValue({ created: 0, unchanged: 4 });
    api.exportDesktopHandoffCatalog.mockReset().mockResolvedValue({
      catalog: {
        schema: "prompt-vault-handoff-catalog/1",
        handoffProtocol: "pv-handoff/1",
        recipes: [],
      },
      machineReadable: '{"safe":"catalog"}\n',
      chatFriendly: "SAFE CHAT CATALOG\n",
    });
    clipboard.copyTextToClipboard.mockReset().mockResolvedValue(undefined);
    toast.addToast.mockReset();
  });

  afterEach(() => cleanup());

  it("invalidates a successful preview as soon as compact input changes", async () => {
    render(<HandoffsPage />);
    await screen.findAllByText("repo-change@1.0.0");

    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    const preview = screen.getByRole("textbox", { name: /^Expanded preview/ });
    await waitFor(() => expect(preview).toHaveValue("EXACT EXPANDED OUTPUT\n"));
    expect(preview).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Copy expanded handoff" }),
    ).toBeEnabled();

    const compact = within(screen.getByRole("region", { name: "Compact handoff" })).getByRole("textbox", { name: /^Compact input/ });
    fireEvent.change(compact, {
      target: { value: "pv-handoff/1\ntask=\"Changed\"" },
    });

    expect(preview).toHaveValue("");
    expect(screen.getByText("expanded · not copied")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Copy expanded handoff" }),
    ).toBeDisabled();
  });

  it("marks copy only after the clipboard promise succeeds and keeps the session receipt", async () => {
    render(<HandoffsPage />);
    await screen.findAllByText("repo-change@1.0.0");

    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    await screen.findByText("expanded · not copied");

    fireEvent.click(
      screen.getByRole("button", { name: "Copy expanded handoff" }),
    );
    await waitFor(() =>
      expect(clipboard.copyTextToClipboard).toHaveBeenCalledWith(
        "EXACT EXPANDED OUTPUT\n",
      ),
    );
    expect(await screen.findByText("expanded · copied")).toBeVisible();
  });

  it("copies only the selected catalog representation", async () => {
    render(<HandoffsPage />);
    await screen.findAllByText("repo-change@1.0.0");

    fireEvent.click(screen.getByRole("button", { name: "Copy chat catalog" }));

    await waitFor(() =>
      expect(api.exportDesktopHandoffCatalog).toHaveBeenCalledWith([
        { id: "repo-change", version: "1.0.0" },
      ]),
    );
    expect(clipboard.copyTextToClipboard).toHaveBeenCalledWith(
      "SAFE CHAT CATALOG\n",
    );
  });
});
