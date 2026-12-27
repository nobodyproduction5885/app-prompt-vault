import {
  InMemoryHandoffRecipeRegistry,
  handoffRecipeSchema,
  resolveCompactHandoff,
  stableJson,
  type HandoffRecipe,
  type ResolvedHandoff,
} from "../../../src/domain/handoff";
import {
  HANDOFF_RECIPE_CATEGORY,
  compareHandoffRecipes,
  exportHandoffCatalog,
  handoffRecipeKey,
  handoffRecipeSlug,
  parseStoredHandoffRecipe,
  type HandoffCatalogExport,
  type HandoffRecipeRef,
} from "../../../src/domain/handoffCatalog";
import { STARTER_HANDOFF_RECIPES } from "../../../src/domain/starterHandoffRecipes";
import type { PromptSummary } from "../types/prompt";
import {
  addPromptVersion,
  createPrompt,
  listPromptVersions,
  listPrompts,
} from "./promptApi";

export interface HandoffRecipeRecord {
  readonly promptId: string;
  readonly recipe: HandoffRecipe;
}

export interface SaveDesktopHandoffRecipeResult {
  readonly created: boolean;
  readonly promptId: string;
  readonly recipe: HandoffRecipe;
}

export class DesktopHandoffRecipeVersionConflictError extends Error {
  public constructor(
    public readonly recipeId: string,
    public readonly version: string,
  ) {
    super(
      `Handoff recipe ${recipeId}@${version} already exists with different content`,
    );
    this.name = "DesktopHandoffRecipeVersionConflictError";
  }
}

export class DesktopHandoffRecipeStorageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "DesktopHandoffRecipeStorageError";
  }
}

export function isHandoffRecipePrompt(prompt: PromptSummary): boolean {
  return prompt.category === HANDOFF_RECIPE_CATEGORY;
}

function parseStored(body: string): HandoffRecipe {
  try {
    return parseStoredHandoffRecipe(body);
  } catch (error) {
    throw new DesktopHandoffRecipeStorageError(
      error instanceof Error ? error.message : "Stored handoff recipe is invalid",
    );
  }
}

export async function listHandoffRecipeRecords(): Promise<
  readonly HandoffRecipeRecord[]
> {
  const prompts = (await listPrompts()).filter(isHandoffRecipePrompt);
  const records: HandoffRecipeRecord[] = [];
  const seen = new Set<string>();

  for (const prompt of prompts) {
    const versions = await listPromptVersions(prompt.id);
    for (const version of versions) {
      const recipe = parseStored(version.body);
      if (recipe.version !== version.semanticVersion) {
        throw new DesktopHandoffRecipeStorageError(
          "Stored handoff recipe version does not match its prompt version",
        );
      }
      const key = handoffRecipeKey(recipe);
      if (seen.has(key)) {
        throw new DesktopHandoffRecipeStorageError(
          "Duplicate stored handoff recipe identity/version",
        );
      }
      seen.add(key);
      records.push({ promptId: prompt.id, recipe });
    }
  }

  return records.sort((left, right) =>
    compareHandoffRecipes(left.recipe, right.recipe),
  );
}

export async function saveHandoffRecipe(
  candidate: unknown,
): Promise<SaveDesktopHandoffRecipeResult> {
  const recipe = handoffRecipeSchema.parse(candidate);
  const canonical = stableJson(recipe);
  const records = await listHandoffRecipeRecords();
  const exact = records.find(
    (record) =>
      record.recipe.id === recipe.id &&
      record.recipe.version === recipe.version,
  );

  if (exact) {
    if (stableJson(exact.recipe) !== canonical) {
      throw new DesktopHandoffRecipeVersionConflictError(
        recipe.id,
        recipe.version,
      );
    }
    return {
      created: false,
      promptId: exact.promptId,
      recipe: exact.recipe,
    };
  }

  const sameIdentity = records.filter(
    (record) => record.recipe.id === recipe.id,
  );
  const promptIds = new Set(sameIdentity.map((record) => record.promptId));
  if (promptIds.size > 1) {
    throw new DesktopHandoffRecipeStorageError(
      "Recipe identity is split across multiple prompt records",
    );
  }

  const existingPromptId = sameIdentity[0]?.promptId;
  if (existingPromptId) {
    await addPromptVersion({
      promptId: existingPromptId,
      body: canonical,
      semanticVersion: recipe.version,
      changelog: `Handoff recipe ${recipe.id}@${recipe.version}`,
    });
    return { created: true, promptId: existingPromptId, recipe };
  }

  const prompt = await createPrompt({
    slug: handoffRecipeSlug(recipe.id),
    title: `Handoff Recipe: ${recipe.id}`,
    description:
      "Versioned Prompt Vault handoff recipe. Edit through the Handoffs workspace.",
    category: HANDOFF_RECIPE_CATEGORY,
    body: canonical,
    semanticVersion: recipe.version,
    tags: [],
    changelog: `Handoff recipe ${recipe.id}@${recipe.version}`,
  });

  return { created: true, promptId: prompt.id, recipe };
}

export async function installStarterHandoffRecipes(): Promise<{
  readonly created: number;
  readonly unchanged: number;
}> {
  let created = 0;
  let unchanged = 0;
  for (const recipe of STARTER_HANDOFF_RECIPES) {
    const result = await saveHandoffRecipe(recipe);
    if (result.created) created += 1;
    else unchanged += 1;
  }
  return { created, unchanged };
}

export async function loadHandoffRecipeRegistry(): Promise<
  InMemoryHandoffRecipeRegistry
> {
  return new InMemoryHandoffRecipeRegistry(
    (await listHandoffRecipeRecords()).map((record) => record.recipe),
  );
}

export async function resolveHandoff(
  input: string | unknown,
): Promise<ResolvedHandoff> {
  return resolveCompactHandoff(input, await loadHandoffRecipeRegistry());
}

export async function exportDesktopHandoffCatalog(
  selection?: readonly HandoffRecipeRef[],
): Promise<HandoffCatalogExport> {
  const recipes = (await listHandoffRecipeRecords()).map(
    (record) => record.recipe,
  );
  const requested = selection
    ? new Set(selection.map(handoffRecipeKey))
    : undefined;
  const selected = requested
    ? recipes.filter((recipe) => requested.has(handoffRecipeKey(recipe)))
    : recipes;

  if (requested && selected.length !== requested.size) {
    const available = new Set(selected.map(handoffRecipeKey));
    const missing = [...requested].find((key) => !available.has(key));
    throw new DesktopHandoffRecipeStorageError(
      `Requested catalog recipe is unavailable: ${missing ?? "unknown"}`,
    );
  }

  return exportHandoffCatalog(selected);
}
