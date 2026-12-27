import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { PROMPT_VAULT_ACTION_PROTOCOL } from "../src/domain/actions.js";
import { StructuredLogger } from "../src/observability/logger.js";
import { ActionSlotStore } from "../src/services/ActionSlotStore.js";
import { CompilerSessionFileStore } from "../src/services/CompilerSessionFileStore.js";
import { PromptVaultActionService } from "../src/services/PromptVaultActionService.js";
import { PromptVaultService } from "../src/services/PromptVaultService.js";

const cleanupDirectories: string[] = [];
const databases: Database.Database[] = [];

async function createFixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "prompt-vault-actions-"));
  cleanupDirectories.push(directory);

  const database = new Database(":memory:");
  databases.push(database);
  const vault = new PromptVaultService(database, {
    logger: new StructuredLogger({ level: "error" }),
  });
  const compilerStore = new CompilerSessionFileStore(directory);
  const slotStore = new ActionSlotStore(directory);
  const actions = new PromptVaultActionService(vault, compilerStore, slotStore);
  return { directory, vault, compilerStore, slotStore, actions };
}

afterEach(async () => {
  while (databases.length > 0) databases.pop()?.close();
  while (cleanupDirectories.length > 0) {
    await rm(cleanupDirectories.pop()!, { recursive: true, force: true });
  }
});

describe("PromptVaultActionService", () => {
  it("executes only the stable compiler action contract against shared persisted state", async () => {
    const { actions, compilerStore } = await createFixture();

    const started = await actions.execute({
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId: "prompt-vault/v1/compiler.start",
    });
    expect(started.session?.entryCount).toBe(0);
    expect(await compilerStore.load()).not.toBeNull();

    const appended = await actions.execute({
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId: "prompt-vault/v1/compiler.append-text",
      text: "Alpha",
    });
    expect(appended.session?.entryCount).toBe(1);

    await actions.execute({
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId: "prompt-vault/v1/compiler.append-text",
      text: "Bravo",
    });

    const compiled = await actions.execute({
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId: "prompt-vault/v1/compiler.compile",
    });
    expect(compiled.output).toMatchObject({
      source: "compiler",
      text: "Alpha\n\nBravo",
    });
    expect(compiled.output?.digest).toMatch(/^[0-9a-f]{64}$/);

    const undone = await actions.execute({
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId: "prompt-vault/v1/compiler.undo",
    });
    expect(undone.session?.entryCount).toBe(1);

    const cleared = await actions.execute({
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId: "prompt-vault/v1/compiler.clear",
    });
    expect(cleared.session?.entryCount).toBe(0);

    await actions.execute({
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId: "prompt-vault/v1/compiler.end",
    });
    expect(await compilerStore.load()).toBeNull();
  });

  it("fails closed when text is missing, extra, or the action ID is invented", async () => {
    const { actions } = await createFixture();

    await expect(
      actions.execute({
        protocol: PROMPT_VAULT_ACTION_PROTOCOL,
        actionId: "prompt-vault/v1/compiler.append-text",
      }),
    ).rejects.toThrow();

    await expect(
      actions.execute({
        protocol: PROMPT_VAULT_ACTION_PROTOCOL,
        actionId: "prompt-vault/v1/compiler.start",
        text: "not allowed",
      }),
    ).rejects.toThrow();

    await expect(
      actions.execute({
        protocol: PROMPT_VAULT_ACTION_PROTOCOL,
        actionId: "prompt-vault/v1/arbitrary-shell",
      }),
    ).rejects.toThrow();
  });

  it("resolves configurable slots to latest or pinned normal-prompt text without writing clipboard state", async () => {
    const { vault, slotStore, actions, compilerStore } = await createFixture();
    const prompt = await vault.createPrompt({
      id: randomUUID(),
      slug: "slot-fixture",
      title: "Slot fixture",
      body: "Version one",
      semanticVersion: "1.0.0",
      format: "markdown",
      tags: [],
    });
    vault.addVersion(
      prompt.id,
      "Version two",
      "2.0.0",
      "markdown",
      "Synthetic second version",
    );

    await slotStore.bind({ slot: 1, promptId: prompt.id });
    await slotStore.bind({
      slot: 2,
      promptId: prompt.id,
      version: "1.0.0",
    });

    const latest = await actions.execute({
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId: "prompt-vault/v1/slot/1",
    });
    expect(latest.output).toMatchObject({
      source: "slot",
      text: "Version two",
      promptVersion: "2.0.0",
      promptId: prompt.id,
    });

    const pinned = await actions.execute({
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId: "prompt-vault/v1/slot/2",
    });
    expect(pinned.output).toMatchObject({
      source: "slot",
      text: "Version one",
      promptVersion: "1.0.0",
    });

    expect(await compilerStore.load()).toBeNull();
  });

  it("never falls back from an unbound or unavailable slot", async () => {
    const { vault, slotStore, actions } = await createFixture();
    const prompt = await vault.createPrompt({
      id: randomUUID(),
      slug: "slot-missing-version",
      title: "Slot missing version",
      body: "Only version",
      semanticVersion: "1.0.0",
      format: "markdown",
      tags: [],
    });

    await expect(
      actions.execute({
        protocol: PROMPT_VAULT_ACTION_PROTOCOL,
        actionId: "prompt-vault/v1/slot/9",
      }),
    ).rejects.toThrow(/not bound/i);

    await slotStore.bind({
      slot: 9,
      promptId: prompt.id,
      version: "9.9.9",
    });
    await expect(
      actions.execute({
        protocol: PROMPT_VAULT_ACTION_PROTOCOL,
        actionId: "prompt-vault/v1/slot/9",
      }),
    ).rejects.toThrow(/unavailable/i);
  });
});
