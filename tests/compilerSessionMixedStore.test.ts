import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendCompilerEntry, createCompilerSession, parseCompilerSession } from "../src/domain/clipboardCompiler.js";
import { acquireCompilerMutationLock, CompilerSessionFileStore, COMPILER_SESSION_LOCK_FILE_NAME } from "../src/services/CompilerSessionFileStore.js";

// Build the test-only Cargo example and set this path to run actual mixed-process checks.
const probe = process.env.PROMPT_VAULT_COMPILER_PROBE;
const directories: string[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
  }
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});
async function directory(): Promise<string> {
  const result = await mkdtemp(path.join(os.tmpdir(), "prompt-vault-mixed-compiler-"));
  directories.push(result);
  return result;
}
function native(action: string, location: string): ChildProcess {
  const child = spawn(probe!, [action, location], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  children.push(child);
  return child;
}
async function nativeSave(location: string, content: unknown): Promise<number | null> {
  const child = native("save", location);
  const exit = once(child, "exit");
  child.stdin!.end(JSON.stringify(content));
  return (await exit)[0] as number | null;
}
async function staleOwner(location: string): Promise<void> {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true });
  const pid = child.pid!;
  await once(child, "exit");
  expect(() => process.kill(pid, 0)).toThrow();
  const lock = path.join(location, COMPILER_SESSION_LOCK_FILE_NAME);
  const token = randomUUID();
  await mkdir(lock);
  await writeFile(path.join(lock, `${token}.json`), JSON.stringify({ schema: "prompt-vault-compiler-lock/1", token, pid, createdAtUnixMs: 1 }));
}

describe.skipIf(!probe)("mixed Node/native compiler persistence", () => {
  it("both runtimes respect the other's owned lock and preserve state", async () => {
    const location = await directory();
    const store = new CompilerSessionFileStore(location);
    const base = createCompilerSession("mixed");
    await store.save(base);
    const held = native("hold", location);
    const heldExit = once(held, "exit");
    const ready = await Promise.race([
      once(held.stdout!, "data"),
      heldExit.then(() => { throw new Error("native lock probe exited before acquiring ownership"); }),
    ]);
    expect(ready[0].toString()).toContain("locked");
    await expect(store.save(appendCompilerEntry(base, { id: "node", text: "Node" }))).rejects.toThrow(/another caller/);
    held.stdin!.end("release\n");
    expect((await heldExit)[0]).toBe(0);
    const release = await acquireCompilerMutationLock(location);
    expect(await nativeSave(location, appendCompilerEntry(base, { id: "native", text: "Native" }))).toBe(1);
    await release();
    expect(await store.load()).toEqual(base);
  });

  it("rejects malformed next revisions in both runtimes without replacing the last good bytes", async () => {
    const location = await directory();
    const store = new CompilerSessionFileStore(location);
    const base = createCompilerSession("validation-parity");
    await store.save(base);
    const file = path.join(location, "clipboard-compiler-session.json");
    const before = await readFile(file, "utf8");
    const invalid = [
      { schema: base.schema, id: base.id, revision: 1 },
      { ...base, revision: 1, entries: [{ id: "entry", text: "", enabled: true }] },
      { ...base, revision: 1, entries: [{ id: "same", text: "one" }, { id: "same", text: "two" }] },
      { ...base, revision: 1, mode: "unsupported" },
      { ...base, revision: 1, separator: "x".repeat(4001) },
      { ...base, revision: 1, captureHistory: [""] },
      { ...base, revision: 1, entries: [{ id: "entry", text: "x".repeat(100 * 1024 + 1) }] },
      { ...base, revision: 1, unknown: true },
    ];
    for (const candidate of invalid) {
      expect(() => parseCompilerSession(JSON.stringify(candidate))).toThrow();
      expect(await nativeSave(location, candidate)).toBe(1);
      expect(await readFile(file, "utf8")).toBe(before);
    }
    // Equivalent JSON ordering is an idempotent cross-runtime retry.
    const reordered = Object.fromEntries(Object.entries(base).reverse());
    expect(await nativeSave(location, reordered)).toBe(0);
    expect(await store.load()).toEqual(base);
  });

  it("competing next-revision writes retain exactly one complete winner", async () => {
    const location = await directory();
    const store = new CompilerSessionFileStore(location);
    let base = createCompilerSession("race");
    await store.save(base);
    for (let round = 0; round < 8; round += 1) {
      const node = appendCompilerEntry(base, { id: `node-${round}`, text: "Node value" });
      const rust = appendCompilerEntry(base, { id: `native-${round}`, text: "Native value" });
      const results = await Promise.allSettled([store.save(node), nativeSave(location, rust)]);
      const nodeSucceeded = results[0].status === "fulfilled";
      const nativeSucceeded = results[1].status === "fulfilled" && results[1].value === 0;
      expect(Number(nodeSucceeded) + Number(nativeSucceeded)).toBe(1);
      expect(await store.load()).toEqual(nodeSucceeded ? node : rust);
      base = (await store.load())!;
    }
  });

  it("both runtimes recover proven dead owners and competing reapers do not steal the new owner", async () => {
    const location = await directory();
    await staleOwner(location);
    const release = await acquireCompilerMutationLock(location);
    await release();
    await staleOwner(location);
    const base = createCompilerSession("recovered");
    expect(await nativeSave(location, base)).toBe(0);
    await staleOwner(location);
    const store = new CompilerSessionFileStore(location);
    const a = appendCompilerEntry(base, { id: "a", text: "A" });
    const b = appendCompilerEntry(base, { id: "b", text: "B" });
    const outcomes = await Promise.allSettled([store.save(a), nativeSave(location, b)]);
    const nodeSucceeded = outcomes[0].status === "fulfilled";
    const nativeSucceeded = outcomes[1].status === "fulfilled" && outcomes[1].value === 0;
    expect(Number(nodeSucceeded) + Number(nativeSucceeded)).toBe(1);
    expect(await store.load()).toEqual(nodeSucceeded ? a : b);
    expect((await readdir(location)).filter((entry) => entry.includes(".lock"))).toEqual([]);
    expect(JSON.parse(await readFile(path.join(location, "clipboard-compiler-session.json"), "utf8"))).toEqual(await store.load());
  });
});
