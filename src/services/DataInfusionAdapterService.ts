import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  DATA_INFUSION_ADAPTER_ID,
  DATA_INFUSION_ADAPTER_VERSION,
  DATA_INFUSION_CONTRACT_VERSION,
  DATA_INFUSION_LIMITS,
  DATA_INFUSION_PROFILE_ID,
  DATA_INFUSION_PROFILE_VERSION,
  DATA_INFUSION_TARGET_APP,
  canonicalizeDataInfusionDefinition,
  dataInfusionApplyRequestSchema,
  dataInfusionContainsSensitiveData,
  dataInfusionDefinitionFingerprint,
  dataInfusionFailure,
  dataInfusionManifestRequestSchema,
  dataInfusionReceiptSchema,
  dataInfusionRequestFingerprint,
  dataInfusionStudioIdentity,
  parseDataInfusionReceipt,
  snapshotDataInfusionInput,
  validateDataInfusionReceiptForRequest,
  stableDataInfusionJson,
  type DataInfusionApplyRequest,
  type DataInfusionAuthorization,
  type DataInfusionCapabilities,
  type DataInfusionDefinition,
  type DataInfusionErrorCode,
  type DataInfusionManifestItem,
  type DataInfusionManifestPage,
  type DataInfusionManifestRequest,
  type DataInfusionReceipt,
  type DataInfusionResult,
} from "../domain/dataInfusionAdapter.js";
import { sha256 } from "../domain/recovery.js";
import { PromptRepository } from "../repositories/PromptRepository.js";
import {
  DataInfusionAdapterRepository,
  type DataInfusionReceiptRow,
  type DataInfusionTargetState,
} from "../repositories/DataInfusionAdapterRepository.js";

const DEFAULT_SEMANTIC_VERSION = "1.0.0";

export interface DataInfusionAdapterServiceOptions {
  readonly maxManifestPageSize?: number;
  readonly maxApplyItems?: number;
  readonly failurePoint?: "after-first-item" | "before-receipt";
}

class AdapterRejection extends Error {
  public constructor(public readonly code: DataInfusionErrorCode) {
    super(code);
    this.name = "AdapterRejection";
  }
}

function reject(code: DataInfusionErrorCode): never {
  throw new AdapterRejection(code);
}

function compareOrdinal(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareSemver(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function definitionFromTarget(
  target: DataInfusionTargetState,
): DataInfusionDefinition {
  return canonicalizeDataInfusionDefinition({
    namespace: target.namespace,
    slug: target.slug,
    title: target.title,
    body: target.body,
    ...(target.category ? { category: target.category } : {}),
    ...(target.semanticVersionExplicit
      ? { semanticVersion: target.semanticVersion }
      : {}),
  });
}

function targetVersionToken(target: DataInfusionTargetState): string {
  return `pvt1:${sha256(
    stableDataInfusionJson({
      promptId: target.promptId,
      slug: target.slug,
      title: target.title,
      category: target.category,
      versionId: target.versionId,
      semanticVersion: target.semanticVersion,
      semanticVersionExplicit: target.semanticVersionExplicit,
      bodyDigest: sha256(target.body),
    }),
  )}`;
}

function targetFingerprint(target: DataInfusionTargetState): string {
  try {
    return dataInfusionDefinitionFingerprint(definitionFromTarget(target));
  } catch {
    // Ordinary Prompt Vault metadata writes can make a previously mapped record
    // fail this adapter profile's stricter creation schema. Revision/manifest
    // must still remain deterministic so stale reviews invalidate cleanly;
    // apply revalidation will reject mutation of that invalid target.
    return sha256(
      stableDataInfusionJson({
        namespace: target.namespace,
        slug: target.slug,
        title: target.title,
        body: target.body,
        category: target.category,
        ...(target.semanticVersionExplicit
          ? { semanticVersion: target.semanticVersion }
          : {}),
      }),
    );
  }
}

function manifestItem(target: DataInfusionTargetState): DataInfusionManifestItem {
  return {
    targetRecordId: target.promptId,
    studioIdentityKey: target.studioIdentityKey,
    fingerprint: targetFingerprint(target),
    verification: "unverified",
    targetVersionToken: targetVersionToken(target),
    targetIdentity: { scheme: "slug", value: target.slug },
  };
}

function targetRevision(items: readonly DataInfusionManifestItem[]): string {
  const material = [...items]
    .sort((left, right) =>
      compareOrdinal(left.targetRecordId, right.targetRecordId),
    )
    .map((item) => ({
      targetRecordId: item.targetRecordId,
      studioIdentityKey: item.studioIdentityKey,
      fingerprint: item.fingerprint,
      targetVersionToken: item.targetVersionToken,
    }));
  return `pvr1:${sha256(stableDataInfusionJson(material))}`;
}

function cursorFor(revision: string, offset: number, limit: number): string {
  const proof = sha256(`${revision}|${offset}|${limit}`).slice(0, 24);
  return `pvc1-${offset}-${limit}-${proof}`;
}

function parseCursor(
  cursor: string,
  revision: string,
  requestedLimit: number,
  itemCount: number,
): number | null {
  const match = /^pvc1-(\d+)-(\d+)-([a-f0-9]{24})$/.exec(cursor);
  if (!match) return null;
  const offset = Number.parseInt(match[1]!, 10);
  const limit = Number.parseInt(match[2]!, 10);
  const proof = match[3]!;
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(limit) ||
    limit !== requestedLimit ||
    offset <= 0 ||
    offset >= itemCount ||
    offset % limit !== 0 ||
    proof !== sha256(`${revision}|${offset}|${limit}`).slice(0, 24)
  ) {
    return null;
  }
  return offset;
}

function receiptFromRow(row: DataInfusionReceiptRow): DataInfusionReceipt | null {
  try {
    const receipt = parseDataInfusionReceipt(JSON.parse(row.receiptJson));
    if (
      !receipt ||
      receipt.receiptId !== row.receiptId ||
      receipt.requestId !== row.requestId ||
      receipt.previewDigest !== row.previewDigest ||
      receipt.requestFingerprint !== row.requestFingerprint ||
      receipt.appliedAt !== row.appliedAt ||
      sha256(row.receiptJson) !== row.receiptDigest
    ) {
      return null;
    }
    return receipt;
  } catch {
    return null;
  }
}

export class DataInfusionAdapterService {
  private readonly repository: DataInfusionAdapterRepository;
  private readonly capabilities: DataInfusionCapabilities;
  private readonly failurePoint:
    | "after-first-item"
    | "before-receipt"
    | undefined;

  public constructor(
    database: Database.Database,
    options: DataInfusionAdapterServiceOptions = {},
  ) {
    // PromptRepository owns migration application/inference for the Node path.
    // Constructing it here keeps the adapter standalone while reusing that
    // repository-owned schema lifecycle.
    new PromptRepository(database);

    this.repository = new DataInfusionAdapterRepository(database);
    this.failurePoint = options.failurePoint;

    const maxManifestPageSize = Math.min(
      options.maxManifestPageSize ?? DATA_INFUSION_LIMITS.pageItems,
      DATA_INFUSION_LIMITS.pageItems,
    );
    const maxApplyItems = Math.min(
      options.maxApplyItems ?? DATA_INFUSION_LIMITS.applyItems,
      DATA_INFUSION_LIMITS.applyItems,
    );
    if (maxManifestPageSize < 1 || maxApplyItems < 1) {
      throw new Error("Adapter limits must be positive");
    }

    const profile = Object.freeze({
      profileId: DATA_INFUSION_PROFILE_ID,
      profileVersion: DATA_INFUSION_PROFILE_VERSION,
    });
    const capabilities: DataInfusionCapabilities = {
      contractVersion: DATA_INFUSION_CONTRACT_VERSION,
      adapterId: DATA_INFUSION_ADAPTER_ID,
      adapterVersion: DATA_INFUSION_ADAPTER_VERSION,
      targetApp: DATA_INFUSION_TARGET_APP,
      supportedProfiles: Object.freeze([profile] as const),
      supportedOperations: Object.freeze(
        ["add", "enrich_missing_fields"] as const,
      ),
      maxManifestPageSize,
      maxApplyItems,
      maxRequestBytes: DATA_INFUSION_LIMITS.requestBytes,
      undoSupported: false,
      verificationPromotionSupported: false,
    };
    this.capabilities = Object.freeze(capabilities);
  }

  public describe(): DataInfusionCapabilities {
    return this.capabilities;
  }

  public revision(): string {
    return targetRevision(this.currentManifestItems());
  }

  public manifest(
    input: unknown,
  ): DataInfusionResult<DataInfusionManifestPage> {
    let snapshot: unknown;
    try {
      snapshot = snapshotDataInfusionInput(
        input,
        this.capabilities.maxRequestBytes,
      );
    } catch (error) {
      return dataInfusionFailure(
        error instanceof Error && error.message === "limits_exceeded"
          ? "limits_exceeded"
          : "request_invalid",
      );
    }

    const parsed = dataInfusionManifestRequestSchema.safeParse(snapshot);
    if (!parsed.success) return dataInfusionFailure("request_invalid");
    const request = parsed.data;

    const bindingFailure = this.bindingFailure(request);
    if (bindingFailure) return dataInfusionFailure(bindingFailure);
    if (request.limit > this.capabilities.maxManifestPageSize) {
      return dataInfusionFailure("limits_exceeded");
    }

    const items = this.currentManifestItems();
    const revision = targetRevision(items);
    let offset = 0;
    if (request.cursor !== undefined) {
      const parsedOffset = parseCursor(
        request.cursor,
        revision,
        request.limit,
        items.length,
      );
      if (parsedOffset === null) {
        return dataInfusionFailure("manifest_cursor_invalid");
      }
      offset = parsedOffset;
    }

    const pageItems = items.slice(offset, offset + request.limit);
    const nextOffset = offset + pageItems.length;
    const nextCursor =
      nextOffset < items.length
        ? cursorFor(revision, nextOffset, request.limit)
        : null;

    return {
      ok: true,
      value: {
        contractVersion: DATA_INFUSION_CONTRACT_VERSION,
        adapterId: DATA_INFUSION_ADAPTER_ID,
        adapterVersion: DATA_INFUSION_ADAPTER_VERSION,
        targetApp: DATA_INFUSION_TARGET_APP,
        profileId: DATA_INFUSION_PROFILE_ID,
        profileVersion: DATA_INFUSION_PROFILE_VERSION,
        targetRevision: revision,
        items: pageItems,
        nextCursor,
      },
    };
  }

  public async apply(
    input: unknown,
    authorization?: DataInfusionAuthorization,
  ): Promise<DataInfusionResult<DataInfusionReceipt>> {
    let snapshot: unknown;
    try {
      snapshot = snapshotDataInfusionInput(
        input,
        this.capabilities.maxRequestBytes,
      );
    } catch (error) {
      return dataInfusionFailure(
        error instanceof Error && error.message === "limits_exceeded"
          ? "limits_exceeded"
          : "request_invalid",
      );
    }

    const parsed = dataInfusionApplyRequestSchema.safeParse(snapshot);
    if (!parsed.success) return dataInfusionFailure("request_invalid");
    const request = parsed.data;

    const bindingFailure = this.bindingFailure(request);
    if (bindingFailure) return dataInfusionFailure(bindingFailure);
    if (request.items.length > this.capabilities.maxApplyItems) {
      return dataInfusionFailure("limits_exceeded");
    }
    const candidateIds = new Set<string>();
    const identities = new Set<string>();
    for (const item of request.items) {
      if (
        candidateIds.has(item.candidateId) ||
        identities.has(item.studioIdentityKey)
      ) {
        return dataInfusionFailure("request_invalid");
      }
      candidateIds.add(item.candidateId);
      identities.add(item.studioIdentityKey);
    }

    const requestFingerprint = dataInfusionRequestFingerprint(request);

    try {
      const receipt = this.repository.atomic(() => {
        const replay = this.resolveReplay(request, requestFingerprint);
        if (replay) return replay;

        if (!authorization?.confirmed) {
          reject("target_validation_failed");
        }

        if (
          dataInfusionContainsSensitiveData(request.source, "source") ||
          request.items.some(
            (item) =>
              dataInfusionContainsSensitiveData(item.reviewedData, "data") ||
              dataInfusionContainsSensitiveData(
                item.reviewedEvidence,
                "evidence",
              ),
          )
        ) {
          reject("target_validation_failed");
        }

        if (
          request.items.some(
            (item) =>
              item.verificationAction?.kind === "request_promotion",
          )
        ) {
          reject("verification_action_unsupported");
        }

        const revisionBefore = this.revision();
        if (request.expectedTargetRevision !== revisionBefore) {
          reject("target_revision_stale");
        }

        const receiptItems: DataInfusionReceipt["items"][number][] = [];

        for (let index = 0; index < request.items.length; index += 1) {
          const item = request.items[index]!;
          const definition = this.validateReviewedDefinition(item.reviewedData);

          if (
            dataInfusionDefinitionFingerprint(definition) !==
            item.candidateFingerprint
          ) {
            reject("candidate_fingerprint_mismatch");
          }
          if (
            dataInfusionStudioIdentity(definition) !== item.studioIdentityKey
          ) {
            reject("candidate_identity_mismatch");
          }

          const receiptItem =
            item.operation === "add"
              ? this.applyAdd(item, definition)
              : this.applyEnrichment(item, definition);
          receiptItems.push(receiptItem);

          if (this.failurePoint === "after-first-item" && index === 0) {
            throw new Error("injected late failure");
          }
        }

        const revisionAfter = this.revision();
        if (revisionAfter === revisionBefore) {
          reject("target_validation_failed");
        }

        const receipt: DataInfusionReceipt = {
          contractVersion: DATA_INFUSION_CONTRACT_VERSION,
          adapterId: DATA_INFUSION_ADAPTER_ID,
          adapterVersion: DATA_INFUSION_ADAPTER_VERSION,
          targetApp: DATA_INFUSION_TARGET_APP,
          profileId: DATA_INFUSION_PROFILE_ID,
          profileVersion: DATA_INFUSION_PROFILE_VERSION,
          receiptId: randomUUID(),
          requestId: request.requestId,
          requestFingerprint,
          previewDigest: request.previewDigest,
          targetRevisionBefore: revisionBefore,
          targetRevisionAfter: revisionAfter,
          appliedAt: new Date().toISOString(),
          items: receiptItems.sort((left, right) =>
            compareOrdinal(left.candidateId, right.candidateId),
          ),
        };

        if (
          !dataInfusionReceiptSchema.safeParse(receipt).success ||
          !validateDataInfusionReceiptForRequest(
            receipt,
            request,
            this.capabilities,
          )
        ) {
          reject("receipt_invalid");
        }
        if (this.failurePoint === "before-receipt") {
          throw new Error("injected receipt failure");
        }

        this.repository.insertReceipt(receipt, requestFingerprint);
        return receipt;
      });

      return { ok: true, value: receipt };
    } catch (error) {
      if (error instanceof AdapterRejection) {
        return dataInfusionFailure(error.code);
      }
      return dataInfusionFailure("apply_atomicity_failed");
    }
  }

  public receipt(receiptId: string): DataInfusionResult<DataInfusionReceipt> {
    if (!receiptId || receiptId.length > 128) {
      return dataInfusionFailure("request_invalid");
    }
    const row = this.repository.getReceipt(receiptId);
    if (!row) return dataInfusionFailure("receipt_not_found");
    const receipt = receiptFromRow(row);
    if (!receipt) return dataInfusionFailure("receipt_invalid");
    return { ok: true, value: receipt };
  }

  private currentManifestItems(): readonly DataInfusionManifestItem[] {
    return this.repository
      .listMappedTargets(
        DATA_INFUSION_PROFILE_ID,
        DATA_INFUSION_PROFILE_VERSION,
      )
      .map(manifestItem)
      .sort((left, right) =>
        compareOrdinal(left.targetRecordId, right.targetRecordId),
      );
  }

  private bindingFailure(
    request: Pick<
      DataInfusionManifestRequest | DataInfusionApplyRequest,
      | "contractVersion"
      | "adapterId"
      | "adapterVersion"
      | "targetApp"
      | "profileId"
      | "profileVersion"
    >,
  ): DataInfusionErrorCode | null {
    if (
      request.contractVersion !== DATA_INFUSION_CONTRACT_VERSION ||
      request.adapterId !== DATA_INFUSION_ADAPTER_ID ||
      request.adapterVersion !== DATA_INFUSION_ADAPTER_VERSION ||
      request.targetApp !== DATA_INFUSION_TARGET_APP
    ) {
      return "adapter_mismatch";
    }
    if (
      request.profileId !== DATA_INFUSION_PROFILE_ID ||
      request.profileVersion !== DATA_INFUSION_PROFILE_VERSION
    ) {
      return "profile_unsupported";
    }
    return null;
  }

  private validateReviewedDefinition(input: unknown): DataInfusionDefinition {
    try {
      return canonicalizeDataInfusionDefinition(input);
    } catch {
      reject("target_validation_failed");
    }
  }

  private resolveReplay(
    request: DataInfusionApplyRequest,
    requestFingerprint: string,
  ): DataInfusionReceipt | null {
    const byRequest = this.repository.getReceiptByRequestId(request.requestId);
    const byDigest = this.repository.getReceiptByPreviewDigest(
      request.previewDigest,
    );
    if (!byRequest && !byDigest) return null;
    if (
      !byRequest ||
      !byDigest ||
      byRequest.receiptId !== byDigest.receiptId ||
      byRequest.requestFingerprint !== requestFingerprint ||
      byRequest.requestId !== request.requestId ||
      byRequest.previewDigest !== request.previewDigest
    ) {
      reject("replay_mismatch");
    }
    const receipt = receiptFromRow(byRequest);
    if (
      !receipt ||
      !validateDataInfusionReceiptForRequest(
        receipt,
        request,
        this.capabilities,
      )
    ) {
      reject("receipt_invalid");
    }
    return receipt;
  }

  private applyAdd(
    item: DataInfusionApplyRequest["items"][number],
    definition: DataInfusionDefinition,
  ): DataInfusionReceipt["items"][number] {
    if (
      this.repository.getMappedTarget(
        DATA_INFUSION_PROFILE_ID,
        DATA_INFUSION_PROFILE_VERSION,
        item.studioIdentityKey,
      )
    ) {
      reject("target_identity_exists");
    }
    if (this.repository.promptIdForSlug(definition.slug)) {
      reject("target_identity_exists");
    }

    const promptId = randomUUID();
    const versionId = randomUUID();
    const timestamp = new Date().toISOString();
    const semanticVersion =
      definition.semanticVersion ?? DEFAULT_SEMANTIC_VERSION;

    this.repository.insertPrompt({
      promptId,
      versionId,
      definition,
      semanticVersion,
      timestamp,
    });
    this.repository.insertMapping({
      profileId: DATA_INFUSION_PROFILE_ID,
      profileVersion: DATA_INFUSION_PROFILE_VERSION,
      studioIdentityKey: item.studioIdentityKey,
      namespace: definition.namespace,
      slug: definition.slug,
      promptId,
      semanticVersionExplicit: definition.semanticVersion !== undefined,
      timestamp,
    });

    const target = this.repository.getMappedTarget(
      DATA_INFUSION_PROFILE_ID,
      DATA_INFUSION_PROFILE_VERSION,
      item.studioIdentityKey,
    );
    if (!target) throw new Error("inserted mapping is unavailable");
    const fingerprint = dataInfusionDefinitionFingerprint(
      definitionFromTarget(target),
    );
    if (fingerprint !== item.candidateFingerprint) {
      reject("target_validation_failed");
    }

    return {
      candidateId: item.candidateId,
      studioIdentityKey: item.studioIdentityKey,
      candidateFingerprint: item.candidateFingerprint,
      targetRecordId: promptId,
      targetVersionTokenBefore: null,
      targetVersionToken: targetVersionToken(target),
      targetFingerprint: fingerprint,
      operation: "add",
      verificationBefore: null,
      verificationAfter: "unverified",
      verificationAction: item.verificationAction ?? { kind: "none" },
    };
  }

  private applyEnrichment(
    item: DataInfusionApplyRequest["items"][number],
    definition: DataInfusionDefinition,
  ): DataInfusionReceipt["items"][number] {
    if (!item.targetRecordId || !item.expectedTargetVersionToken) {
      reject("request_invalid");
    }
    const target = this.repository.getMappedTargetByPromptId(
      DATA_INFUSION_PROFILE_ID,
      DATA_INFUSION_PROFILE_VERSION,
      item.targetRecordId,
    );
    if (!target) {
      reject("target_record_missing");
    }
    if (target.studioIdentityKey !== item.studioIdentityKey) {
      reject("candidate_identity_mismatch");
    }

    const tokenBefore = targetVersionToken(target);
    if (tokenBefore !== item.expectedTargetVersionToken) {
      reject("target_version_stale");
    }

    let current: DataInfusionDefinition;
    try {
      current = definitionFromTarget(target);
    } catch {
      reject("target_validation_failed");
    }
    if (
      definition.namespace !== current.namespace ||
      definition.slug !== current.slug ||
      definition.title !== current.title ||
      definition.body !== current.body
    ) {
      reject("target_validation_failed");
    }

    let changed = false;
    const timestamp = new Date().toISOString();

    if (current.category !== undefined) {
      if (definition.category !== current.category) {
        reject("target_validation_failed");
      }
    } else if (definition.category !== undefined) {
      this.repository.updateCategory(
        target.promptId,
        definition.category,
        timestamp,
      );
      changed = true;
    }

    if (current.semanticVersion !== undefined) {
      if (definition.semanticVersion !== current.semanticVersion) {
        reject("target_validation_failed");
      }
    } else if (definition.semanticVersion !== undefined) {
      if (definition.semanticVersion !== target.semanticVersion) {
        if (
          compareSemver(definition.semanticVersion, target.semanticVersion) <= 0 ||
          this.repository
            .semanticVersions(target.promptId)
            .includes(definition.semanticVersion)
        ) {
          reject("target_validation_failed");
        }
        this.repository.insertVersion({
          promptId: target.promptId,
          versionId: randomUUID(),
          semanticVersion: definition.semanticVersion,
          body: target.body,
          timestamp,
        });
      }
      this.repository.markSemanticVersionExplicit(
        DATA_INFUSION_PROFILE_ID,
        DATA_INFUSION_PROFILE_VERSION,
        item.studioIdentityKey,
        timestamp,
      );
      changed = true;
    }

    if (!changed) reject("target_validation_failed");

    const after = this.repository.getMappedTarget(
      DATA_INFUSION_PROFILE_ID,
      DATA_INFUSION_PROFILE_VERSION,
      item.studioIdentityKey,
    );
    if (!after) throw new Error("enriched target is unavailable");
    const fingerprint = dataInfusionDefinitionFingerprint(
      definitionFromTarget(after),
    );
    if (fingerprint !== item.candidateFingerprint) {
      reject("target_validation_failed");
    }
    const tokenAfter = targetVersionToken(after);
    if (tokenAfter === tokenBefore) {
      reject("target_validation_failed");
    }

    return {
      candidateId: item.candidateId,
      studioIdentityKey: item.studioIdentityKey,
      candidateFingerprint: item.candidateFingerprint,
      targetRecordId: target.promptId,
      targetVersionTokenBefore: tokenBefore,
      targetVersionToken: tokenAfter,
      targetFingerprint: fingerprint,
      operation: "enrich_missing_fields",
      verificationBefore: "unverified",
      verificationAfter: "unverified",
      verificationAction: item.verificationAction ?? { kind: "none" },
    };
  }
}
