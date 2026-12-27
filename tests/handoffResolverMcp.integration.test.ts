import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetCoreDb } from "../src/lib/platform-core.js";
import {
  HANDOFF_RESOLVER_MCP_PROFILE,
  PromptVaultHandoffResolverMCPServer,
  ReadOnlyHandoffRecipeStore,
  resolveHandoffResolverDatabasePath,
} from "../src/mcp/handoffResolverProfile.js";
import {
  HANDOFF_PROTOCOL,
  InMemoryHandoffRecipeRegistry,
  MAX_COMPACT_HANDOFF_CHARS,
  handoffRecipeSchema,
  resolveCompactHandoff,
} from "../src/domain/handoff.js";
import { exportHandoffCatalog } from "../src/domain/handoffCatalog.js";
import { getCapabilityManifest } from "../src/domain/capabilities.js";
import { StructuredLogger } from "../src/observability/logger.js";
import { HandoffRecipeCatalogService } from "../src/services/HandoffRecipeCatalogService.js";
import { HandoffResolverService } from "../src/services/HandoffResolverService.js";
import { PromptVaultService } from "../src/services/PromptVaultService.js";

const directories: string[] = [];
const clients: Client[] = [];
const servers: PromptVaultHandoffResolverMCPServer[] = [];

const recipe = {
  id: "codex-readonly-fixture",
  version: "1.0.0",
  description: "Synthetic read-only resolver fixture",
  projectIdentity: "synthetic-repo",
  template: "Resolve {{param:focus}} exactly. PRIVATE-TEMPLATE-CANARY",
  parameters: {
    focus: {
      type: "string",
      required: true,
      description: "Synthetic focus",
    },
    hidden: {
      type: "string",
      default: "PRIVATE-DEFAULT-CANARY",
    },
  },
  allowedScope: {
    commit: false,
    push: false,
    maxPublication: "none",
    transports: ["codex"],
  },
} as const;

async function sha256File(filePath: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

async function createVaultFixture(): Promise<{
  directory: string;
  databasePath: string;
}> {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "pv-handoff-mcp-readonly-"),
  );
  directories.push(directory);
  const databasePath = path.join(directory, "prompt-vault.db");
  const database = new Database(databasePath);
  const vault = new PromptVaultService(database, {
    logger: new StructuredLogger({ level: "error" }),
  });

  await vault.createPrompt({
    id: randomUUID(),
    slug: "ordinary-private-fixture",
    title: "Ordinary private fixture",
    body: "WHOLE-VAULT-SECRET-CANARY",
    semanticVersion: "1.0.0",
    format: "markdown",
    tags: [],
  });

  const catalog = new HandoffRecipeCatalogService(vault);
  await catalog.saveRecipe(recipe);
  database.close();
  return { directory, databasePath };
}

async function connect(databasePath: string): Promise<{
  client: Client;
  server: PromptVaultHandoffResolverMCPServer;
}> {
  const server = new PromptVaultHandoffResolverMCPServer({ databasePath });
  const client = new Client(
    { name: "handoff-resolver-test", version: "1.0.0" },
    { capabilities: {} },
  );
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  clients.push(client);
  servers.push(server);
  return { client, server };
}

async function callTool<T>(
  client: Client,
  name: string,
  arguments_: Record<string, unknown> = {},
): Promise<T> {
  const result = CallToolResultSchema.parse(
    await client.callTool({ name, arguments: arguments_ }),
  );
  expect(result.content).toHaveLength(1);
  const content = result.content[0];
  expect(content?.type).toBe("text");
  if (content?.type !== "text") {
    throw new Error("Expected a standard MCP text result");
  }
  const payload = JSON.parse(content.text) as T;
  expect(result.structuredContent).toEqual(payload);
  expect(result.isError === true).toBe(
    (payload as Record<string, unknown>).ok === false,
  );
  return payload;
}

afterEach(async () => {
  while (clients.length > 0) {
    await clients.pop()?.close().catch(() => undefined);
  }
  while (servers.length > 0) {
    await servers.pop()?.close().catch(() => undefined);
  }
  await resetCoreDb();
  while (directories.length > 0) {
    await rm(directories.pop()!, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe("read-only handoff resolver MCP profile", () => {
  it("keeps catalog and exact selection identical across domain, service and MCP facets", async () => {
    const { databasePath } = await createVaultFixture();
    const newer = { ...recipe, version: "2.0.0", template: "NEWER {{param:focus}}" };
    const database = new Database(databasePath);
    const vault = new PromptVaultService(database, {
      logger: new StructuredLogger({ level: "error" }),
    });
    const catalogOwner = new HandoffRecipeCatalogService(vault);
    await catalogOwner.saveRecipe(newer);
    const approved = await catalogOwner.exportCatalog();
    database.close();
    const before = await sha256File(databasePath);
    const service = new HandoffResolverService({ databasePath });
    const { client } = await connect(databasePath);
    try {
      for (const [input, recipes] of [
        [{}, [recipe, newer]],
        [{ recipes: [] }, []],
        [{ recipes: [{ id: recipe.id, version: recipe.version }] }, [recipe]],
        [{ recipes: [newer, newer].map(({ id, version }) => ({ id, version })) }, [newer]],
      ] as const) {
        const expected = exportHandoffCatalog(recipes.map((value) => handoffRecipeSchema.parse(value))).catalog;
        expect(service.catalog(input)).toEqual(expected);
        expect(await callTool(client, "pv_handoff_catalog", input)).toEqual({
          profile: HANDOFF_RESOLVER_MCP_PROFILE,
          catalog: expected,
        });
      }
      expect(service.catalog({})).toEqual(approved.catalog);
      const descriptor = getCapabilityManifest().capabilities.find(
        ({ id }) => id === "prompt-vault/v1/handoff.catalog",
      )!;
      expect(`${descriptor.contractFamily}/${descriptor.contractVersion}`).toBe(approved.catalog.schema);
      expect(await sha256File(databasePath)).toBe(before);
    } finally {
      service.close();
    }
  });

  it("delegates resolution and validation to the app service with unchanged MCP envelopes", async () => {
    const { databasePath } = await createVaultFixture();
    const resolve = vi.spyOn(HandoffResolverService.prototype, "resolve");
    const { client } = await connect(databasePath);
    // A string is accepted by the interface, then diagnosed by the shared domain resolver.
    const input = { handoff: "not a compact handoff" };
    const expected = resolveCompactHandoff(input.handoff, new InMemoryHandoffRecipeRegistry([recipe]));
    expect(await callTool(client, "pv_handoff_resolve", input)).toEqual({
      profile: HANDOFF_RESOLVER_MCP_PROFILE,
      protocol: HANDOFF_PROTOCOL,
      ...expected,
    });
    expect(resolve).toHaveBeenCalledExactlyOnceWith(input);
    const manifest = getCapabilityManifest().capabilities;
    for (const [id, contract] of [
      ["prompt-vault/v1/handoff.resolve", HANDOFF_PROTOCOL],
      ["prompt-vault/v1/handoff.mcp-readonly", HANDOFF_RESOLVER_MCP_PROFILE],
    ]) {
      const descriptor = manifest.find((capability) => capability.id === id)!;
      expect(`${descriptor.contractFamily}/${descriptor.contractVersion}`).toBe(contract);
      expect(descriptor.mutability).toBe("read-only");
    }
  });

  it.each([
    ["catalog unknown fields", "pv_handoff_catalog", { includeBodies: true }],
    ["catalog wildcard version", "pv_handoff_catalog", { recipes: [{ id: recipe.id, version: "*" }] }],
    ["catalog unknown ref fields", "pv_handoff_catalog", { recipes: [{ id: recipe.id, version: "1.0.0", latest: true }] }],
    ["catalog size bound", "pv_handoff_catalog", { recipes: Array.from({ length: 101 }, () => ({ id: recipe.id, version: "1.0.0" })) }],
    ["resolve unknown fields", "pv_handoff_resolve", { handoff: "x", execute: true }],
    ["resolve size bound", "pv_handoff_resolve", { handoff: "x".repeat(MAX_COMPACT_HANDOFF_CHARS + 1) }],
  ])("rejects %s at the same service boundary without writes", async (_label, tool, input) => {
    const { databasePath } = await createVaultFixture();
    const before = await sha256File(databasePath);
    const service = new HandoffResolverService({ databasePath });
    const { client } = await connect(databasePath);
    try {
      expect(() => tool === "pv_handoff_catalog" ? service.catalog(input) : service.resolve(input)).toThrow();
      await expect(callTool(client, tool, input)).rejects.toThrow();
      expect(await sha256File(databasePath)).toBe(before);
    } finally {
      service.close();
    }
  });

  it("requires explicit caller selection of the read-only database", () => {
    expect(() => resolveHandoffResolverDatabasePath({})).toThrow(/required/);
    expect(() => resolveHandoffResolverDatabasePath({ PROMPT_VAULT_DB_PATH: "  " })).toThrow(/required/);
    expect(resolveHandoffResolverDatabasePath({ PROMPT_VAULT_DB_PATH: "./synthetic.db" }))
      .toBe(path.resolve("./synthetic.db"));
  });

  it("advertises only metadata catalog and exact resolver tools", async () => {
    const { databasePath } = await createVaultFixture();
    const { client } = await connect(databasePath);
    const listed = await client.listTools();

    expect(listed.tools.map((tool) => tool.name)).toEqual([
      "pv_handoff_catalog",
      "pv_handoff_resolve",
    ]);
    expect(
      listed.tools.every(
        (tool) =>
          tool.inputSchema.type === "object" &&
          typeof tool.description === "string" &&
          tool.description.length > 0,
      ),
    ).toBe(true);
  });

  it("returns approved metadata only and never exposes unrelated prompt or recipe body/default values", async () => {
    const { databasePath } = await createVaultFixture();
    const { client } = await connect(databasePath);

    const catalog = await callTool<{
      profile: string;
      catalog: { recipes: Array<{ id: string; version: string }> };
    }>(client, "pv_handoff_catalog");

    expect(catalog.profile).toBe(HANDOFF_RESOLVER_MCP_PROFILE);
    expect(catalog.catalog.recipes).toEqual([
      expect.objectContaining({
        id: recipe.id,
        version: recipe.version,
      }),
    ]);
    const serialized = JSON.stringify(catalog);
    expect(serialized).not.toContain("WHOLE-VAULT-SECRET-CANARY");
    expect(serialized).not.toContain("PRIVATE-TEMPLATE-CANARY");
    expect(serialized).not.toContain("PRIVATE-DEFAULT-CANARY");
  });

  it("matches the shared pure resolver output and digest without changing the vault", async () => {
    const { databasePath } = await createVaultFixture();
    const before = await sha256File(databasePath);
    const { client } = await connect(databasePath);
    const handoff = {
      protocol: HANDOFF_PROTOCOL,
      recipe: recipe.id,
      recipeVersion: recipe.version,
      project: "synthetic-repo",
      task: "Resolve the synthetic task.",
      parameters: { focus: "the exact test boundary" },
      scope: {
        commit: false,
        push: false,
        publication: "none",
        transport: "codex",
      },
    } as const;

    const expected = resolveCompactHandoff(
      handoff,
      new InMemoryHandoffRecipeRegistry([recipe]),
    );
    const actual = await callTool<
      { profile: string; protocol: string } & typeof expected
    >(client, "pv_handoff_resolve", { handoff });

    expect(actual.profile).toBe(HANDOFF_RESOLVER_MCP_PROFILE);
    expect(actual.protocol).toBe(HANDOFF_PROTOCOL);
    const { profile: _profile, protocol: _protocol, ...resolved } = actual;
    expect(resolved).toEqual(expected);
    expect(await sha256File(databasePath)).toBe(before);
  });

  it("rejects mutation, filesystem, and unrelated full-vault tools even when the caller knows their names", async () => {
    const { databasePath } = await createVaultFixture();
    const { client } = await connect(databasePath);

    for (const name of [
      "writePrompt",
      "importPrompts",
      "exportPrompt",
      "openInVSCode",
      "deletePrompt",
      "listPrompts",
      "readPrompt",
    ]) {
      await expect(callTool(client, name)).rejects.toThrow(
        /unavailable in the read-only handoff resolver profile/i,
      );
    }
  });

  it("fails closed for unknown exact recipes and invalid handoffs", async () => {
    const { databasePath } = await createVaultFixture();
    const { client } = await connect(databasePath);

    await expect(
      callTool(client, "pv_handoff_catalog", {
        recipes: [{ id: recipe.id, version: "9.9.9" }],
      }),
    ).rejects.toThrow(/unavailable/i);

    const failure = await callTool<{
      ok: false;
      diagnostics: Array<{ code: string }>;
    }>(client, "pv_handoff_resolve", {
      handoff: {
        protocol: HANDOFF_PROTOCOL,
        recipe: recipe.id,
        recipeVersion: recipe.version,
        project: "wrong-project",
        task: "Synthetic",
        parameters: { focus: "x" },
        scope: {
          commit: false,
          push: false,
          publication: "none",
          transport: "codex",
        },
      },
    });
    expect(failure.ok).toBe(false);
    expect(failure.diagnostics[0]?.code).toBe("project_mismatch");
  });

  it("refuses missing, incompatible, and empty configured vaults without creating or migrating them", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "pv-handoff-mcp-invalid-"),
    );
    directories.push(directory);

    const missing = path.join(directory, "missing.db");
    expect(
      () => new ReadOnlyHandoffRecipeStore({ databasePath: missing }),
    ).toThrow();
    await expect(readFile(missing)).rejects.toThrow();

    const incompatible = path.join(directory, "incompatible.db");
    const incompatibleDb = new Database(incompatible);
    incompatibleDb.exec("CREATE TABLE other_table(id TEXT PRIMARY KEY)");
    incompatibleDb.close();
    const incompatibleBefore = await sha256File(incompatible);
    expect(
      () => new ReadOnlyHandoffRecipeStore({ databasePath: incompatible }),
    ).toThrow(/compatible Prompt Vault/i);
    expect(await sha256File(incompatible)).toBe(incompatibleBefore);

    const emptyVault = path.join(directory, "empty-prompt-vault.db");
    const emptyDb = new Database(emptyVault);
    new PromptVaultService(emptyDb, {
      logger: new StructuredLogger({ level: "error" }),
    });
    emptyDb.close();
    const emptyBefore = await sha256File(emptyVault);
    expect(
      () => new ReadOnlyHandoffRecipeStore({ databasePath: emptyVault }),
    ).toThrow(/no saved handoff recipes/i);
    expect(await sha256File(emptyVault)).toBe(emptyBefore);
  });
});
