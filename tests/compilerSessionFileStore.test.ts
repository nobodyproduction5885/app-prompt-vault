import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendCompilerEntry,
  createCompilerSession,
} from "../src/domain/clipboardCompiler.js";
import {
  COMPILER_SESSION_FILE_NAME,
  COMPILER_SESSION_LOCK_FILE_NAME,
  acquireCompilerMutationLock,
  CompilerSessionFileStore,
} from "../src/services/CompilerSessionFileStore.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original, rename: vi.fn(original.rename) };
});

const directories: string[] = [];

afterEach(async () => {
  vi.mocked(rename).mockReset();
  while (directories.length > 0) {
    await rm(directories.pop()!, { recursive: true, force: true });
  }
});

describe("CompilerSessionFileStore", () => {
  it("rejects a stale same-revision write after another actor advances shared state", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "prompt-vault-compiler-cas-"),
    );
    directories.push(directory);
    const store = new CompilerSessionFileStore(directory);

    const base = createCompilerSession("shared-session");
    await store.save(base);

    const actorA = appendCompilerEntry(base, {
      id: "actor-a",
      text: "Alpha",
    });
    const actorB = appendCompilerEntry(base, {
      id: "actor-b",
      text: "Bravo",
    });

    await store.save(actorA);
    await expect(store.save(actorB)).rejects.toThrow(/changed since it was read/i);

    expect(await store.load()).toEqual(actorA);
  });

  it("fails closed while another caller owns the shared mutation lock", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "prompt-vault-compiler-lock-"),
    );
    directories.push(directory);
    const store = new CompilerSessionFileStore(directory);
    const session = createCompilerSession("shared-session");

    await writeFile(
      path.join(directory, COMPILER_SESSION_LOCK_FILE_NAME),
      "synthetic-owner",
      "utf8",
    );

    await expect(store.save(session)).rejects.toThrow(
      /being changed by another caller/i,
    );
    expect(await store.load()).toBeNull();
  });

  it("accepts only the next revision and treats identical retries as idempotent", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "prompt-vault-compiler-cas-"),
    );
    directories.push(directory);
    const store = new CompilerSessionFileStore(directory);

    const base = createCompilerSession("shared-session");
    await store.save(base);
    await store.save(base);

    const next = appendCompilerEntry(base, {
      id: "next",
      text: "Next",
    });
    await store.save(next);
    await store.save(next);

    expect(await store.load()).toEqual(next);
  });
  it("retains the last complete session when atomic replacement fails", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "prompt-vault-compiler-failure-"));
    directories.push(directory);
    const store = new CompilerSessionFileStore(directory);
    const base = createCompilerSession("stable");
    await store.save(base);
    const before = await readFile(path.join(directory, COMPILER_SESSION_FILE_NAME), "utf8");
    const original = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (to === path.join(directory, COMPILER_SESSION_FILE_NAME)) throw new Error("injected replacement failure");
      return original.rename(from, to);
    });
    await expect(store.save(appendCompilerEntry(base, { id: "next", text: "Next" }))).rejects.toThrow(/could not be saved/);
    expect(await readFile(path.join(directory, COMPILER_SESSION_FILE_NAME), "utf8")).toBe(before);
    expect(await readdir(directory)).toEqual([COMPILER_SESSION_FILE_NAME]);
  });

  it("never steals an aged live owner and an old release cannot delete a new owner", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "prompt-vault-compiler-owner-"));
    directories.push(directory);
    const release = await acquireCompilerMutationLock(directory);
    const lock = path.join(directory, COMPILER_SESSION_LOCK_FILE_NAME);
    const ownerPath = path.join(lock, (await readdir(lock))[0]);
    const content = await readFile(ownerPath, "utf8");
    await writeFile(ownerPath, JSON.stringify({ ...JSON.parse(content), createdAtUnixMs: 1 }));
    await expect(acquireCompilerMutationLock(directory)).rejects.toThrow(/another caller/);
    await writeFile(ownerPath, content);
    await release();
    const releaseNew = await acquireCompilerMutationLock(directory);
    await release();
    await expect(acquireCompilerMutationLock(directory)).rejects.toThrow(/another caller/);
    await releaseNew();
    expect(await readdir(directory)).toEqual([]);
  });

  it("fails closed on an aged owner whose identity cannot be proven", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "prompt-vault-compiler-unknown-"));
    directories.push(directory);
    const lock = path.join(directory, COMPILER_SESSION_LOCK_FILE_NAME);
    await mkdir(lock);
    await writeFile(path.join(lock, "unknown.json"), "invalid owner");
    await expect(acquireCompilerMutationLock(directory)).rejects.toThrow(/another caller/);
    expect(await readFile(path.join(lock, "unknown.json"), "utf8")).toBe("invalid owner");
  });

});
