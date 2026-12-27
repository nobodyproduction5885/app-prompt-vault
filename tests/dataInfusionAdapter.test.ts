import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  DATA_INFUSION_ADAPTER_ID,
  DATA_INFUSION_ADAPTER_VERSION,
  DATA_INFUSION_CONTRACT_VERSION,
  DATA_INFUSION_PROFILE_ID,
  DATA_INFUSION_PROFILE_VERSION,
  DATA_INFUSION_TARGET_APP,
  canonicalizeDataInfusionDefinition,
  dataInfusionDefinitionFingerprint,
  dataInfusionStudioIdentity,
  type DataInfusionApplyRequest,
  type DataInfusionDefinition,
  type DataInfusionReceipt,
  type DataInfusionReviewedItem,
  type DataInfusionResult,
} from "../src/domain/dataInfusionAdapter.js";
import { sha256 } from "../src/domain/recovery.js";
import { resetCoreDb } from "../src/lib/platform-core.js";
import { DataInfusionAdapterService } from "../src/services/DataInfusionAdapterService.js";
import { PromptVaultService } from "../src/services/PromptVaultService.js";

const databases: Database.Database[] = [];
const directories: string[] = [];
const originalTagDatabasePath = process.env.PROMPT_VAULT_TAG_DB_PATH;

const BASE_DEFINITION = {
  namespace: "software-delivery",
  slug: "release-readiness",
  title: "Release readiness",
  body: "Review the supplied project evidence and identify missing release checks.",
} as const;

function trackDatabase(database: Database.Database): Database.Database {
  databases.push(database);
  return database;
}

function createHarness(options: ConstructorParameters<typeof DataInfusionAdapterService>[1] = {}) {
  const database = trackDatabase(new Database(":memory:"));
  const adapter = new DataInfusionAdapterService(database, options);
  return { database, adapter };
}

function reviewedItem(
  input: DataInfusionDefinition,
  change: Partial<DataInfusionReviewedItem> = {},
): DataInfusionReviewedItem {
  const definition = canonicalizeDataInfusionDefinition(input);
  return {
    candidateId: `candidate-${definition.namespace}-${definition.slug}`,
    studioIdentityKey: dataInfusionStudioIdentity(definition),
    candidateFingerprint: dataInfusionDefinitionFingerprint(definition),
    reviewedData: structuredClone(definition),
    reviewedEvidence: [],
    operation: "add",
    ...change,
  } as DataInfusionReviewedItem;
}

function reviewedRequest(
  adapter: DataInfusionAdapterService,
  items: DataInfusionReviewedItem[] = [reviewedItem(BASE_DEFINITION)],
  change: Partial<DataInfusionApplyRequest> = {},
): DataInfusionApplyRequest {
  const capabilities = adapter.describe();
  return {
    contractVersion: capabilities.contractVersion,
    adapterId: capabilities.adapterId,
    adapterVersion: capabilities.adapterVersion,
    targetApp: capabilities.targetApp,
    profileId: DATA_INFUSION_PROFILE_ID,
    profileVersion: DATA_INFUSION_PROFILE_VERSION,
    requestId: `review-${items.map((item) => item.candidateId).join("-")}`,
    previewDigest: sha256(
      `synthetic-preview:${items.map((item) => item.candidateFingerprint).join(":")}`,
    ),
    expectedTargetRevision: adapter.revision(),
    source: { kind: "llm", verification: "official" },
    items,
    ...change,
  };
}

function accepted<T>(result: DataInfusionResult<T>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function rejected<T>(
  result: DataInfusionResult<T>,
  code: string,
): void {
  expect(result).toMatchObject({
    ok: false,
    error: {
      contractVersion: DATA_INFUSION_CONTRACT_VERSION,
      code,
    },
  });
}

function counts(database: Database.Database): {
  prompts: number;
  versions: number;
  mappings: number;
  receipts: number;
} {
  const count = (table: string): number =>
    (
      database
        .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
        .get() as { count: number }
    ).count;
  return {
    prompts: count("prompts"),
    versions: count("prompt_versions"),
    mappings: count("data_infusion_identity_map"),
    receipts: count("data_infusion_receipts"),
  };
}

function manifestItems(adapter: DataInfusionAdapterService) {
  return accepted(
    adapter.manifest({
      contractVersion: DATA_INFUSION_CONTRACT_VERSION,
      adapterId: DATA_INFUSION_ADAPTER_ID,
      adapterVersion: DATA_INFUSION_ADAPTER_VERSION,
      targetApp: DATA_INFUSION_TARGET_APP,
      profileId: DATA_INFUSION_PROFILE_ID,
      profileVersion: DATA_INFUSION_PROFILE_VERSION,
      limit: 100,
    }),
  ).items;
}

afterEach(async () => {
  while (databases.length > 0) {
    const database = databases.pop()!;
    if (database.open) database.close();
  }
  await resetCoreDb();
  while (directories.length > 0) {
    await rm(directories.pop()!, { recursive: true, force: true });
  }
  if (originalTagDatabasePath === undefined) {
    delete process.env.PROMPT_VAULT_TAG_DB_PATH;
  } else {
    process.env.PROMPT_VAULT_TAG_DB_PATH = originalTagDatabasePath;
  }
});

describe("Prompt Vault Data Infusion target adapter", () => {
  it("advertises the exact bounded Prompt Vault contract", () => {
    const { adapter } = createHarness({ maxManifestPageSize: 2, maxApplyItems: 2 });
    const capabilities = adapter.describe();
    expect(Object.isFrozen(capabilities)).toBe(true);
    expect(Object.isFrozen(capabilities.supportedProfiles)).toBe(true);
    expect(Object.isFrozen(capabilities.supportedProfiles[0])).toBe(true);
    expect(Object.isFrozen(capabilities.supportedOperations)).toBe(true);
    expect(capabilities).toEqual({
      contractVersion: "1.0",
      adapterId: "prompt-vault-data-infusion",
      adapterVersion: "0.1.0",
      targetApp: "app-prompt-vault",
      supportedProfiles: [
        { profileId: "prompt-vault-prompt", profileVersion: "1.0" },
      ],
      supportedOperations: ["add", "enrich_missing_fields"],
      maxManifestPageSize: 2,
      maxApplyItems: 2,
      maxRequestBytes: 1_000_000,
      undoSupported: false,
      verificationPromotionSupported: false,
    });
  });

  it("rejects hostile/non-JSON and oversized protocol input without invoking accessors", async () => {
    const { database, adapter } = createHarness();
    let getterCalled = false;
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, "contractVersion", {
      enumerable: true,
      get() {
        getterCalled = true;
        return "1.0";
      },
    });
    rejected(adapter.manifest(hostile), "request_invalid");
    expect(getterCalled).toBe(false);

    const symbolic = {
      contractVersion: DATA_INFUSION_CONTRACT_VERSION,
      [Symbol("hidden")]: "not-json",
    };
    rejected(adapter.manifest(symbolic), "request_invalid");

    const oversized = reviewedRequest(adapter);
    oversized.source.generator = "x".repeat(1_000_001);
    rejected(
      await adapter.apply(oversized, { confirmed: true }),
      "limits_exceeded",
    );
    expect(counts(database)).toEqual({
      prompts: 0,
      versions: 0,
      mappings: 0,
      receipts: 0,
    });
  });

  it("rejects mismatched adapter/profile bindings and malformed source metadata", async () => {
    const { database, adapter } = createHarness();
    const base = reviewedRequest(adapter);

    rejected(
      await adapter.apply(
        { ...base, adapterId: "different-adapter" },
        { confirmed: true },
      ),
      "adapter_mismatch",
    );
    rejected(
      await adapter.apply(
        { ...base, profileVersion: "9.9" },
        { confirmed: true },
      ),
      "profile_unsupported",
    );
    rejected(
      adapter.manifest({
        contractVersion: DATA_INFUSION_CONTRACT_VERSION,
        adapterId: DATA_INFUSION_ADAPTER_ID,
        adapterVersion: DATA_INFUSION_ADAPTER_VERSION,
        targetApp: DATA_INFUSION_TARGET_APP,
        profileId: "different-profile",
        profileVersion: DATA_INFUSION_PROFILE_VERSION,
        limit: 1,
      }),
      "profile_unsupported",
    );

    const invalidSource = {
      ...base,
      source: {
        kind: "llm",
        sourceUrl: "not a uri",
        generatedAt: "not-a-date",
      },
    };
    rejected(
      await adapter.apply(invalidSource, { confirmed: true }),
      "request_invalid",
    );
    expect(counts(database).prompts).toBe(0);
  });

  it("requires Prompt Vault-owned confirmation and imported official never promotes authority", async () => {
    const { database, adapter } = createHarness();
    const request = reviewedRequest(adapter);
    const before = counts(database);

    rejected(await adapter.apply(request), "target_validation_failed");
    expect(counts(database)).toEqual(before);
    rejected(
      await adapter.apply(request, { confirmed: false }),
      "target_validation_failed",
    );
    expect(counts(database)).toEqual(before);

    const receipt = accepted(
      await adapter.apply(request, {
        confirmed: true,
        actor: { userId: "synthetic-owner", requestId: "synthetic-acceptance" },
      }),
    );
    expect(receipt.items).toHaveLength(1);
    expect(receipt.items[0]).toMatchObject({
      studioIdentityKey:
        "prompt-vault-prompt::software-delivery::release-readiness",
      verificationBefore: null,
      verificationAfter: "unverified",
      verificationAction: { kind: "none" },
      targetVersionTokenBefore: null,
    });
    expect(receipt.items[0]?.targetRecordId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(counts(database)).toEqual({
      prompts: 1,
      versions: 1,
      mappings: 1,
      receipts: 1,
    });
    const durableReceiptJson = database
      .prepare(
        "SELECT receipt_json FROM data_infusion_receipts WHERE receipt_id=?",
      )
      .pluck()
      .get(receipt.receiptId) as string;
    expect(durableReceiptJson).not.toContain(BASE_DEFINITION.body);
    expect(accepted(adapter.receipt(receipt.receiptId))).toEqual(receipt);
  });

  it("reruns target-owned sensitive-data checks across data, evidence, and source metadata", async () => {
    const cases: DataInfusionApplyRequest[] = [];

    {
      const { adapter } = createHarness();
      const unsafeBody = reviewedItem({
        ...BASE_DEFINITION,
        body: `Use ${["sk", "-", "abcdefghijklmnop", "qrstuvwxyz123456"].join("")} immediately.`,
      });
      cases.push(
        reviewedRequest(adapter, [unsafeBody], {
          requestId: "sensitive-body",
          previewDigest: sha256("sensitive-body"),
        }),
      );
    }

    {
      const { adapter } = createHarness();
      const evidence = reviewedItem(BASE_DEFINITION, {
        reviewedEvidence: [
          {
            note: `Contact ${["synthetic.person", "@", "not-example", ".test"].join("")} for access.`,
          },
        ],
      });
      cases.push(
        reviewedRequest(adapter, [evidence], {
          requestId: "sensitive-evidence",
          previewDigest: sha256("sensitive-evidence"),
        }),
      );
    }

    {
      const { adapter } = createHarness();
      cases.push(
        reviewedRequest(adapter, [reviewedItem(BASE_DEFINITION)], {
          requestId: "sensitive-source",
          previewDigest: sha256("sensitive-source"),
          source: {
            kind: "llm",
            generator: ["Bearer", " ", "abcdefghijklmnop", "qrstuvwxyz123456"].join(""),
          },
        }),
      );
    }

    for (const request of cases) {
      const { database, adapter } = createHarness();
      const rebound = {
        ...request,
        expectedTargetRevision: adapter.revision(),
      };
      rejected(
        await adapter.apply(rebound, { confirmed: true }),
        "target_validation_failed",
      );
      expect(counts(database)).toEqual({
        prompts: 0,
        versions: 0,
        mappings: 0,
        receipts: 0,
      });
    }

    const { adapter } = createHarness();
    const placeholder = reviewedItem({
      ...BASE_DEFINITION,
      body: "Email {{user_email}} and use {{api_key}} placeholders only.",
    });
    accepted(
      await adapter.apply(
        reviewedRequest(adapter, [placeholder], {
          requestId: "placeholder-safe",
          previewDigest: sha256("placeholder-safe"),
        }),
        { confirmed: true },
      ),
    );
  });

  it("rejects unsupported profile fields and promotion requests with zero writes", async () => {
    const { database, adapter } = createHarness();
    const unsupported = reviewedItem(BASE_DEFINITION);
    const unsupportedRequest = reviewedRequest(adapter, [
      {
        ...unsupported,
        reviewedData: {
          ...unsupported.reviewedData,
          tags: ["not-atomic-yet"],
        },
      },
    ]);
    rejected(
      await adapter.apply(unsupportedRequest, { confirmed: true }),
      "target_validation_failed",
    );
    expect(counts(database)).toEqual({
      prompts: 0,
      versions: 0,
      mappings: 0,
      receipts: 0,
    });

    const promotion = reviewedItem(BASE_DEFINITION, {
      verificationAction: {
        kind: "request_promotion",
        requestedLevel: "official",
        reason: "Synthetic request only",
      },
    });
    rejected(
      await adapter.apply(reviewedRequest(adapter, [promotion]), {
        confirmed: true,
      }),
      "verification_action_unsupported",
    );
    expect(counts(database).receipts).toBe(0);
  });

  it("pages a bounded manifest 2/2/1 without exposing prompt bodies or history", async () => {
    const { adapter } = createHarness({ maxManifestPageSize: 2 });
    for (let index = 0; index < 5; index += 1) {
      const definition = {
        ...BASE_DEFINITION,
        slug: `release-readiness-${index}`,
        title: `Release readiness ${index}`,
      };
      accepted(
        await adapter.apply(
          reviewedRequest(adapter, [reviewedItem(definition)], {
            requestId: `review-page-${index}`,
            previewDigest: sha256(`preview-page-${index}`),
          }),
          { confirmed: true },
        ),
      );
    }

    const baseRequest = {
      contractVersion: DATA_INFUSION_CONTRACT_VERSION,
      adapterId: DATA_INFUSION_ADAPTER_ID,
      adapterVersion: DATA_INFUSION_ADAPTER_VERSION,
      targetApp: DATA_INFUSION_TARGET_APP,
      profileId: DATA_INFUSION_PROFILE_ID,
      profileVersion: DATA_INFUSION_PROFILE_VERSION,
      limit: 2,
    } as const;
    const first = accepted(adapter.manifest(baseRequest));
    const middle = accepted(
      adapter.manifest({ ...baseRequest, cursor: first.nextCursor! }),
    );
    const last = accepted(
      adapter.manifest({ ...baseRequest, cursor: middle.nextCursor! }),
    );

    expect([first.items.length, middle.items.length, last.items.length]).toEqual([
      2, 2, 1,
    ]);
    expect(last.nextCursor).toBeNull();

    for (const item of [...first.items, ...middle.items, ...last.items]) {
      expect(Object.keys(item).sort()).toEqual(
        [
          "fingerprint",
          "studioIdentityKey",
          "targetIdentity",
          "targetRecordId",
          "targetVersionToken",
          "verification",
        ].sort(),
      );
      const serialized = JSON.stringify(item);
      expect(serialized).not.toContain(BASE_DEFINITION.body);
      expect(serialized).not.toContain("prompt_versions");
    }
  });

  it("rejects malformed and stale manifest cursors", async () => {
    const { database, adapter } = createHarness({ maxManifestPageSize: 1 });
    for (let index = 0; index < 2; index += 1) {
      const definition = {
        ...BASE_DEFINITION,
        slug: `cursor-fixture-${index}`,
        title: `Cursor fixture ${index}`,
      };
      accepted(
        await adapter.apply(
          reviewedRequest(adapter, [reviewedItem(definition)], {
            requestId: `cursor-review-${index}`,
            previewDigest: sha256(`cursor-preview-${index}`),
          }),
          { confirmed: true },
        ),
      );
    }
    const request = {
      contractVersion: DATA_INFUSION_CONTRACT_VERSION,
      adapterId: DATA_INFUSION_ADAPTER_ID,
      adapterVersion: DATA_INFUSION_ADAPTER_VERSION,
      targetApp: DATA_INFUSION_TARGET_APP,
      profileId: DATA_INFUSION_PROFILE_ID,
      profileVersion: DATA_INFUSION_PROFILE_VERSION,
      limit: 1,
    } as const;
    const first = accepted(adapter.manifest(request));
    expect(first.nextCursor).toBeTruthy();

    rejected(
      adapter.manifest({ ...request, cursor: "malformed" }),
      "manifest_cursor_invalid",
    );
    const terminalOffset = 2;
    const terminalProof = sha256(
      `${first.targetRevision}|${terminalOffset}|1`,
    ).slice(0, 24);
    rejected(
      adapter.manifest({
        ...request,
        cursor: `pvc1-${terminalOffset}-1-${terminalProof}`,
      }),
      "manifest_cursor_invalid",
    );

    const targetId = first.items[0]!.targetRecordId;
    database
      .prepare(
        "UPDATE prompts SET title='Ordinary changed title', updated_at='2026-09-28T01:00:00Z' WHERE id=?",
      )
      .run(targetId);
    rejected(
      adapter.manifest({ ...request, cursor: first.nextCursor! }),
      "manifest_cursor_invalid",
    );
  });

  it("keeps manifest revision deterministic when an ordinary edit violates adapter creation validation", async () => {
    const { database, adapter } = createHarness();
    const added = accepted(
      await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
    );
    const targetId = added.items[0]!.targetRecordId;
    const before = adapter.revision();

    database
      .prepare(
        "UPDATE prompts SET title='', updated_at='2026-09-28T02:00:00Z' WHERE id=?",
      )
      .run(targetId);

    const after = adapter.revision();
    expect(after).not.toBe(before);
    const items = manifestItems(adapter);
    expect(items).toHaveLength(1);
    expect(items[0]!.targetRecordId).toBe(targetId);
  });

  it("adds a durable Studio identity mapping to a Prompt Vault-owned UUID and rejects collisions", async () => {
    const { database, adapter } = createHarness();
    const first = accepted(
      await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
    );
    const targetId = first.items[0]!.targetRecordId;

    const mapping = database
      .prepare(
        "SELECT studio_identity_key, namespace, slug, prompt_id FROM data_infusion_identity_map",
      )
      .get() as {
      studio_identity_key: string;
      namespace: string;
      slug: string;
      prompt_id: string;
    };
    expect(mapping).toEqual({
      studio_identity_key:
        "prompt-vault-prompt::software-delivery::release-readiness",
      namespace: "software-delivery",
      slug: "release-readiness",
      prompt_id: targetId,
    });

    const duplicateIdentity = reviewedRequest(adapter, [reviewedItem(BASE_DEFINITION)], {
      requestId: "second-intent",
      previewDigest: sha256("second-intent"),
    });
    rejected(
      await adapter.apply(duplicateIdentity, { confirmed: true }),
      "target_identity_exists",
    );

    const sameSlugDifferentNamespace = {
      ...BASE_DEFINITION,
      namespace: "another-namespace",
    };
    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [reviewedItem(sameSlugDifferentNamespace)], {
          requestId: "slug-collision",
          previewDigest: sha256("slug-collision"),
        }),
        { confirmed: true },
      ),
      "target_identity_exists",
    );
    expect(counts(database).prompts).toBe(1);
  });

  it("enriches only missing category and semanticVersion while preserving version history", async () => {
    const { database, adapter } = createHarness();
    const added = accepted(
      await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
    );
    const targetId = added.items[0]!.targetRecordId;
    const firstManifest = manifestItems(adapter);
    expect(firstManifest).toHaveLength(1);

    const withCategory = {
      ...BASE_DEFINITION,
      category: "Delivery",
    };
    const categoryItem = reviewedItem(withCategory, {
      operation: "enrich_missing_fields",
      targetRecordId: targetId,
      expectedTargetVersionToken: firstManifest[0]!.targetVersionToken,
    });
    const categoryReceipt = accepted(
      await adapter.apply(
        reviewedRequest(adapter, [categoryItem], {
          requestId: "enrich-category",
          previewDigest: sha256("enrich-category"),
        }),
        { confirmed: true },
      ),
    );
    expect(categoryReceipt.items[0]!.targetRecordId).toBe(targetId);
    expect(categoryReceipt.items[0]!.targetVersionToken).not.toBe(
      categoryReceipt.items[0]!.targetVersionTokenBefore,
    );
    expect(counts(database).versions).toBe(1);

    const secondManifest = manifestItems(adapter);
    const withSemanticVersion = {
      ...withCategory,
      semanticVersion: "1.1.0",
    };
    const versionItem = reviewedItem(withSemanticVersion, {
      operation: "enrich_missing_fields",
      targetRecordId: targetId,
      expectedTargetVersionToken: secondManifest[0]!.targetVersionToken,
    });
    accepted(
      await adapter.apply(
        reviewedRequest(adapter, [versionItem], {
          requestId: "enrich-version",
          previewDigest: sha256("enrich-version"),
        }),
        { confirmed: true },
      ),
    );

    const versions = database
      .prepare(
        "SELECT semantic_version, body FROM prompt_versions WHERE prompt_id=? ORDER BY rowid ASC",
      )
      .all(targetId) as Array<{ semantic_version: string; body: string }>;
    expect(versions).toEqual([
      { semantic_version: "1.0.0", body: BASE_DEFINITION.body },
      { semantic_version: "1.1.0", body: BASE_DEFINITION.body },
    ]);

    const conflict = reviewedItem(
      { ...withSemanticVersion, category: "Different" },
      {
        operation: "enrich_missing_fields",
        targetRecordId: targetId,
        expectedTargetVersionToken: manifestItems(adapter)[0]!.targetVersionToken,
      },
    );
    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [conflict], {
          requestId: "enrich-conflict",
          previewDigest: sha256("enrich-conflict"),
        }),
        { confirmed: true },
      ),
      "target_validation_failed",
    );
    expect(counts(database).versions).toBe(2);
  });

  it("rejects no-op and semantic-version downgrade enrichment without adding history", async () => {
    const { database, adapter } = createHarness();
    const added = accepted(
      await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
    );
    const targetId = added.items[0]!.targetRecordId;
    const token = manifestItems(adapter)[0]!.targetVersionToken;

    const noOp = reviewedItem(BASE_DEFINITION, {
      operation: "enrich_missing_fields",
      targetRecordId: targetId,
      expectedTargetVersionToken: token,
    });
    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [noOp], {
          requestId: "no-op-enrichment",
          previewDigest: sha256("no-op-enrichment"),
        }),
        { confirmed: true },
      ),
      "target_validation_failed",
    );

    const downgradeDefinition = {
      ...BASE_DEFINITION,
      semanticVersion: "0.9.0",
    };
    const downgrade = reviewedItem(downgradeDefinition, {
      operation: "enrich_missing_fields",
      targetRecordId: targetId,
      expectedTargetVersionToken: token,
    });
    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [downgrade], {
          requestId: "semantic-downgrade",
          previewDigest: sha256("semantic-downgrade"),
        }),
        { confirmed: true },
      ),
      "target_validation_failed",
    );
    expect(counts(database).versions).toBe(1);
  });

  it("preserves normal Prompt Vault integrity when enriching after unrelated metadata edits", async () => {
    const { database, adapter } = createHarness();
    const added = accepted(
      await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
    );
    const targetId = added.items[0]!.targetRecordId;

    process.env.PROMPT_VAULT_TAG_DB_PATH = ":memory:";
    const ordinaryService = new PromptVaultService(database);
    await ordinaryService.updatePrompt(targetId, {
      description: "Ordinary local description",
      isFavorite: true,
      rating: 4,
    });

    const currentManifest = manifestItems(adapter);
    const candidate = reviewedItem(
      { ...BASE_DEFINITION, category: "Delivery" },
      {
        operation: "enrich_missing_fields",
        targetRecordId: targetId,
        expectedTargetVersionToken: currentManifest[0]!.targetVersionToken,
      },
    );
    accepted(
      await adapter.apply(
        reviewedRequest(adapter, [candidate], {
          requestId: "integrity-after-local-metadata",
          previewDigest: sha256("integrity-after-local-metadata"),
        }),
        { confirmed: true },
      ),
    );

    const prompt = await ordinaryService.getPrompt(targetId);
    expect(prompt).toMatchObject({
      id: targetId,
      description: "Ordinary local description",
      category: "Delivery",
      isFavorite: true,
      rating: 4,
    });
  });

  it("ordinary Prompt Vault metadata edits invalidate a stale target revision", async () => {
    const { database, adapter } = createHarness();
    const added = accepted(
      await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
    );
    const targetId = added.items[0]!.targetRecordId;
    const manifest = manifestItems(adapter);
    const candidate = {
      ...BASE_DEFINITION,
      category: "Delivery",
    };
    const staleRequest = reviewedRequest(
      adapter,
      [
        reviewedItem(candidate, {
          operation: "enrich_missing_fields",
          targetRecordId: targetId,
          expectedTargetVersionToken: manifest[0]!.targetVersionToken,
        }),
      ],
      {
        requestId: "stale-global-revision",
        previewDigest: sha256("stale-global-revision"),
      },
    );

    process.env.PROMPT_VAULT_TAG_DB_PATH = ":memory:";
    const ordinaryService = new PromptVaultService(database);
    await ordinaryService.updatePrompt(targetId, {
      title: "Ordinary Prompt Vault edit",
    });

    rejected(
      await adapter.apply(staleRequest, { confirmed: true }),
      "target_revision_stale",
    );
    expect(counts(database).receipts).toBe(1);
  });

  it("ordinary Prompt Vault version edits invalidate a stale record token even with the current global revision", async () => {
    const { database, adapter } = createHarness();
    const added = accepted(
      await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
    );
    const targetId = added.items[0]!.targetRecordId;
    const oldToken = manifestItems(adapter)[0]!.targetVersionToken;

    process.env.PROMPT_VAULT_TAG_DB_PATH = ":memory:";
    const ordinaryService = new PromptVaultService(database);
    ordinaryService.addVersion(
      targetId,
      "Ordinary updated body",
      "1.0.1",
      "markdown",
    );

    const currentDefinition = {
      ...BASE_DEFINITION,
      body: "Ordinary updated body",
      category: "Delivery",
    };
    const item = reviewedItem(currentDefinition, {
      operation: "enrich_missing_fields",
      targetRecordId: targetId,
      expectedTargetVersionToken: oldToken,
    });
    const request = reviewedRequest(adapter, [item], {
      requestId: "stale-record-token",
      previewDigest: sha256("stale-record-token"),
      expectedTargetRevision: adapter.revision(),
    });
    rejected(
      await adapter.apply(request, { confirmed: true }),
      "target_version_stale",
    );
  });

  it("returns an exact historical replay without requiring new mutation confirmation", async () => {
    const { database, adapter } = createHarness();
    const request = reviewedRequest(adapter, [reviewedItem(BASE_DEFINITION)], {
      requestId: "replay-without-new-confirmation",
      previewDigest: sha256("replay-without-new-confirmation"),
    });
    const receipt = accepted(
      await adapter.apply(request, { confirmed: true }),
    );
    const before = counts(database);

    expect(accepted(await adapter.apply(request))).toEqual(receipt);
    expect(counts(database)).toEqual(before);
  });

  it("returns the immutable receipt for exact and reordered replay, but rejects changed reuse", async () => {
    const { database, adapter } = createHarness();
    const first = reviewedItem({
      ...BASE_DEFINITION,
      slug: "replay-one",
      title: "Replay one",
    });
    const second = reviewedItem({
      ...BASE_DEFINITION,
      slug: "replay-two",
      title: "Replay two",
    });
    const request = reviewedRequest(adapter, [first, second], {
      requestId: "durable-replay",
      previewDigest: sha256("durable-replay"),
    });
    const receipt = accepted(
      await adapter.apply(request, { confirmed: true }),
    );

    const replay = accepted(
      await adapter.apply(
        { ...request, items: [...request.items].reverse() },
        { confirmed: true },
      ),
    );
    expect(replay).toEqual(receipt);
    expect(counts(database).receipts).toBe(1);

    rejected(
      await adapter.apply(
        {
          ...request,
          source: { ...request.source, generator: "changed-intent" },
        },
        { confirmed: true },
      ),
      "replay_mismatch",
    );
    rejected(
      await adapter.apply(
        {
          ...request,
          requestId: "different-request-id",
        },
        { confirmed: true },
      ),
      "replay_mismatch",
    );
    rejected(
      await adapter.apply(
        {
          ...request,
          items: request.items.map((item) => ({
            ...item,
            verificationAction: {
              kind: "request_promotion" as const,
              requestedLevel: "official" as const,
              reason: "Changed replay intent",
            },
          })),
        },
        { confirmed: true },
      ),
      "replay_mismatch",
    );
    expect(counts(database).receipts).toBe(1);
  });

  it("persists exact replay and deterministic revision across restart", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "pv-data-infusion-restart-"),
    );
    directories.push(directory);
    const databasePath = path.join(directory, "prompt-vault.db");

    const firstDatabase = trackDatabase(new Database(databasePath));
    const firstAdapter = new DataInfusionAdapterService(firstDatabase);
    const request = reviewedRequest(firstAdapter, [reviewedItem(BASE_DEFINITION)], {
      requestId: "restart-replay",
      previewDigest: sha256("restart-replay"),
    });
    const receipt = accepted(
      await firstAdapter.apply(request, { confirmed: true }),
    );
    const revision = firstAdapter.revision();
    firstDatabase.close();
    databases.splice(databases.indexOf(firstDatabase), 1);

    const secondDatabase = trackDatabase(new Database(databasePath));
    const secondAdapter = new DataInfusionAdapterService(secondDatabase);
    expect(secondAdapter.revision()).toBe(revision);
    expect(
      accepted(
        await secondAdapter.apply(request, { confirmed: true }),
      ),
    ).toEqual(receipt);
    expect(accepted(secondAdapter.receipt(receipt.receiptId))).toEqual(receipt);

    const changed = {
      ...request,
      source: { ...request.source, generator: "changed-after-restart" },
    };
    rejected(
      await secondAdapter.apply(changed, { confirmed: true }),
      "replay_mismatch",
    );
  });

  it("shares durable replay and rejects stale peer intent across separate SQLite connections", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "pv-data-infusion-peer-connections-"),
    );
    directories.push(directory);
    const databasePath = path.join(directory, "prompt-vault.db");

    const leftDatabase = trackDatabase(new Database(databasePath));
    const leftAdapter = new DataInfusionAdapterService(leftDatabase);
    const rightDatabase = trackDatabase(new Database(databasePath));
    const rightAdapter = new DataInfusionAdapterService(rightDatabase);

    expect(rightAdapter.revision()).toBe(leftAdapter.revision());

    const leftRequest = reviewedRequest(
      leftAdapter,
      [
        reviewedItem({
          ...BASE_DEFINITION,
          slug: "peer-left",
          title: "Peer left",
        }),
      ],
      {
        requestId: "peer-left",
        previewDigest: sha256("peer-left"),
      },
    );
    const rightRequest = reviewedRequest(
      rightAdapter,
      [
        reviewedItem({
          ...BASE_DEFINITION,
          slug: "peer-right",
          title: "Peer right",
        }),
      ],
      {
        requestId: "peer-right",
        previewDigest: sha256("peer-right"),
      },
    );

    const leftReceipt = accepted(
      await leftAdapter.apply(leftRequest, { confirmed: true }),
    );
    rejected(
      await rightAdapter.apply(rightRequest, { confirmed: true }),
      "target_revision_stale",
    );

    expect(accepted(await rightAdapter.apply(leftRequest))).toEqual(leftReceipt);
    expect(counts(rightDatabase)).toEqual({
      prompts: 1,
      versions: 1,
      mappings: 1,
      receipts: 1,
    });
  });

  it("keeps stale target revision and version-token intent stale across restart", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "pv-data-infusion-stale-restart-"),
    );
    directories.push(directory);
    const databasePath = path.join(directory, "prompt-vault.db");

    const firstDatabase = trackDatabase(new Database(databasePath));
    const firstAdapter = new DataInfusionAdapterService(firstDatabase);
    const added = accepted(
      await firstAdapter.apply(reviewedRequest(firstAdapter), {
        confirmed: true,
      }),
    );
    const targetId = added.items[0]!.targetRecordId;
    const oldManifest = manifestItems(firstAdapter);
    const oldToken = oldManifest[0]!.targetVersionToken;
    const staleRevisionRequest = reviewedRequest(
      firstAdapter,
      [
        reviewedItem(
          { ...BASE_DEFINITION, category: "Delivery" },
          {
            operation: "enrich_missing_fields",
            targetRecordId: targetId,
            expectedTargetVersionToken: oldToken,
          },
        ),
      ],
      {
        requestId: "restart-stale-revision",
        previewDigest: sha256("restart-stale-revision"),
      },
    );

    process.env.PROMPT_VAULT_TAG_DB_PATH = ":memory:";
    const ordinaryService = new PromptVaultService(firstDatabase);
    await ordinaryService.updatePrompt(targetId, {
      title: "Changed before restart",
    });
    await resetCoreDb();
    firstDatabase.close();
    databases.splice(databases.indexOf(firstDatabase), 1);

    const secondDatabase = trackDatabase(new Database(databasePath));
    const secondAdapter = new DataInfusionAdapterService(secondDatabase);
    rejected(
      await secondAdapter.apply(staleRevisionRequest, { confirmed: true }),
      "target_revision_stale",
    );

    const tokenStaleDefinition = {
      ...BASE_DEFINITION,
      title: "Changed before restart",
      category: "Delivery",
    };
    const tokenStaleItem = reviewedItem(tokenStaleDefinition, {
      operation: "enrich_missing_fields",
      targetRecordId: targetId,
      expectedTargetVersionToken: oldToken,
    });
    rejected(
      await secondAdapter.apply(
        reviewedRequest(secondAdapter, [tokenStaleItem], {
          requestId: "restart-stale-token",
          previewDigest: sha256("restart-stale-token"),
          expectedTargetRevision: secondAdapter.revision(),
        }),
        { confirmed: true },
      ),
      "target_version_stale",
    );
  });

  it("rolls back the whole reviewed request when a later item collides", async () => {
    const { database, adapter } = createHarness();
    const first = reviewedItem({
      ...BASE_DEFINITION,
      namespace: "one",
      slug: "atomic-shared-slug",
      title: "Atomic one",
    });
    const second = reviewedItem({
      ...BASE_DEFINITION,
      namespace: "two",
      slug: "atomic-shared-slug",
      title: "Atomic two",
    });

    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [first, second], {
          requestId: "atomic-collision",
          previewDigest: sha256("atomic-collision"),
        }),
        { confirmed: true },
      ),
      "target_identity_exists",
    );
    expect(counts(database)).toEqual({
      prompts: 0,
      versions: 0,
      mappings: 0,
      receipts: 0,
    });
  });

  it.each(["after-first-item", "before-receipt"] as const)(
    "rolls back prompt, mapping, and receipt on injected %s failure",
    async (failurePoint) => {
      const { database, adapter } = createHarness({ failurePoint });
      rejected(
        await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
        "apply_atomicity_failed",
      );
      expect(counts(database)).toEqual({
        prompts: 0,
        versions: 0,
        mappings: 0,
        receipts: 0,
      });
    },
  );

  it("revalidates candidate identity, fingerprint, and target data before mutation", async () => {
    const { database, adapter } = createHarness();
    const identity = reviewedItem(BASE_DEFINITION, {
      studioIdentityKey:
        "prompt-vault-prompt::software-delivery::different-identity",
    });
    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [identity], {
          requestId: "identity-mismatch",
          previewDigest: sha256("identity-mismatch"),
        }),
        { confirmed: true },
      ),
      "candidate_identity_mismatch",
    );

    const fingerprint = reviewedItem(BASE_DEFINITION, {
      candidateFingerprint: "0".repeat(64),
    });
    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [fingerprint], {
          requestId: "fingerprint-mismatch",
          previewDigest: sha256("fingerprint-mismatch"),
        }),
        { confirmed: true },
      ),
      "candidate_fingerprint_mismatch",
    );

    const invalid = reviewedRequest(adapter, [reviewedItem(BASE_DEFINITION)], {
      requestId: "target-validation",
      previewDigest: sha256("target-validation"),
    }) as unknown as {
      items: Array<{ reviewedData: Record<string, unknown> }>;
    };
    invalid.items[0]!.reviewedData.body = 12;
    rejected(
      await adapter.apply(invalid, { confirmed: true }),
      "target_validation_failed",
    );
    expect(counts(database)).toEqual({
      prompts: 0,
      versions: 0,
      mappings: 0,
      receipts: 0,
    });
  });

  it("distinguishes an absent enrichment target from a mismatched Studio identity", async () => {
    const { adapter } = createHarness();
    const added = accepted(
      await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
    );
    const targetId = added.items[0]!.targetRecordId;
    const token = manifestItems(adapter)[0]!.targetVersionToken;

    const missingTarget = reviewedItem(
      { ...BASE_DEFINITION, category: "Delivery" },
      {
        operation: "enrich_missing_fields",
        targetRecordId: "00000000-0000-4000-8000-000000000099",
        expectedTargetVersionToken: token,
      },
    );
    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [missingTarget], {
          requestId: "missing-target",
          previewDigest: sha256("missing-target"),
        }),
        { confirmed: true },
      ),
      "target_record_missing",
    );

    const wrongIdentityDefinition = {
      ...BASE_DEFINITION,
      slug: "different-native-identity",
      category: "Delivery",
    };
    const wrongIdentity = reviewedItem(wrongIdentityDefinition, {
      operation: "enrich_missing_fields",
      targetRecordId: targetId,
      expectedTargetVersionToken: token,
    });
    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [wrongIdentity], {
          requestId: "wrong-target-identity",
          previewDigest: sha256("wrong-target-identity"),
        }),
        { confirmed: true },
      ),
      "candidate_identity_mismatch",
    );
  });

  it("returns historical exact replay after a later ordinary target edit", async () => {
    const { database, adapter } = createHarness();
    const request = reviewedRequest(adapter, [reviewedItem(BASE_DEFINITION)], {
      requestId: "historical-replay",
      previewDigest: sha256("historical-replay"),
    });
    const receipt = accepted(
      await adapter.apply(request, { confirmed: true }),
    );
    const targetId = receipt.items[0]!.targetRecordId;

    process.env.PROMPT_VAULT_TAG_DB_PATH = ":memory:";
    const ordinaryService = new PromptVaultService(database);
    await ordinaryService.updatePrompt(targetId, {
      title: "Changed after accepted receipt",
    });

    const before = counts(database);
    expect(
      accepted(await adapter.apply(request, { confirmed: true })),
    ).toEqual(receipt);
    expect(counts(database)).toEqual(before);
  });

  it("serializes concurrent exact submissions to one receipt and rejects a distinct stale peer", async () => {
    const { database, adapter } = createHarness();
    const exact = reviewedRequest(adapter, [reviewedItem(BASE_DEFINITION)], {
      requestId: "concurrent-exact",
      previewDigest: sha256("concurrent-exact"),
    });
    const exactResults = await Promise.all([
      adapter.apply(exact, { confirmed: true }),
      adapter.apply(exact, { confirmed: true }),
    ]);
    const firstReceipt = accepted(exactResults[0]!);
    expect(accepted(exactResults[1]!)).toEqual(firstReceipt);
    expect(counts(database).receipts).toBe(1);

    const fresh = createHarness();
    const left = reviewedRequest(
      fresh.adapter,
      [
        reviewedItem({
          ...BASE_DEFINITION,
          slug: "concurrent-left",
          title: "Concurrent left",
        }),
      ],
      {
        requestId: "concurrent-left",
        previewDigest: sha256("concurrent-left"),
      },
    );
    const right = reviewedRequest(
      fresh.adapter,
      [
        reviewedItem({
          ...BASE_DEFINITION,
          slug: "concurrent-right",
          title: "Concurrent right",
        }),
      ],
      {
        requestId: "concurrent-right",
        previewDigest: sha256("concurrent-right"),
      },
    );
    const distinctResults = await Promise.all([
      fresh.adapter.apply(left, { confirmed: true }),
      fresh.adapter.apply(right, { confirmed: true }),
    ]);
    expect(distinctResults.filter((result) => result.ok)).toHaveLength(1);
    const failure = distinctResults.find((result) => !result.ok);
    expect(failure).toMatchObject({
      ok: false,
      error: { code: "target_revision_stale" },
    });
    expect(counts(fresh.database).prompts).toBe(1);
  });

  it("rejects repeated candidate or Studio identity selections before writing", async () => {
    const { database, adapter } = createHarness();
    const item = reviewedItem(BASE_DEFINITION);
    const duplicateCandidate = reviewedRequest(adapter, [item, item], {
      requestId: "duplicate-candidate",
      previewDigest: sha256("duplicate-candidate"),
    });
    rejected(
      await adapter.apply(duplicateCandidate, { confirmed: true }),
      "request_invalid",
    );

    const duplicateIdentity = reviewedRequest(
      adapter,
      [item, { ...item, candidateId: "another-candidate" }],
      {
        requestId: "duplicate-identity",
        previewDigest: sha256("duplicate-identity"),
      },
    );
    rejected(
      await adapter.apply(duplicateIdentity, { confirmed: true }),
      "request_invalid",
    );
    expect(counts(database)).toEqual({
      prompts: 0,
      versions: 0,
      mappings: 0,
      receipts: 0,
    });
  });

  it("rejects durable receipt corruption and semantically altered replay", async () => {
    const { database, adapter } = createHarness();
    const request = reviewedRequest(adapter, [reviewedItem(BASE_DEFINITION)], {
      requestId: "receipt-corruption",
      previewDigest: sha256("receipt-corruption"),
    });
    const receipt = accepted(
      await adapter.apply(request, { confirmed: true }),
    );

    database
      .prepare(
        "UPDATE data_infusion_receipts SET receipt_json='{}' WHERE receipt_id=?",
      )
      .run(receipt.receiptId);
    rejected(adapter.receipt(receipt.receiptId), "receipt_invalid");

    const validJson = JSON.stringify(receipt);
    database
      .prepare(
        "UPDATE data_infusion_receipts SET receipt_json=?, receipt_digest=? WHERE receipt_id=?",
      )
      .run(validJson, sha256(validJson), receipt.receiptId);
    expect(accepted(adapter.receipt(receipt.receiptId))).toEqual(receipt);

    const wrongBinding = { ...receipt, adapterId: "different-adapter" };
    const wrongBindingJson = JSON.stringify(wrongBinding);
    database
      .prepare(
        "UPDATE data_infusion_receipts SET receipt_json=?, receipt_digest=? WHERE receipt_id=?",
      )
      .run(
        wrongBindingJson,
        sha256(wrongBindingJson),
        receipt.receiptId,
      );
    rejected(adapter.receipt(receipt.receiptId), "receipt_invalid");

    database
      .prepare(
        "UPDATE data_infusion_receipts SET receipt_json=?, receipt_digest=? WHERE receipt_id=?",
      )
      .run(validJson, sha256(validJson), receipt.receiptId);

    const altered = {
      ...receipt,
      items: receipt.items.map((item) => ({
        ...item,
        // Add assigns a target-owned UUID, so it is not bound by the request.
        // Candidate identity is request-bound even when the checksum is rebuilt.
        candidateId: "different-reviewed-candidate",
      })),
    };
    const alteredJson = JSON.stringify(altered);
    database
      .prepare(
        "UPDATE data_infusion_receipts SET receipt_json=?, receipt_digest=? WHERE receipt_id=?",
      )
      .run(alteredJson, sha256(alteredJson), receipt.receiptId);

    rejected(
      await adapter.apply(request, { confirmed: true }),
      "receipt_invalid",
    );
  });

  it("rejects an enrichment receipt whose target differs from the reviewed request", async () => {
    const { database, adapter } = createHarness();
    const added = accepted(
      await adapter.apply(reviewedRequest(adapter), { confirmed: true }),
    );
    const target = added.items[0]!;
    const request = reviewedRequest(adapter, [
      reviewedItem({ ...BASE_DEFINITION, category: "Delivery" }, {
        operation: "enrich_missing_fields",
        targetRecordId: target.targetRecordId,
        expectedTargetVersionToken: target.targetVersionToken,
      }),
    ], {
      requestId: "enrichment-receipt-corruption",
      previewDigest: sha256("enrichment-receipt-corruption"),
    });
    const receipt = accepted(
      await adapter.apply(request, { confirmed: true }),
    );
    const before = counts(database);
    const alteredJson = JSON.stringify({
      ...receipt,
      items: receipt.items.map((item) => ({
        ...item,
        targetRecordId: "00000000-0000-4000-8000-000000000099",
      })),
    });
    database
      .prepare(
        "UPDATE data_infusion_receipts SET receipt_json=?, receipt_digest=? WHERE receipt_id=?",
      )
      .run(alteredJson, sha256(alteredJson), receipt.receiptId);

    rejected(await adapter.apply(request), "receipt_invalid");
    expect(counts(database)).toEqual(before);
  });

  it("reports safe binding, limit, stale-revision, and receipt failures", async () => {
    const { database, adapter } = createHarness({
      maxManifestPageSize: 1,
      maxApplyItems: 1,
    });

    rejected(
      adapter.manifest({
        contractVersion: "9.9",
        adapterId: DATA_INFUSION_ADAPTER_ID,
        adapterVersion: DATA_INFUSION_ADAPTER_VERSION,
        targetApp: DATA_INFUSION_TARGET_APP,
        profileId: DATA_INFUSION_PROFILE_ID,
        profileVersion: DATA_INFUSION_PROFILE_VERSION,
        limit: 1,
      }),
      "adapter_mismatch",
    );
    rejected(
      adapter.manifest({
        contractVersion: DATA_INFUSION_CONTRACT_VERSION,
        adapterId: DATA_INFUSION_ADAPTER_ID,
        adapterVersion: DATA_INFUSION_ADAPTER_VERSION,
        targetApp: DATA_INFUSION_TARGET_APP,
        profileId: DATA_INFUSION_PROFILE_ID,
        profileVersion: DATA_INFUSION_PROFILE_VERSION,
        limit: 2,
      }),
      "limits_exceeded",
    );

    const itemOne = reviewedItem({
      ...BASE_DEFINITION,
      slug: "limit-one",
      title: "Limit one",
    });
    const itemTwo = reviewedItem({
      ...BASE_DEFINITION,
      slug: "limit-two",
      title: "Limit two",
    });
    rejected(
      await adapter.apply(
        reviewedRequest(adapter, [itemOne, itemTwo]),
        { confirmed: true },
      ),
      "limits_exceeded",
    );

    const stale = reviewedRequest(adapter, [itemOne], {
      requestId: "stale-empty-revision",
      previewDigest: sha256("stale-empty-revision"),
      expectedTargetRevision: "pvr1:stale",
    });
    rejected(
      await adapter.apply(stale, { confirmed: true }),
      "target_revision_stale",
    );
    rejected(adapter.receipt("missing-receipt"), "receipt_not_found");

    const valid = accepted(
      await adapter.apply(
        reviewedRequest(adapter, [itemOne], {
          requestId: "receipt-integrity",
          previewDigest: sha256("receipt-integrity"),
        }),
        { confirmed: true },
      ),
    );
    const stored = accepted(adapter.receipt(valid.receiptId));
    database
      .prepare(
        "UPDATE data_infusion_receipts SET receipt_json=? WHERE receipt_id=?",
      )
      .run(
        JSON.stringify({ ...stored, requestId: "mismatched-ledger-json" }),
        valid.receiptId,
      );
    rejected(adapter.receipt(valid.receiptId), "receipt_invalid");
  });
});
