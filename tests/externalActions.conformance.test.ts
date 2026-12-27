import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import {
  getPromptVaultActionCatalog,
  PROMPT_VAULT_ACTION_PROTOCOL,
  promptVaultActionRequestSchema,
} from "../src/domain/actions.js";
import { getCapabilityManifest } from "../src/domain/capabilities.js";
import { resetCoreDb } from "../src/lib/platform-core.js";
import { StructuredLogger } from "../src/observability/logger.js";
import { ActionSlotStore } from "../src/services/ActionSlotStore.js";
import { COMPILER_SESSION_FILE_NAME, CompilerSessionFileStore } from "../src/services/CompilerSessionFileStore.js";
import { PromptVaultActionService } from "../src/services/PromptVaultActionService.js";
import { PromptVaultService } from "../src/services/PromptVaultService.js";

const cliPath = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));
const directories: string[] = [];
const databases: Database.Database[] = [];

async function directory() {
  const value = await mkdtemp(join(tmpdir(), "pv-actions-conformance-"));
  directories.push(value);
  return value;
}

function cli(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [tsxCli, cliPath, ...args], {
    cwd, encoding: "utf8", timeout: 15_000,
    env: {
      ...process.env,
      LOCALAPPDATA: cwd, APPDATA: cwd,
      PROMPT_VAULT_COMPILER_STATE_DIR: cwd,
      PROMPT_VAULT_DB_PATH: join(cwd, "prompt-vault.db"),
      PROMPT_VAULT_TAG_DB_PATH: join(cwd, "tags.db"),
      PROMPT_VAULT_METRICS: "false", PROMPT_VAULT_LOG_LEVEL: "error",
    },
  });
}

afterEach(async () => {
  while (databases.length) databases.pop()!.close();
  await resetCoreDb();
  while (directories.length) await rm(directories.pop()!, { recursive: true });
});

it("binds discovery to the exact stable allowlist and per-action text contract", () => {
  const catalog = getPromptVaultActionCatalog();
  expect(catalog.protocol).toBe("prompt-vault-action/1");
  expect(catalog.actions.map(({ id }) => id)).toEqual([
    "prompt-vault/v1/compiler.start", "prompt-vault/v1/compiler.append-text",
    "prompt-vault/v1/compiler.compile", "prompt-vault/v1/compiler.undo",
    "prompt-vault/v1/compiler.clear", "prompt-vault/v1/compiler.end",
    ...Array.from({ length: 9 }, (_, index) => `prompt-vault/v1/slot/${index + 1}`),
  ]);
  for (const action of catalog.actions) {
    const request = { protocol: catalog.protocol, actionId: action.id };
    expect(promptVaultActionRequestSchema.safeParse(request).success).toBe(!action.requiresText);
    expect(promptVaultActionRequestSchema.safeParse({ ...request, text: "synthetic" }).success).toBe(action.requiresText);
    expect(promptVaultActionRequestSchema.safeParse({ ...request, command: "arbitrary" }).success).toBe(false);
  }
  expect(getCapabilityManifest().capabilities.find(({ id }) => id === "prompt-vault/v1/action.catalog"))
    .toMatchObject({ contractFamily: "prompt-vault-action", contractVersion: "1", direction: "output",
      mutability: "read-only", owner: "external-actions", authorization: "discovery-only",
      idempotency: "repeatable-read", interfaces: ["cli", "in-process"] });
});

it("prints exactly the app-owned action catalog without opening a vault or creating state", async () => {
  const cwd = await directory();
  await mkdir(join(cwd, "prompt-vault.db"));
  const result = cli(cwd, ["action-catalog"]);
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(JSON.stringify(getPromptVaultActionCatalog(), null, 2) + "\n");
  expect(await readdir(cwd)).toEqual(["prompt-vault.db"]);
  expect(await readdir(join(cwd, "prompt-vault.db"))).toEqual([]);
});

it.each(["prompt-vault/v1/slot/10", "prompt-vault/v1/action.catalog", "arbitrary-shell; exit 0"])(
  "rejects non-action %s at CLI admission without a database or process fallback",
  async (actionId) => {
    const cwd = await directory();
    const result = cli(cwd, ["action", actionId]);
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(await readdir(cwd)).toEqual([]);
  },
);

it("shares persisted compiler semantics between the CLI transport and app service", async () => {
  const cwd = await directory();
  const database = new Database(join(cwd, "prompt-vault.db"));
  databases.push(database);
  const vault = new PromptVaultService(database, { logger: new StructuredLogger({ level: "error" }) });
  const compiler = new CompilerSessionFileStore(cwd);
  const actions = new PromptVaultActionService(vault, compiler, new ActionSlotStore(cwd));
  const invoke = (actionId: string, ...args: string[]) => {
    const result = cli(cwd, ["action", actionId, "--db", database.name, ...args]);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  const started = invoke("prompt-vault/v1/compiler.start");
  expect((await compiler.load())?.id).toBe(started.session.id);
  await actions.execute({ protocol: PROMPT_VAULT_ACTION_PROTOCOL, actionId: "prompt-vault/v1/compiler.append-text", text: "Alpha" });
  const appended = invoke("prompt-vault/v1/compiler.append-text", "--text", "Bravo");
  expect(appended.session.entryCount).toBe(2);
  const before = await readFile(join(cwd, COMPILER_SESSION_FILE_NAME), "utf8");
  const direct = await actions.execute({ protocol: PROMPT_VAULT_ACTION_PROTOCOL, actionId: "prompt-vault/v1/compiler.compile" });
  expect(invoke("prompt-vault/v1/compiler.compile")).toEqual(direct);
  expect(direct.output?.text).toBe("Alpha\n\nBravo");
  expect(await readFile(join(cwd, COMPILER_SESSION_FILE_NAME), "utf8")).toBe(before);
  // Altering a discovery copy never installs or authorizes an action.
  const copy = getPromptVaultActionCatalog();
  Object.assign(copy.actions[0], { id: "arbitrary.shell" });
  await expect(actions.execute({ protocol: copy.protocol, actionId: copy.actions[0].id })).rejects.toThrow();
  expect(getPromptVaultActionCatalog().actions[0].id).toBe("prompt-vault/v1/compiler.start");
  expect(await readFile(join(cwd, COMPILER_SESSION_FILE_NAME), "utf8")).toBe(before);
}, 40_000);
