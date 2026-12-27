import {
  HANDOFF_PROTOCOL,
  handoffRecipeDigest,
  handoffRecipeSchema,
  type HandoffRecipe,
} from "./handoff.js";
import { sha256 } from "./recovery.js";

export const HANDOFF_RECIPE_CATEGORY = "handoff-recipe";
export const HANDOFF_CATALOG_SCHEMA = "prompt-vault-handoff-catalog/1";

export interface HandoffRecipeRef {
  readonly id: string;
  readonly version: string;
}

export interface HandoffCatalogParameterMetadata {
  readonly name: string;
  readonly type: "string" | "number" | "boolean";
  readonly required: boolean;
  readonly hasDefault: boolean;
  readonly choices?: readonly string[];
  readonly description?: string;
}

export interface HandoffCatalogRecipeMetadata {
  readonly id: string;
  readonly version: string;
  readonly digest: string;
  readonly description: string;
  readonly projectIdentity?: string;
  readonly parameters: readonly HandoffCatalogParameterMetadata[];
  readonly allowedScope: HandoffRecipe["allowedScope"];
}

export interface HandoffCatalogDocument {
  readonly schema: typeof HANDOFF_CATALOG_SCHEMA;
  readonly handoffProtocol: typeof HANDOFF_PROTOCOL;
  readonly recipes: readonly HandoffCatalogRecipeMetadata[];
}

export interface HandoffCatalogExport {
  readonly catalog: HandoffCatalogDocument;
  readonly machineReadable: string;
  readonly chatFriendly: string;
}

export function handoffRecipeSlug(id: string): string {
  return `handoff-recipe-${sha256(id).slice(0, 24)}`;
}

export function handoffRecipeKey(ref: HandoffRecipeRef): string {
  return `${ref.id}@${ref.version}`;
}

export function compareHandoffRecipes(
  left: HandoffRecipe,
  right: HandoffRecipe,
): number {
  const identity = left.id.localeCompare(right.id);
  if (identity !== 0) return identity;
  return left.version.localeCompare(right.version, undefined, { numeric: true });
}

export function parseStoredHandoffRecipe(body: string): HandoffRecipe {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new Error("Stored handoff recipe is not valid JSON");
  }

  const parsed = handoffRecipeSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("Stored handoff recipe failed schema validation");
  }
  return parsed.data;
}

export function toHandoffCatalogMetadata(
  recipe: HandoffRecipe,
): HandoffCatalogRecipeMetadata {
  return {
    id: recipe.id,
    version: recipe.version,
    digest: handoffRecipeDigest(recipe),
    description: recipe.description,
    ...(recipe.projectIdentity
      ? { projectIdentity: recipe.projectIdentity }
      : {}),
    parameters: Object.entries(recipe.parameters)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, parameter]) => ({
        name,
        type: parameter.type,
        required: parameter.required,
        hasDefault: parameter.default !== undefined,
        ...(parameter.choices ? { choices: [...parameter.choices] } : {}),
        ...(parameter.description
          ? { description: parameter.description }
          : {}),
      })),
    allowedScope: recipe.allowedScope,
  };
}

export function buildHandoffCatalog(
  recipes: readonly HandoffRecipe[],
): HandoffCatalogDocument {
  return {
    schema: HANDOFF_CATALOG_SCHEMA,
    handoffProtocol: HANDOFF_PROTOCOL,
    recipes: [...recipes]
      .sort(compareHandoffRecipes)
      .map(toHandoffCatalogMetadata),
  };
}

export function renderHandoffChatCatalog(
  catalog: HandoffCatalogDocument,
): string {
  const lines = [
    `Prompt Vault handoff catalog (${catalog.handoffProtocol})`,
    "Recipe bodies and default parameter values are intentionally omitted.",
  ];

  for (const recipe of catalog.recipes) {
    lines.push(
      "",
      `- ${recipe.id}@${recipe.version} [sha256:${recipe.digest}]`,
      `  description: ${recipe.description}`,
      `  project: ${recipe.projectIdentity ?? "any exact project supplied by the handoff"}`,
    );

    const required = recipe.parameters
      .filter((parameter) => parameter.required && !parameter.hasDefault)
      .map((parameter) => `${parameter.name}:${parameter.type}`);
    const optional = recipe.parameters
      .filter((parameter) => !parameter.required || parameter.hasDefault)
      .map((parameter) =>
        `${parameter.name}:${parameter.type}${parameter.hasDefault ? " (default exists)" : ""}`,
      );

    lines.push(
      `  required parameters: ${required.length > 0 ? required.join(", ") : "none"}`,
      `  optional parameters: ${optional.length > 0 ? optional.join(", ") : "none"}`,
      `  effects: commit=${recipe.allowedScope.commit}; push=${recipe.allowedScope.push}; maxPublication=${recipe.allowedScope.maxPublication}; transports=${recipe.allowedScope.transports.join(",") || "none"}`,
    );
  }

  return `${lines.join("\n")}\n`;
}

export function exportHandoffCatalog(
  recipes: readonly HandoffRecipe[],
): HandoffCatalogExport {
  const catalog = buildHandoffCatalog(recipes);
  return {
    catalog,
    machineReadable: `${JSON.stringify(catalog, null, 2)}\n`,
    chatFriendly: renderHandoffChatCatalog(catalog),
  };
}
