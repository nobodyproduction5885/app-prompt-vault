import Database from "better-sqlite3";
import { resolve } from "node:path";
import {
  InMemoryHandoffRecipeRegistry,
  resolveCompactHandoff,
  type HandoffRecipe,
} from "../domain/handoff.js";
import {
  HANDOFF_RECIPE_CATEGORY,
  exportHandoffCatalog,
  handoffRecipeKey,
  parseStoredHandoffRecipe,
} from "../domain/handoffCatalog.js";
import {
  handoffCatalogInputSchema,
  handoffResolveInputSchema,
} from "../domain/handoffResolver.js";

interface StoredRecipeRow {
  readonly prompt_id: string;
  readonly semantic_version: string;
  readonly body: string;
}

export interface ReadOnlyHandoffRecipeStoreOptions {
  readonly databasePath: string;
  readonly requireRecipes?: boolean;
}

export class ReadOnlyHandoffRecipeStore {
  readonly #database: Database.Database;

  public constructor(options: ReadOnlyHandoffRecipeStoreOptions) {
    const databasePath = resolve(options.databasePath);
    try {
      this.#database = new Database(databasePath, {
        readonly: true,
        fileMustExist: true,
      });
    } catch {
      throw new Error(
        "Configured Prompt Vault database is unavailable or unreadable.",
      );
    }

    try {
      this.#database.pragma("query_only = ON");
      this.assertCompatibleVault();

      if (options.requireRecipes !== false && this.listRecipes().length === 0) {
        throw new Error(
          "Configured Prompt Vault contains no saved handoff recipes; refusing an empty resolver profile.",
        );
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  public listRecipes(): readonly HandoffRecipe[] {
    const rows = this.#database
      .prepare(
        `SELECT p.id AS prompt_id, pv.semantic_version, pv.body
         FROM prompts p
         INNER JOIN prompt_versions pv ON pv.prompt_id = p.id
         WHERE p.deleted_at IS NULL AND p.category = ?
         ORDER BY p.id ASC, pv.semantic_version ASC, pv.rowid ASC`,
      )
      .all(HANDOFF_RECIPE_CATEGORY) as StoredRecipeRow[];

    const seen = new Set<string>();
    const recipes: HandoffRecipe[] = [];

    for (const row of rows) {
      const recipe = parseStoredHandoffRecipe(row.body);
      if (recipe.version !== row.semantic_version) {
        throw new Error(
          "Stored handoff recipe version does not match its Prompt Vault version.",
        );
      }
      const key = handoffRecipeKey(recipe);
      if (seen.has(key)) {
        throw new Error(
          "Duplicate stored handoff recipe identity/version is not allowed.",
        );
      }
      seen.add(key);
      recipes.push(recipe);
    }

    return recipes;
  }

  public close(): void {
    if (this.#database.open) this.#database.close();
  }

  private assertCompatibleVault(): void {
    const requiredTables = ["prompts", "prompt_versions"];
    for (const table of requiredTables) {
      const row = this.#database
        .prepare(
          "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1",
        )
        .get(table) as { ok?: number } | undefined;
      if (!row?.ok) {
        throw new Error(
          "Configured database is not a compatible Prompt Vault.",
        );
      }
    }

    const promptColumns = new Set(
      (
        this.#database.prepare("PRAGMA table_info(prompts)").all() as Array<{
          name: string;
        }>
      ).map((column) => column.name),
    );
    const versionColumns = new Set(
      (
        this.#database
          .prepare("PRAGMA table_info(prompt_versions)")
          .all() as Array<{ name: string }>
      ).map((column) => column.name),
    );

    for (const column of ["id", "category", "deleted_at"]) {
      if (!promptColumns.has(column)) {
        throw new Error(
          "Configured database is not a compatible Prompt Vault.",
        );
      }
    }
    for (const column of ["prompt_id", "semantic_version", "body"]) {
      if (!versionColumns.has(column)) {
        throw new Error(
          "Configured database is not a compatible Prompt Vault.",
        );
      }
    }
  }
}

/** App-owned read-only boundary: no migrations, full-vault service or mutation API. */
export class HandoffResolverService {
  readonly #store: ReadOnlyHandoffRecipeStore;

  public constructor(options: { readonly databasePath: string }) {
    this.#store = new ReadOnlyHandoffRecipeStore(options);
  }

  public close(): void {
    this.#store.close();
  }

  public catalog(
    candidate: unknown,
  ): ReturnType<typeof exportHandoffCatalog>["catalog"] {
    const input = handoffCatalogInputSchema.parse(candidate);
    const recipes = this.#store.listRecipes();
    const requested = input.recipes
      ? new Set(input.recipes.map(handoffRecipeKey))
      : undefined;
    const selected = requested
      ? recipes.filter((recipe) => requested.has(handoffRecipeKey(recipe)))
      : recipes;

    if (requested && selected.length !== requested.size) {
      const found = new Set(selected.map(handoffRecipeKey));
      const missing = [...requested].find((key) => !found.has(key));
      throw new Error(
        `Requested exact handoff recipe is unavailable: ${missing ?? "unknown"}`,
      );
    }

    return exportHandoffCatalog(selected).catalog;
  }

  public resolve(candidate: unknown): ReturnType<typeof resolveCompactHandoff> {
    const input = handoffResolveInputSchema.parse(candidate);
    const registry = new InMemoryHandoffRecipeRegistry(
      this.#store.listRecipes(),
    );
    return resolveCompactHandoff(input.handoff, registry);
  }
}
