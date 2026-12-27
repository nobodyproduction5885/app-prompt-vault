// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({
  // This module probes the host at import time, before beforeEach runs.
  isTauri: vi.fn(() => true),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => core);

import { createPrompt, searchPrompts } from "../promptApi";

const prompts = [
  {
    id: "native-1", slug: "alpha", title: "Review adapter",
    description: "Native fixture", category: "Work",
    tags: ["review"], createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    latestVersion: { id: "v1", body: "Inspect safely.", semanticVersion: "1.0.0" },
  },
  {
    id: "native-2", slug: "beta", title: "Other prompt",
    description: "Second fixture", category: "Personal",
    tags: ["other"], createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    latestVersion: { id: "v2", body: "Use plain words.", semanticVersion: "1.0.0" },
  },
];

describe("native prompt API command parity", () => {
  beforeEach(() => {
    core.invoke.mockReset();
    core.isTauri.mockReset();
    core.isTauri.mockReturnValue(true);
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => vi.unstubAllGlobals());

  it("filters and pages via registered list_prompts rather than missing search_prompts", async () => {
    core.invoke.mockResolvedValue({ prompts });
    await expect(searchPrompts({ text: "inspect", tag: "review", category: "work" }))
      .resolves.toMatchObject([{ id: "native-1" }]);
    await expect(searchPrompts({ page: 1, pageSize: 1 }))
      .resolves.toMatchObject([{ id: "native-2" }]);
    expect(core.invoke.mock.calls.map(([command]) => command)).toEqual([
      "list_prompts", "list_prompts",
    ]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("rejects unsupported native filters and unbounded pagination explicitly", async () => {
    await expect(searchPrompts({ projectTagId: "native-project-tag" }))
      .rejects.toThrow(/not supported/);
    await expect(searchPrompts({ page: -1 }))
      .rejects.toThrow(/bounded/);
    await expect(searchPrompts({ pageSize: 501 }))
      .rejects.toThrow(/bounded/);
    expect(core.invoke).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("propagates native persistence errors with no browser fallback writes", async () => {
    core.invoke.mockRejectedValue(new Error("native database unavailable"));
    await expect(createPrompt({
      slug: "native-error", title: "Native error",
      body: "Preserve failure", semanticVersion: "1.0.0", tags: [],
    })).rejects.toThrow("native database unavailable");
    expect(core.invoke).toHaveBeenCalledWith(
      "create_prompt",
      expect.objectContaining({ payload: expect.objectContaining({ slug: "native-error" }) }),
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
