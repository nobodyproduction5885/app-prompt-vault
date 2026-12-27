#!/usr/bin/env node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { PromptVaultService } from "../src/services/PromptVaultService.js";
import { StructuredLogger } from "../src/observability/logger.js";
import { resetCoreDb } from "../src/lib/platform-core.js";

// This command never accepts a database path or opens caller-owned data.
if (process.argv.length > 2) {
  console.error("Smoke testing is in-memory only; no arguments are accepted.");
  process.exitCode = 2;
} else {
  // Inherited sidecar/legacy settings must never select owner data for smoke tests.
  process.env.PROMPT_VAULT_TAG_DB_PATH = ":memory:";
  process.env.NW_CORE_DB_PATH = ":memory:";
  const database = new Database(":memory:");
  try {
    const service = new PromptVaultService(database, {
      logger: new StructuredLogger({ level: "error" }),
    });
    const id = randomUUID();
    await service.createPrompt({
      id,
      slug: "smoke-memory",
      title: "Synthetic smoke fixture",
      body: "Synthetic initial content",
      format: "markdown",
      semanticVersion: "1.0.0",
      tags: [],
    });
    service.addVersion(id, "Synthetic revised content", "1.1.0", "markdown");
    const restored = await service.getPrompt(id);
    assert.equal(restored.latestVersion?.body, "Synthetic revised content");
    assert.equal(service.listPromptVersions(id).length, 2);
    assert.equal(database.pragma("integrity_check", { simple: true }), "ok");
    console.log("Smoke test passed: in-memory migrations, prompt creation, and two versions.");
  } catch (error) {
    console.error("In-memory smoke test failed.", {
      name: error instanceof Error ? error.name : "Error",
    });
    process.exitCode = 1;
  } finally {
    try {
      await resetCoreDb();
    } finally {
      database.close();
    }
  }
}
