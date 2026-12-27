// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({
  isTauri: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => core);

import { isTauriAvailable, invokeOrThrow } from "../tauri";

describe("public Tauri bridge", () => {
  beforeEach(() => {
    core.isTauri.mockReset();
    core.invoke.mockReset();
    core.isTauri.mockReturnValue(false);
  });

  it("uses the public isTauri API, not a private global", () => {
    expect(isTauriAvailable()).toBe(false);
    core.isTauri.mockReturnValue(true);
    expect(isTauriAvailable()).toBe(true);
  });

  it("refuses unavailable native calls instead of writing browser state", async () => {
    await expect(invokeOrThrow("save_compiler_session", { content: "{}" }))
      .rejects.toThrow(/Tauri runtime is not available/);
    expect(core.invoke).not.toHaveBeenCalled();
  });

  it("passes arguments exactly and propagates native rejection", async () => {
    core.isTauri.mockReturnValue(true);
    core.invoke.mockResolvedValueOnce({ prompts: [] });
    await expect(invokeOrThrow("list_prompts")).resolves.toEqual({ prompts: [] });
    expect(core.invoke).toHaveBeenCalledWith("list_prompts", undefined);
    core.invoke.mockRejectedValueOnce(new Error("native storage failure"));
    await expect(invokeOrThrow("save_compiler_session", { content: "{}" }))
      .rejects.toThrow("native storage failure");
  });
});
