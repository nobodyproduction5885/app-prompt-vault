import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { PromptVaultService } from "../src/services/PromptVaultService.js";
import {
  HandoffRecipeCatalogService,
  HandoffRecipeVersionConflictError,
} from "../src/services/HandoffRecipeCatalogService.js";
import { resolveCompactHandoff } from "../src/domain/handoff.js";
import { StructuredLogger } from "../src/observability/logger.js";

function createVault(): PromptVaultService {
  return new PromptVaultService(new Database(":memory:"), {
    logger: new StructuredLogger({ level: "error" }),
  });
}

const v1 = {
  id: "repo-change",
  version: "1.0.0",
  description: "Synthetic repository change recipe",
  projectIdentity: "app-prompt-vault",
  template: "Apply {{param:mode}} and keep SECRET-BODY out of the catalog.",
  parameters: {
    mode: {
      type: "string",
      required: true,
      choices: ["focused", "broad"],
      description: "Change breadth",
    },
    hiddenDefault: {
      type: "string",
      default: "SECRET-DEFAULT",
    },
  },
  allowedScope: {
    commit: true,
    push: false,
    maxPublication: "none",
    transports: ["clipboard"],
  },
} as const;

describe("HandoffRecipeCatalogService", () => {
  it("stores immutable recipe versions in the existing prompt version history", async () => {
    const vault = createVault();
    const catalog = new HandoffRecipeCatalogService(vault);

    const first = await catalog.saveRecipe(v1);
    const duplicate = await catalog.saveRecipe(v1);
    const second = await catalog.saveRecipe({
      ...v1,
      version: "1.1.0",
      template: "Apply {{param:mode}} with the revised synthetic instructions.",
    });

    expect(first.created).toBe(true);
    expect(duplicate.created).toBe(false);
    expect(second.promptId).toBe(first.promptId);

    const recipes = await catalog.listRecipes();
    expect(recipes.map((recipe) => recipe.version)).toEqual([
      "1.0.0",
      "1.1.0",
    ]);
    expect((await catalog.getExact("repo-change", "1.0.0"))?.template).toBe(
      v1.template,
    );
  });

  it("rejects conflicting content under an existing exact identity/version", async () => {
    const catalog = new HandoffRecipeCatalogService(createVault());
    await catalog.saveRecipe(v1);

    await expect(
      catalog.saveRecipe({
        ...v1,
        template: "Different content under the same version.",
      }),
    ).rejects.toBeInstanceOf(HandoffRecipeVersionConflictError);
  });

  it("exports only selected metadata and omits recipe bodies and default values", async () => {
    const catalog = new HandoffRecipeCatalogService(createVault());
    await catalog.saveRecipe(v1);

    const exported = await catalog.exportCatalog([
      { id: "repo-change", version: "1.0.0" },
    ]);

    expect(exported.catalog.recipes).toHaveLength(1);
    expect(exported.catalog.recipes[0]?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(exported.machineReadable).not.toContain("SECRET-BODY");
    expect(exported.machineReadable).not.toContain("SECRET-DEFAULT");
    expect(exported.chatFriendly).not.toContain("SECRET-BODY");
    expect(exported.chatFriendly).not.toContain("SECRET-DEFAULT");
    expect(exported.chatFriendly).toContain("repo-change@1.0.0");
  });

  it("loads the persisted exact-version registry used by the resolver", async () => {
    const catalog = new HandoffRecipeCatalogService(createVault());
    await catalog.saveRecipe(v1);
    const registry = await catalog.loadRegistry();

    const result = resolveCompactHandoff(
      {
        protocol: "pv-handoff/1",
        recipe: "repo-change",
        recipeVersion: "1.0.0",
        project: "app-prompt-vault",
        task: "Synthetic task",
        parameters: {
          mode: "focused",
        },
        scope: {
          commit: true,
          push: false,
          publication: "none",
          transport: "clipboard",
        },
      },
      registry,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.expandedText).toContain("Apply focused");
    }
  });
});
