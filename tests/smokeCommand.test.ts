import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];
const smokePath = fileURLToPath(new URL("../scripts/smoke-test-memory.ts", import.meta.url));
const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("in-memory smoke command", () => {
  it("ignores inherited data paths, runs migrations in memory, and leaves the current directory empty", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pv-smoke-memory-"));
    directories.push(directory);
    const workingDirectory = join(directory, "working");
    await mkdir(workingDirectory);
    const sentinel = join(directory, "owner-data.db");
    const sentinelBytes = "Synthetic owner data must not be opened.";
    await writeFile(sentinel, sentinelBytes);
    const result = spawnSync(process.execPath, [tsxCli, smokePath], {
      cwd: workingDirectory,
      env: {
        ...process.env,
        PROMPT_VAULT_DB_PATH: sentinel,
        PROMPT_VAULT_TAG_DB_PATH: sentinel,
        NW_CORE_DB_PATH: sentinel,
      },
      windowsHide: true,
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Smoke test passed");
    expect(await readdir(workingDirectory)).toEqual([]);
    expect(await readFile(sentinel, "utf8")).toBe(sentinelBytes);
    expect((await readdir(directory)).sort()).toEqual(["owner-data.db", "working"]);
  }, 20_000);

  it("rejects a database path without opening or modifying it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pv-smoke-preserved-"));
    directories.push(directory);
    const existing = join(directory, "owner.db");
    const original = "Synthetic caller-owned bytes; not a database.";
    await writeFile(existing, original);
    const result = spawnSync(process.execPath, [tsxCli, smokePath, existing], {
      cwd: directory,
      env: { ...process.env, PROMPT_VAULT_TAG_DB_PATH: ":memory:" },
      windowsHide: true,
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(2);
    expect(result.stderr).toContain("in-memory only");
    expect(await readFile(existing, "utf8")).toBe(original);
    expect(await readdir(directory)).toEqual(["owner.db"]);
  }, 20_000);
});
