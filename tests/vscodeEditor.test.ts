import { EventEmitter } from "node:events";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

const { spawn, existsSync } = vi.hoisted(() => ({ spawn: vi.fn(), existsSync: vi.fn(() => true) }));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:fs", () => ({ existsSync }));
import { openInVSCode, resolveVSCodeExecutable } from "../src/lib/vscode-editor.js";

beforeEach(() => vi.clearAllMocks());

it("resolves the native Windows executable beside the CLI bin directory", () => {
  const directory = join("synthetic", "editor");
  const executable = join(directory, "Code.exe");
  expect(resolveVSCodeExecutable("win32", { PATH: join(directory, "bin") }, (path) => path === executable)).toBe(executable);
  expect(() => resolveVSCodeExecutable("win32", {}, () => false)).toThrow("unavailable");
  expect(resolveVSCodeExecutable("linux", {})).toBe("code");
});

it("passes a metacharacter-bearing path as one literal argument without a shell", async () => {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  spawn.mockImplementation(() => { queueMicrotask(() => child.emit("spawn")); return child; });
  const path = join("synthetic editor & space", "$(literal);file.md");
  await openInVSCode(path);
  expect(spawn).toHaveBeenCalledWith(expect.any(String), ["--", path], {
    shell: false, windowsHide: true, detached: true, stdio: "ignore",
  });
  expect(child.unref).toHaveBeenCalledOnce();
});

it("reports a launch failure instead of claiming the editor opened", async () => {
  const child = new EventEmitter();
  spawn.mockImplementation(() => { queueMicrotask(() => child.emit("error", new Error("unavailable"))); return child; });
  await expect(openInVSCode("synthetic.md")).rejects.toThrow("unavailable");
});
