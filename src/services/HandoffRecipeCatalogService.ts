import { randomUUID } from "node:crypto";
import {
  InMemoryHandoffRecipeRegistry,
  handoffRecipeSchema,
  stableJson,
  type HandoffRecipe,
  type HandoffRecipeLookup,
} from "../domain/handoff.js";
import {
  HANDOFF_RECIPE_CATEGORY,
  compareHandoffRecipes,
  exportHandoffCatalog,
  handoffRecipeKey,
  handoffRecipeSlug,
  parseStoredHandoffRecipe,
  type HandoffCatalogExport,
  type HandoffRecipeRef,
} from "../domain/handoffCatalog.js";
import type { PromptVaultService } from "./PromptVaultService.js";

export interface SaveHandoffRecipeResult {
  readonly created: boolean;
  readonly promptId: string;
  readonly recipe: HandoffRecipe;
}

export class HandoffRecipeVersionConflictError extends Error {
  public constructor(
    public readonly recipeId: string,
    public readonly version: string,
  ) {
    super(
      `Handoff recipe ${recipeId}@${version} already exists with different content`,
    );
    this.name = "HandoffRecipeVersionConflictError";
  }
}

export class StoredHandoffRecipeError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "StoredHandoffRecipeError";
  }
}

function parseStoredRecipe(body: string): HandoffRecipe {
  try {
    return parseStoredHandoffRecipe(body);
  } catch (error) {
    throw new StoredHandoffRecipeError(
      error instanceof Error ? error.message : "Stored handoff recipe is invalid",
    );
  }
}

/**
 * Persists handoff recipes inside the existing prompt/version store.
 *
 * A recipe identity maps to one reserved-category prompt. Every recipe version
 * is stored as an immutable prompt version containing canonical JSON. This
 * deliberately reuses normal backup/recovery rather than creating a second
 * database or hidden persistence path.
 */
export class HandoffRecipeCatalogService {
  public constructor(private readonly vault: PromptVaultService) {}

  public async listRecipes(): Promise<readonly HandoffRecipe[]> {
    const prompts = (await this.vault.listAllPrompts()).filter(
      (prompt) => prompt.category === HANDOFF_RECIPE_CATEGORY,
    );
    const recipes: HandoffRecipe[] = [];
    const seen = new Set<string>();

    for (const prompt of prompts) {
      const versions = this.vault.listPromptVersions(prompt.id);
      for (const version of versions) {
        const recipe = parseStoredRecipe(version.body);
        if (recipe.version !== version.semanticVersion) {
          throw new StoredHandoffRecipeError(
            "Stored handoff recipe version does not match its prompt version",
          );
        }
        const key = handoffRecipeKey(recipe);
        if (seen.has(key)) {
          throw new StoredHandoffRecipeError(
            "Duplicate stored handoff recipe identity/version",
          );
        }
        seen.add(key);
        recipes.push(recipe);
      }
    }

    return recipes.sort(compareHandoffRecipes);
  }

  public async getExact(
    id: string,
    version: string,
  ): Promise<HandoffRecipe | undefined> {
    return (await this.listRecipes()).find(
      (recipe) => recipe.id === id && recipe.version === version,
    );
  }

  public async loadRegistry(): Promise<HandoffRecipeLookup> {
    return new InMemoryHandoffRecipeRegistry(await this.listRecipes());
  }

  public async saveRecipe(candidate: unknown): Promise<SaveHandoffRecipeResult> {
    const recipe = handoffRecipeSchema.parse(candidate);
    const canonical = stableJson(recipe);
    const prompts = (await this.vault.listAllPrompts()).filter(
      (prompt) => prompt.category === HANDOFF_RECIPE_CATEGORY,
    );

    let matchingPromptId: string | undefined;

    for (const prompt of prompts) {
      const versions = this.vault.listPromptVersions(prompt.id);
      let promptMatchesIdentity = false;

      for (const version of versions) {
        const stored = parseStoredRecipe(version.body);
        if (stored.id !== recipe.id) continue;
        promptMatchesIdentity = true;

        if (stored.version === recipe.version) {
          if (stableJson(stored) !== canonical) {
            throw new HandoffRecipeVersionConflictError(
              recipe.id,
              recipe.version,
            );
          }
          return {
            created: false,
            promptId: prompt.id,
            recipe: stored,
          };
        }
      }

      if (promptMatchesIdentity) {
        if (matchingPromptId && matchingPromptId !== prompt.id) {
          throw new StoredHandoffRecipeError(
            "Recipe identity is split across multiple prompt records",
          );
        }
        matchingPromptId = prompt.id;
      }
    }

    if (matchingPromptId) {
      this.vault.addVersion(
        matchingPromptId,
        canonical,
        recipe.version,
        "json",
        `Handoff recipe ${recipe.id}@${recipe.version}`,
      );
      return { created: true, promptId: matchingPromptId, recipe };
    }

    const prompt = await this.vault.createPrompt({
      id: randomUUID(),
      slug: handoffRecipeSlug(recipe.id),
      title: `Handoff Recipe: ${recipe.id}`,
      description:
        "Versioned Prompt Vault handoff recipe. Edit through the recipe workflow.",
      category: HANDOFF_RECIPE_CATEGORY,
      body: canonical,
      format: "json",
      semanticVersion: recipe.version,
      tags: [],
      changelog: `Handoff recipe ${recipe.id}@${recipe.version}`,
    });

    return { created: true, promptId: prompt.id, recipe };
  }

  public async exportCatalog(
    selection?: readonly HandoffRecipeRef[],
  ): Promise<HandoffCatalogExport> {
    const recipes = await this.listRecipes();
    const requested = selection
      ? new Set(selection.map(handoffRecipeKey))
      : undefined;

    const selected = requested
      ? recipes.filter((recipe) => requested.has(handoffRecipeKey(recipe)))
      : recipes;

    if (requested && selected.length !== requested.size) {
      const available = new Set(selected.map(handoffRecipeKey));
      const missing = [...requested].find((key) => !available.has(key));
      throw new StoredHandoffRecipeError(
        `Requested catalog recipe is unavailable: ${missing ?? "unknown"}`,
      );
    }

    return exportHandoffCatalog(selected);
  }
}
