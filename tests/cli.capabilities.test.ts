import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { capabilityManifestSchema, getCapabilityManifest } from "../src/domain/capabilities.js";

const cliPath = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));

it("exports only deterministic JSON from an empty consumer directory without a usable database", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pv-capabilities-"));
  try {
    // Directories cannot be opened as SQLite files, including the CLI default.
    const blockedDatabase = join(directory, "prompt-vault.db");
    await mkdir(blockedDatabase);
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      LOCALAPPDATA: directory,
      APPDATA: directory,
      PROMPT_VAULT_DB_PATH: blockedDatabase,
      PROMPT_VAULT_TAG_DB_PATH: blockedDatabase,
      PROMPT_VAULT_PLUGIN_DIRS: directory,
      PROMPT_VAULT_METRICS: "true",
      PROMPT_VAULT_METRICS_PORT: "invalid",
      PROMPT_VAULT_LOG_LEVEL: "debug",
    };
    const expected = JSON.stringify(getCapabilityManifest(), null, 2) + "\n";
    for (const args of [["capabilities"], ["--", "capabilities"]]) {
      const result = spawnSync(process.execPath, [tsxCli, cliPath, ...args], {
        cwd: directory, env: environment, encoding: "utf8", timeout: 15_000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(expected);
      expect(capabilityManifestSchema.parse(JSON.parse(result.stdout))).toEqual(getCapabilityManifest());
      expect(result.stdout).not.toContain(directory);
      expect(await readdir(directory)).toEqual(["prompt-vault.db"]);
      expect(await readdir(blockedDatabase)).toEqual([]);
    }
  } finally {
    await rm(directory, { recursive: true });
  }
}, 40_000);
