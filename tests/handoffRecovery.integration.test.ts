import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { StructuredLogger } from "../src/observability/logger.js";
import { PromptVaultService } from "../src/services/PromptVaultService.js";
import { HandoffRecipeCatalogService } from "../src/services/HandoffRecipeCatalogService.js";

const databases: Database.Database[] = [];

function createService(): PromptVaultService {
  const database = new Database(":memory:");
  databases.push(database);
  return new PromptVaultService(database, {
    logger: new StructuredLogger({ level: "error" }),
  });
}

afterEach(() => {
  while (databases.length > 0) {
    databases.pop()?.close();
  }
});

describe("handoff recipe recovery integration", () => {
  it("round-trips recipe history alongside ordinary prompt history in disposable databases", async () => {
    const source = createService();
    await source.createPrompt({
      id: randomUUID(),
      slug: "ordinary-synthetic-prompt",
      title: "Ordinary synthetic prompt",
      description: "Synthetic recovery fixture",
      category: "Testing",
      body: "Ordinary body v1",
      semanticVersion: "1.0.0",
      tags: ["synthetic"],
      changelog: "Initial synthetic version",
    });
    const ordinary = (await source.listAllPrompts()).find(
      (prompt) => prompt.slug === "ordinary-synthetic-prompt",
    );
    expect(ordinary).toBeDefined();
    source.addVersion(
      ordinary!.id,
      "Ordinary body v2",
      "1.1.0",
      "markdown",
      "Synthetic update",
    );

    const sourceCatalog = new HandoffRecipeCatalogService(source);
    await sourceCatalog.saveRecipe({
      id: "synthetic-recovery-recipe",
      version: "1.0.0",
      description: "Synthetic recovery recipe",
      projectIdentity: "synthetic-repo",
      template: "Preserve {{param:value}} exactly.",
      parameters: {
        value: { type: "string", required: true },
      },
      allowedScope: {
        commit: false,
        push: false,
        maxPublication: "none",
        transports: ["clipboard"],
      },
    });
    await sourceCatalog.saveRecipe({
      id: "synthetic-recovery-recipe",
      version: "1.1.0",
      description: "Synthetic recovery recipe",
      projectIdentity: "synthetic-repo",
      template: "Preserve revised {{param:value}} exactly.",
      parameters: {
        value: { type: "string", required: true },
      },
      allowedScope: {
        commit: false,
        push: false,
        maxPublication: "none",
        transports: ["clipboard"],
      },
    });

    const exported = await source.exportBackupV2(
      "2026-09-26T12:00:00.000Z",
    );
    expect(exported.verification.verified).toBe(true);
    expect(exported.verification.promptCount).toBe(2);
    expect(exported.verification.versionCount).toBe(4);

    const target = createService();
    const preview = await target.previewBackupRestore(exported.content);
    expect(preview.validation.valid).toBe(true);
    expect(preview.plan).toBeDefined();

    await target.executeBackupRestore({
      content: exported.content,
      plan: preview.plan!,
      policy: "add-missing-versions",
    });

    const restoredOrdinary = (await target.listAllPrompts()).find(
      (prompt) => prompt.slug === "ordinary-synthetic-prompt",
    );
    expect(restoredOrdinary?.latestVersion?.body).toBe("Ordinary body v2");
    expect(target.listPromptVersions(restoredOrdinary!.id)).toHaveLength(2);

    const targetCatalog = new HandoffRecipeCatalogService(target);
    const restoredRecipes = await targetCatalog.listRecipes();
    expect(
      restoredRecipes.map((recipe) => [
        recipe.id,
        recipe.version,
        recipe.template,
      ]),
    ).toEqual([
      [
        "synthetic-recovery-recipe",
        "1.0.0",
        "Preserve {{param:value}} exactly.",
      ],
      [
        "synthetic-recovery-recipe",
        "1.1.0",
        "Preserve revised {{param:value}} exactly.",
      ],
    ]);
  });
});
