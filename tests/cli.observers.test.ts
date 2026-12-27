import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const cliPath = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("CLI trusted lifecycle observers", () => {
  it.each([
    ["conventional", ".mjs"],
    ["conventional", ".js"],
    ["environment", ".mjs"],
    ["environment", ".js"],
  ])("does not execute a module from the %s directory (%s)", async (location, extension) => {
    const directory = await mkdtemp(join(tmpdir(), "pv-cli-observers-"));
    directories.push(directory);
    const pluginDirectory = join(directory, location === "conventional" ? "plugins" : "external");
    await mkdir(pluginDirectory);
    await writeFile(join(directory, "package.json"), JSON.stringify({ type: "module" }));
    const modulePath = join(pluginDirectory, `synthetic-plugin${extension}`);
    const markerPath = join(pluginDirectory, "executed.txt");
    await writeFile(modulePath, `
import { appendFileSync } from "node:fs";
const mark = (stage) => appendFileSync(new URL("./executed.txt", import.meta.url), stage + "\\n");
mark("import");
export default function createPlugin() {
  mark("factory");
  return { name: "synthetic-plugin", onPromptCreated() { mark("hook"); } };
}
`);

    const databasePath = join(directory, "synthetic.db");
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      PROMPT_VAULT_DB_PATH: databasePath,
      PROMPT_VAULT_TAG_DB_PATH: ":memory:",
      PROMPT_VAULT_METRICS: "false",
      PROMPT_VAULT_LOG_LEVEL: "info",
    };
    delete environment.PROMPT_VAULT_PLUGIN_DIRS;
    if (location === "environment") {
      environment.PROMPT_VAULT_PLUGIN_DIRS = pluginDirectory;
    }

    // Prove that the fixture can execute; a broken module cannot prove isolation.
    const probe = spawnSync(process.execPath, [
      "--input-type=module", "--eval",
      "const module = await import(process.argv[1]); module.default().onPromptCreated();",
      pathToFileURL(modulePath).href,
    ], { cwd: directory, env: environment, encoding: "utf8", timeout: 10_000 });
    expect(probe.error).toBeUndefined();
    expect(probe.status, probe.stderr).toBe(0);
    expect(await readFile(markerPath, "utf8")).toBe("import\nfactory\nhook\n");
    await rm(markerPath);

    const create = spawnSync(process.execPath, [
      tsxCli, cliPath, "create",
      "--slug", "synthetic-observer-boundary",
      "--title", "Synthetic observer boundary",
      "--body", "Synthetic fixture",
      "--db", databasePath,
    ], { cwd: directory, env: environment, encoding: "utf8", timeout: 15_000 });
    expect(create.error).toBeUndefined();
    expect(create.status, create.stderr).toBe(0);
    expect(create.stdout).toContain("audit_prompt_created");
    expect(create.stdout).toContain("operational_telemetry_plugin_ready");
    expect(existsSync(markerPath)).toBe(false);

    const list = spawnSync(process.execPath, [
      tsxCli, cliPath, "plugins", "list", "--db", databasePath,
    ], { cwd: directory, env: environment, encoding: "utf8", timeout: 15_000 });
    expect(list.error).toBeUndefined();
    expect(list.status, list.stderr).toBe(0);
    expect(list.stdout).toContain("Trusted Internal Lifecycle Observers");
    expect(list.stdout).toContain("audit-trail");
    expect(list.stdout).toContain("operational-telemetry");
    expect(list.stdout).not.toContain("synthetic-plugin");
    expect(existsSync(markerPath)).toBe(false);
  }, 45_000);

  it("rejects the retired discovery command", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pv-cli-discovery-retired-"));
    directories.push(directory);
    const result = spawnSync(process.execPath, [
      tsxCli, cliPath, "plugins", "discover", "--dirs", directory,
    ], {
      cwd: directory,
      env: { ...process.env, PROMPT_VAULT_METRICS: "false" },
      encoding: "utf8",
      timeout: 15_000,
    });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown command 'discover'");
  }, 20_000);
});
