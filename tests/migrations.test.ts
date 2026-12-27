import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { PromptRepository } from "../src/repositories/PromptRepository.js";

function listIndexNames(database: Database.Database, table: string): string[] {
  const rows = database.prepare(`PRAGMA index_list('${table}')`).all() as { name: string }[];
  return rows.map((row) => row.name);
}

describe("database migrations", () => {
  it("applies all SQL files in order", () => {
    const database = new Database(":memory:");
    // eslint-disable-next-line no-new -- Constructor applies migrations synchronously.
    new PromptRepository(database);

    const promptIndexes = listIndexNames(database, "prompts");
    const versionIndexes = listIndexNames(database, "prompt_versions");
    const tagIndexes = listIndexNames(database, "tags");
    const promptTagIndexes = listIndexNames(database, "prompt_tags");

    expect(database.pragma("user_version", { simple: true })).toBe(9);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='data_infusion_identity_map'",
        )
        .get(),
    ).toBeTruthy();
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='data_infusion_receipts'",
        )
        .get(),
    ).toBeTruthy();

    expect(promptIndexes).toContain("idx_prompts_updated_at");
    expect(versionIndexes).toContain("idx_prompt_versions_prompt_id_created_at");
    expect(tagIndexes).toContain("idx_tags_label_lower");
    expect(promptTagIndexes).toContain("idx_prompt_tags_tag_id");

    database.close();
  });

  it("fails closed when migration 009 is partial or malformed", () => {
    const partial = new Database(":memory:");
    // eslint-disable-next-line no-new -- Constructor applies migrations synchronously.
    new PromptRepository(partial);
    partial.exec("DROP TABLE data_infusion_receipts");
    expect(() => new PromptRepository(partial)).toThrow(/partial/i);
    partial.close();

    const malformed = new Database(":memory:");
    // eslint-disable-next-line no-new -- Constructor applies migrations synchronously.
    new PromptRepository(malformed);
    malformed.exec(
      "DROP TABLE data_infusion_identity_map; CREATE TABLE data_infusion_identity_map (profile_id TEXT);",
    );
    expect(() => new PromptRepository(malformed)).toThrow(/malformed/i);
    malformed.close();
  });

  it("rejects v9 tables that have the right columns but lack required constraints", () => {
    const database = new Database(":memory:");
    // eslint-disable-next-line no-new -- Constructor applies migrations synchronously.
    new PromptRepository(database);
    database.exec(`
      DROP TABLE data_infusion_identity_map;
      CREATE TABLE data_infusion_identity_map (
        profile_id TEXT NOT NULL,
        profile_version TEXT NOT NULL,
        studio_identity_key TEXT NOT NULL,
        namespace TEXT NOT NULL,
        slug TEXT NOT NULL,
        prompt_id TEXT NOT NULL,
        semantic_version_explicit INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    expect(() => new PromptRepository(database)).toThrow(/malformed/i);
    database.close();
  });

  it("rejects a database that declares v9 while both adapter tables are missing", () => {
    const database = new Database(":memory:");
    // eslint-disable-next-line no-new -- Constructor applies migrations synchronously.
    new PromptRepository(database);
    database.exec(
      "DROP TABLE data_infusion_receipts; DROP TABLE data_infusion_identity_map; PRAGMA user_version = 9;",
    );
    expect(() => new PromptRepository(database)).toThrow(/missing.*version 9/i);
    database.close();
  });

  it("upgrades a v8-shaped database to v9 without rewriting prompts", () => {
    const database = new Database(":memory:");
    // eslint-disable-next-line no-new -- Constructor applies migrations synchronously.
    new PromptRepository(database);
    database
      .prepare(
        `INSERT INTO prompts
         (id, slug, title, description, category, is_favorite, rating, created_at, updated_at)
         VALUES ('v8-fixture', 'v8-fixture', 'V8 fixture', NULL, NULL, 0, NULL, '2026-09-28T00:00:00Z', '2026-09-28T00:00:00Z')`,
      )
      .run();
    database.exec(`
      INSERT INTO prompt_versions
      (id, prompt_id, semantic_version, body, created_at, updated_at)
      VALUES
      ('v8-version-1', 'v8-fixture', '1.0.0', 'Synthetic original', '2026-09-27T00:00:00Z', '2026-09-27T00:00:00Z'),
      ('v8-version-2', 'v8-fixture', '1.1.0', 'Synthetic revision', '2026-09-28T00:00:00Z', '2026-09-28T00:00:00Z');
    `);
    const promptBefore = database.prepare("SELECT * FROM prompts").all();
    const versionsBefore = database.prepare("SELECT * FROM prompt_versions ORDER BY id").all();
    database.exec(
      "DROP TABLE data_infusion_receipts; DROP TABLE data_infusion_identity_map; PRAGMA user_version = 8;",
    );

    // eslint-disable-next-line no-new -- Constructor performs the v8 -> v9 upgrade.
    new PromptRepository(database);

    expect(database.pragma("user_version", { simple: true })).toBe(9);
    expect(
      database
        .prepare("SELECT title FROM prompts WHERE id='v8-fixture'")
        .pluck()
        .get(),
    ).toBe("V8 fixture");
    expect(database.prepare("SELECT * FROM prompts").all()).toEqual(promptBefore);
    expect(database.prepare("SELECT * FROM prompt_versions ORDER BY id").all()).toEqual(versionsBefore);
    database.close();
  });
});
