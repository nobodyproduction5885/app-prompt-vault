import type Database from "better-sqlite3";
import { generateIntegrityChecksum } from "../lib/platform-core.js";
import type {
  DataInfusionDefinition,
  DataInfusionReceipt,
} from "../domain/dataInfusionAdapter.js";

export interface DataInfusionMappingRow {
  readonly profileId: string;
  readonly profileVersion: string;
  readonly studioIdentityKey: string;
  readonly namespace: string;
  readonly slug: string;
  readonly promptId: string;
  readonly semanticVersionExplicit: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DataInfusionTargetState extends DataInfusionMappingRow {
  readonly title: string;
  readonly category: string | null;
  readonly promptUpdatedAt: string;
  readonly versionId: string;
  readonly semanticVersion: string;
  readonly body: string;
  readonly versionUpdatedAt: string;
}

export interface DataInfusionReceiptRow {
  readonly receiptId: string;
  readonly requestId: string;
  readonly previewDigest: string;
  readonly requestFingerprint: string;
  readonly receiptJson: string;
  readonly receiptDigest: string;
  readonly appliedAt: string;
}

interface RawTargetRow {
  profile_id: string;
  profile_version: string;
  studio_identity_key: string;
  namespace: string;
  mapped_slug: string;
  prompt_id: string;
  semantic_version_explicit: number;
  mapping_created_at: string;
  mapping_updated_at: string;
  prompt_slug: string;
  title: string | null;
  category: string | null;
  prompt_updated_at: string;
  version_id: string | null;
  semantic_version: string | null;
  body: string | null;
  version_updated_at: string | null;
}

interface RawReceiptRow {
  receipt_id: string;
  request_id: string;
  preview_digest: string;
  request_fingerprint: string;
  receipt_json: string;
  receipt_digest: string;
  applied_at: string;
}

function mapTargetRow(row: RawTargetRow): DataInfusionTargetState {
  if (
    !row.version_id ||
    row.semantic_version === null ||
    row.body === null ||
    row.version_updated_at === null
  ) {
    throw new Error("Mapped Prompt Vault record has no current version");
  }
  if (row.prompt_slug !== row.mapped_slug) {
    throw new Error("Mapped Prompt Vault slug no longer matches adapter identity");
  }
  return {
    profileId: row.profile_id,
    profileVersion: row.profile_version,
    studioIdentityKey: row.studio_identity_key,
    namespace: row.namespace,
    slug: row.mapped_slug,
    promptId: row.prompt_id,
    semanticVersionExplicit: row.semantic_version_explicit === 1,
    createdAt: row.mapping_created_at,
    updatedAt: row.mapping_updated_at,
    title: row.title ?? "",
    category: row.category,
    promptUpdatedAt: row.prompt_updated_at,
    versionId: row.version_id,
    semanticVersion: row.semantic_version,
    body: row.body,
    versionUpdatedAt: row.version_updated_at,
  };
}

function mapReceiptRow(row: RawReceiptRow): DataInfusionReceiptRow {
  return {
    receiptId: row.receipt_id,
    requestId: row.request_id,
    previewDigest: row.preview_digest,
    requestFingerprint: row.request_fingerprint,
    receiptJson: row.receipt_json,
    receiptDigest: row.receipt_digest,
    appliedAt: row.applied_at,
  };
}

function promptChecksumPayload(input: {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  category: string | null;
  isFavorite: boolean;
  rating: number | null;
}): string {
  return JSON.stringify({
    id: input.id,
    slug: input.slug,
    title: input.title,
    description: input.description,
    category: input.category,
    isFavorite: input.isFavorite,
    rating: input.rating,
  });
}

export class DataInfusionAdapterRepository {
  public constructor(private readonly database: Database.Database) {
    this.database.pragma("foreign_keys = ON");
    this.database.pragma("busy_timeout = 5000");
    if (
      !this.hasTable("data_infusion_identity_map") ||
      !this.hasTable("data_infusion_receipts")
    ) {
      throw new Error("Data Infusion adapter migration is not applied");
    }
  }

  public atomic<T>(operation: () => T): T {
    // Acquire the write reservation before revision/replay reads so distinct
    // connections cannot both validate the same revision and then race writes.
    return this.database.transaction(operation).immediate();
  }

  public listMappedTargets(
    profileId: string,
    profileVersion: string,
  ): readonly DataInfusionTargetState[] {
    const rows = this.database
      .prepare(
        `SELECT
           m.profile_id,
           m.profile_version,
           m.studio_identity_key,
           m.namespace,
           m.slug AS mapped_slug,
           m.prompt_id,
           m.semantic_version_explicit,
           m.created_at AS mapping_created_at,
           m.updated_at AS mapping_updated_at,
           p.slug AS prompt_slug,
           p.title,
           p.category,
           p.updated_at AS prompt_updated_at,
           pv.id AS version_id,
           pv.semantic_version,
           pv.body,
           pv.updated_at AS version_updated_at
         FROM data_infusion_identity_map m
         JOIN prompts p ON p.id = m.prompt_id
         LEFT JOIN prompt_versions pv ON pv.id = (
           SELECT id
           FROM prompt_versions
           WHERE prompt_id = p.id
           ORDER BY datetime(created_at) DESC, rowid DESC
           LIMIT 1
         )
         WHERE m.profile_id = ?
           AND m.profile_version = ?
           AND p.deleted_at IS NULL
         ORDER BY p.id ASC`,
      )
      .all(profileId, profileVersion) as RawTargetRow[];
    return rows.map(mapTargetRow);
  }

  public getMappedTarget(
    profileId: string,
    profileVersion: string,
    studioIdentityKey: string,
  ): DataInfusionTargetState | null {
    const row = this.database
      .prepare(
        `SELECT
           m.profile_id,
           m.profile_version,
           m.studio_identity_key,
           m.namespace,
           m.slug AS mapped_slug,
           m.prompt_id,
           m.semantic_version_explicit,
           m.created_at AS mapping_created_at,
           m.updated_at AS mapping_updated_at,
           p.slug AS prompt_slug,
           p.title,
           p.category,
           p.updated_at AS prompt_updated_at,
           pv.id AS version_id,
           pv.semantic_version,
           pv.body,
           pv.updated_at AS version_updated_at
         FROM data_infusion_identity_map m
         JOIN prompts p ON p.id = m.prompt_id
         LEFT JOIN prompt_versions pv ON pv.id = (
           SELECT id
           FROM prompt_versions
           WHERE prompt_id = p.id
           ORDER BY datetime(created_at) DESC, rowid DESC
           LIMIT 1
         )
         WHERE m.profile_id = ?
           AND m.profile_version = ?
           AND m.studio_identity_key = ?
           AND p.deleted_at IS NULL
         LIMIT 1`,
      )
      .get(
        profileId,
        profileVersion,
        studioIdentityKey,
      ) as RawTargetRow | undefined;
    return row ? mapTargetRow(row) : null;
  }

  public getMappedTargetByPromptId(
    profileId: string,
    profileVersion: string,
    promptId: string,
  ): DataInfusionTargetState | null {
    const target = this.listMappedTargets(profileId, profileVersion).find(
      (candidate) => candidate.promptId === promptId,
    );
    return target ?? null;
  }

  public promptIdForSlug(slug: string): string | null {
    const row = this.database
      .prepare("SELECT id FROM prompts WHERE slug = ? LIMIT 1")
      .get(slug) as { id: string } | undefined;
    return row?.id ?? null;
  }

  public semanticVersions(promptId: string): readonly string[] {
    const rows = this.database
      .prepare(
        "SELECT semantic_version FROM prompt_versions WHERE prompt_id = ? ORDER BY rowid ASC",
      )
      .all(promptId) as Array<{ semantic_version: string }>;
    return rows.map((row) => row.semantic_version);
  }

  public insertPrompt(input: {
    readonly promptId: string;
    readonly versionId: string;
    readonly definition: DataInfusionDefinition;
    readonly semanticVersion: string;
    readonly timestamp: string;
  }): void {
    const category = input.definition.category ?? null;
    const integrityChecksum = generateIntegrityChecksum(
      promptChecksumPayload({
        id: input.promptId,
        slug: input.definition.slug,
        title: input.definition.title,
        description: null,
        category,
        isFavorite: false,
        rating: null,
      }),
    );
    this.database
      .prepare(
        `INSERT INTO prompts
         (id, slug, title, description, category, is_favorite, rating, integrity_checksum, created_at, updated_at)
         VALUES (?, ?, ?, NULL, ?, 0, NULL, ?, ?, ?)`,
      )
      .run(
        input.promptId,
        input.definition.slug,
        input.definition.title,
        category,
        integrityChecksum,
        input.timestamp,
        input.timestamp,
      );

    this.database
      .prepare(
        `INSERT INTO prompt_versions
         (id, prompt_id, semantic_version, body, format, changelog, integrity_checksum, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'markdown', ?, ?, ?, ?)`,
      )
      .run(
        input.versionId,
        input.promptId,
        input.semanticVersion,
        input.definition.body,
        "Created by reviewed Data Infusion adapter apply",
        generateIntegrityChecksum(input.definition.body),
        input.timestamp,
        input.timestamp,
      );
  }

  public insertMapping(input: {
    readonly profileId: string;
    readonly profileVersion: string;
    readonly studioIdentityKey: string;
    readonly namespace: string;
    readonly slug: string;
    readonly promptId: string;
    readonly semanticVersionExplicit: boolean;
    readonly timestamp: string;
  }): void {
    this.database
      .prepare(
        `INSERT INTO data_infusion_identity_map
         (profile_id, profile_version, studio_identity_key, namespace, slug, prompt_id, semantic_version_explicit, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.profileId,
        input.profileVersion,
        input.studioIdentityKey,
        input.namespace,
        input.slug,
        input.promptId,
        input.semanticVersionExplicit ? 1 : 0,
        input.timestamp,
        input.timestamp,
      );
  }

  public updateCategory(
    promptId: string,
    category: string,
    timestamp: string,
  ): void {
    const row = this.database
      .prepare(
        "SELECT id, slug, title, description, is_favorite, rating FROM prompts WHERE id = ? AND deleted_at IS NULL",
      )
      .get(promptId) as
      | {
          id: string;
          slug: string;
          title: string | null;
          description: string | null;
          is_favorite: number;
          rating: number | null;
        }
      | undefined;
    if (!row) throw new Error("Mapped prompt is unavailable");
    const checksum = generateIntegrityChecksum(
      promptChecksumPayload({
        id: row.id,
        slug: row.slug,
        title: row.title ?? "",
        description: row.description,
        category,
        isFavorite: row.is_favorite === 1,
        rating: row.rating,
      }),
    );
    this.database
      .prepare(
        "UPDATE prompts SET category = ?, integrity_checksum = ?, updated_at = ? WHERE id = ?",
      )
      .run(category, checksum, timestamp, promptId);
  }

  public insertVersion(input: {
    readonly promptId: string;
    readonly versionId: string;
    readonly semanticVersion: string;
    readonly body: string;
    readonly timestamp: string;
  }): void {
    this.database
      .prepare(
        `INSERT INTO prompt_versions
         (id, prompt_id, semantic_version, body, format, changelog, integrity_checksum, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'markdown', ?, ?, ?, ?)`,
      )
      .run(
        input.versionId,
        input.promptId,
        input.semanticVersion,
        input.body,
        "Data Infusion missing-field enrichment",
        generateIntegrityChecksum(input.body),
        input.timestamp,
        input.timestamp,
      );
    this.database
      .prepare("UPDATE prompts SET updated_at = ? WHERE id = ?")
      .run(input.timestamp, input.promptId);
  }

  public markSemanticVersionExplicit(
    profileId: string,
    profileVersion: string,
    studioIdentityKey: string,
    timestamp: string,
  ): void {
    this.database
      .prepare(
        `UPDATE data_infusion_identity_map
         SET semantic_version_explicit = 1, updated_at = ?
         WHERE profile_id = ? AND profile_version = ? AND studio_identity_key = ?`,
      )
      .run(timestamp, profileId, profileVersion, studioIdentityKey);
  }

  public getReceiptByRequestId(requestId: string): DataInfusionReceiptRow | null {
    const row = this.database
      .prepare(
        "SELECT receipt_id, request_id, preview_digest, request_fingerprint, receipt_json, receipt_digest, applied_at FROM data_infusion_receipts WHERE request_id = ? LIMIT 1",
      )
      .get(requestId) as RawReceiptRow | undefined;
    return row ? mapReceiptRow(row) : null;
  }

  public getReceiptByPreviewDigest(
    previewDigest: string,
  ): DataInfusionReceiptRow | null {
    const row = this.database
      .prepare(
        "SELECT receipt_id, request_id, preview_digest, request_fingerprint, receipt_json, receipt_digest, applied_at FROM data_infusion_receipts WHERE preview_digest = ? LIMIT 1",
      )
      .get(previewDigest) as RawReceiptRow | undefined;
    return row ? mapReceiptRow(row) : null;
  }

  public getReceipt(receiptId: string): DataInfusionReceiptRow | null {
    const row = this.database
      .prepare(
        "SELECT receipt_id, request_id, preview_digest, request_fingerprint, receipt_json, receipt_digest, applied_at FROM data_infusion_receipts WHERE receipt_id = ? LIMIT 1",
      )
      .get(receiptId) as RawReceiptRow | undefined;
    return row ? mapReceiptRow(row) : null;
  }

  public insertReceipt(
    receipt: DataInfusionReceipt,
    requestFingerprint: string,
  ): void {
    this.database
      .prepare(
        `INSERT INTO data_infusion_receipts
         (receipt_id, request_id, preview_digest, request_fingerprint, receipt_json, receipt_digest, applied_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        receipt.receiptId,
        receipt.requestId,
        receipt.previewDigest,
        requestFingerprint,
        JSON.stringify(receipt),
        generateIntegrityChecksum(JSON.stringify(receipt)),
        receipt.appliedAt,
      );
  }

  private hasTable(name: string): boolean {
    const row = this.database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=? LIMIT 1",
      )
      .get(name) as { name?: string } | undefined;
    return row?.name === name;
  }
}
