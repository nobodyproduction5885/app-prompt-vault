import { z } from "zod";
import { sha256 } from "./recovery.js";

export const DATA_INFUSION_CONTRACT_VERSION = "1.0" as const;
export const DATA_INFUSION_ADAPTER_ID = "prompt-vault-data-infusion" as const;
export const DATA_INFUSION_ADAPTER_VERSION = "0.1.0" as const;
export const DATA_INFUSION_TARGET_APP = "app-prompt-vault" as const;
export const DATA_INFUSION_PROFILE_ID = "prompt-vault-prompt" as const;
export const DATA_INFUSION_PROFILE_VERSION = "1.0" as const;

export const DATA_INFUSION_LIMITS = Object.freeze({
  pageItems: 100,
  applyItems: 100,
  requestBytes: 1_000_000,
  depth: 32,
  nodes: 100_000,
  bodyChars: 100 * 1024,
});

export const DATA_INFUSION_ERROR_CODES = [
  "request_invalid",
  "limits_exceeded",
  "adapter_mismatch",
  "profile_unsupported",
  "operation_unsupported",
  "manifest_cursor_invalid",
  "target_revision_stale",
  "target_record_missing",
  "target_version_stale",
  "target_identity_exists",
  "candidate_identity_mismatch",
  "candidate_fingerprint_mismatch",
  "target_validation_failed",
  "verification_action_unsupported",
  "verification_policy_rejected",
  "replay_mismatch",
  "apply_atomicity_failed",
  "receipt_invalid",
  "receipt_not_found",
] as const;

export type DataInfusionErrorCode =
  (typeof DATA_INFUSION_ERROR_CODES)[number];
export type DataInfusionOperation = "add" | "enrich_missing_fields";
export type DataInfusionVerification =
  | "unverified"
  | "reviewed"
  | "source-backed"
  | "official";

const tokenSchema = z.string().min(1).max(128);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const rfc3339Schema = z
  .string()
  .max(40)
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  )
  .refine((value) => !Number.isNaN(Date.parse(value)));
const uriSchema = z
  .string()
  .max(2000)
  .refine((value) => {
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  });
const identitySchema = z.string().min(1).max(512);
const semverSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);

const evidenceSchema = z
  .object({
    id: z.string().max(200).optional(),
    title: z.string().max(500).optional(),
    provider: z.string().max(300).optional(),
    url: uriSchema.optional(),
    sourceRecordId: z.string().max(300).optional(),
    publishedAt: rfc3339Schema.optional(),
    retrievedAt: rfc3339Schema.optional(),
    effectiveFrom: rfc3339Schema.optional(),
    effectiveTo: rfc3339Schema.optional(),
    note: z.string().max(2000).optional(),
  })
  .strict();

const sourceSchema = z
  .object({
    kind: z.enum([
      "llm",
      "official-dataset",
      "curated",
      "manual",
      "migration",
      "unknown",
    ]),
    generator: z.string().max(200).optional(),
    generatedAt: rfc3339Schema.optional(),
    verification: z
      .enum(["unverified", "reviewed", "source-backed", "official"])
      .optional(),
    promptDigest: z.string().max(200).optional(),
    sourceName: z.string().max(300).optional(),
    sourceUrl: uriSchema.optional(),
    sourceVintage: z.string().max(120).optional(),
  })
  .strict();

export const dataInfusionDefinitionSchema = z
  .object({
    namespace: z.string().min(1).max(160),
    slug: z
      .string()
      .min(3)
      .max(160)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    title: z.string().min(3).max(2000),
    body: z.string().min(1).max(DATA_INFUSION_LIMITS.bodyChars),
    category: z.string().min(1).max(100).optional(),
    semanticVersion: semverSchema.optional(),
  })
  .strict();

const verificationActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z
    .object({
      kind: z.literal("request_promotion"),
      requestedLevel: z.enum(["reviewed", "source-backed", "official"]),
      reason: z.string().min(1).max(500),
    })
    .strict(),
]);

const bindingSchema = {
  contractVersion: z.string().min(1).max(40),
  adapterId: z.string().min(1).max(128),
  adapterVersion: z.string().min(1).max(40),
  targetApp: z.string().min(1).max(240),
};

const profileBindingSchema = {
  profileId: z.string().min(1).max(80),
  profileVersion: z.string().min(1).max(40),
};

export const dataInfusionManifestRequestSchema = z
  .object({
    ...bindingSchema,
    ...profileBindingSchema,
    limit: z.number().int().min(1).max(100),
    cursor: z.string().min(1).max(128).optional(),
  })
  .strict();

const reviewedItemBase = z
  .object({
    candidateId: tokenSchema,
    studioIdentityKey: identitySchema,
    candidateFingerprint: digestSchema,
    reviewedData: z.record(z.string(), z.unknown()),
    reviewedEvidence: z.array(evidenceSchema).max(200),
    operation: z.enum(["add", "enrich_missing_fields"]),
    targetRecordId: tokenSchema.optional(),
    expectedTargetVersionToken: tokenSchema.optional(),
    verificationAction: verificationActionSchema.optional(),
  })
  .strict();

export const dataInfusionReviewedItemSchema = reviewedItemBase.superRefine(
  (value, ctx) => {
    if (
      value.operation === "add" &&
      (value.targetRecordId !== undefined ||
        value.expectedTargetVersionToken !== undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["operation"],
        message: "Add cannot bind an existing target",
      });
    }
    if (
      value.operation === "enrich_missing_fields" &&
      (value.targetRecordId === undefined ||
        value.expectedTargetVersionToken === undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["operation"],
        message: "Enrichment requires exact target identity and version",
      });
    }
  },
);

export const dataInfusionApplyRequestSchema = z
  .object({
    ...bindingSchema,
    ...profileBindingSchema,
    requestId: tokenSchema,
    previewDigest: digestSchema,
    expectedTargetRevision: tokenSchema,
    source: sourceSchema,
    items: z.array(dataInfusionReviewedItemSchema).min(1).max(100),
  })
  .strict();

const receiptItemSchema = z
  .object({
    candidateId: tokenSchema,
    studioIdentityKey: identitySchema,
    candidateFingerprint: digestSchema,
    targetRecordId: tokenSchema,
    targetVersionTokenBefore: tokenSchema.nullable(),
    targetVersionToken: tokenSchema,
    targetFingerprint: digestSchema,
    operation: z.enum(["add", "enrich_missing_fields"]),
    verificationBefore: z
      .enum(["unverified", "reviewed", "source-backed", "official"])
      .nullable(),
    verificationAfter: z.enum([
      "unverified",
      "reviewed",
      "source-backed",
      "official",
    ]),
    verificationAction: verificationActionSchema,
  })
  .strict();

export const dataInfusionReceiptSchema = z
  .object({
    contractVersion: z.literal(DATA_INFUSION_CONTRACT_VERSION),
    adapterId: z.literal(DATA_INFUSION_ADAPTER_ID),
    adapterVersion: z.literal(DATA_INFUSION_ADAPTER_VERSION),
    targetApp: z.literal(DATA_INFUSION_TARGET_APP),
    profileId: z.literal(DATA_INFUSION_PROFILE_ID),
    profileVersion: z.literal(DATA_INFUSION_PROFILE_VERSION),
    receiptId: tokenSchema,
    requestId: tokenSchema,
    requestFingerprint: digestSchema,
    previewDigest: digestSchema,
    targetRevisionBefore: tokenSchema,
    targetRevisionAfter: tokenSchema,
    appliedAt: rfc3339Schema,
    items: z.array(receiptItemSchema).min(1).max(100),
  })
  .strict()
  .superRefine((receipt, ctx) => {
    if (receipt.targetRevisionAfter === receipt.targetRevisionBefore) {
      ctx.addIssue({
        code: "custom",
        path: ["targetRevisionAfter"],
        message: "Accepted receipt must advance target revision",
      });
    }

    const candidates = new Set<string>();
    const identities = new Set<string>();
    const targets = new Set<string>();
    for (let index = 0; index < receipt.items.length; index += 1) {
      const item = receipt.items[index]!;
      if (
        candidates.has(item.candidateId) ||
        identities.has(item.studioIdentityKey) ||
        targets.has(item.targetRecordId)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index],
          message: "Receipt item identities must be unique",
        });
      }
      candidates.add(item.candidateId);
      identities.add(item.studioIdentityKey);
      targets.add(item.targetRecordId);

      if (item.verificationAction.kind !== "none") {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "verificationAction"],
          message: "Verification promotion is unsupported by this adapter",
        });
      }
      if (
        item.verificationAfter !==
        (item.verificationBefore ?? "unverified")
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "verificationAfter"],
          message: "Receipt verification state is inconsistent",
        });
      }

      if (item.operation === "add") {
        if (
          item.targetVersionTokenBefore !== null ||
          item.verificationBefore !== null ||
          item.targetFingerprint !== item.candidateFingerprint
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["items", index],
            message: "Add receipt semantics are inconsistent",
          });
        }
      } else if (
        item.targetVersionTokenBefore === null ||
        item.verificationBefore === null ||
        item.targetVersionToken === item.targetVersionTokenBefore
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index],
          message: "Enrichment receipt semantics are inconsistent",
        });
      }
    }
  });

export type DataInfusionDefinition = z.infer<
  typeof dataInfusionDefinitionSchema
>;
export type DataInfusionManifestRequest = z.infer<
  typeof dataInfusionManifestRequestSchema
>;
export type DataInfusionReviewedItem = z.infer<
  typeof dataInfusionReviewedItemSchema
>;
export type DataInfusionApplyRequest = z.infer<
  typeof dataInfusionApplyRequestSchema
>;
export type DataInfusionReceipt = z.infer<typeof dataInfusionReceiptSchema>;
export type DataInfusionVerificationAction = z.infer<
  typeof verificationActionSchema
>;

export interface DataInfusionCapabilities {
  readonly contractVersion: typeof DATA_INFUSION_CONTRACT_VERSION;
  readonly adapterId: typeof DATA_INFUSION_ADAPTER_ID;
  readonly adapterVersion: typeof DATA_INFUSION_ADAPTER_VERSION;
  readonly targetApp: typeof DATA_INFUSION_TARGET_APP;
  readonly supportedProfiles: readonly [
    {
      readonly profileId: typeof DATA_INFUSION_PROFILE_ID;
      readonly profileVersion: typeof DATA_INFUSION_PROFILE_VERSION;
    },
  ];
  readonly supportedOperations: readonly [
    "add",
    "enrich_missing_fields",
  ];
  readonly maxManifestPageSize: number;
  readonly maxApplyItems: number;
  readonly maxRequestBytes: number;
  readonly undoSupported: false;
  readonly verificationPromotionSupported: false;
}

export interface DataInfusionManifestItem {
  readonly targetRecordId: string;
  readonly studioIdentityKey: string;
  readonly fingerprint: string;
  readonly verification: "unverified";
  readonly targetVersionToken: string;
  readonly targetIdentity: {
    readonly scheme: "slug";
    readonly value: string;
  };
}

export interface DataInfusionManifestPage {
  readonly contractVersion: typeof DATA_INFUSION_CONTRACT_VERSION;
  readonly adapterId: typeof DATA_INFUSION_ADAPTER_ID;
  readonly adapterVersion: typeof DATA_INFUSION_ADAPTER_VERSION;
  readonly targetApp: typeof DATA_INFUSION_TARGET_APP;
  readonly profileId: typeof DATA_INFUSION_PROFILE_ID;
  readonly profileVersion: typeof DATA_INFUSION_PROFILE_VERSION;
  readonly targetRevision: string;
  readonly items: readonly DataInfusionManifestItem[];
  readonly nextCursor: string | null;
}

export interface DataInfusionFailure {
  readonly contractVersion: typeof DATA_INFUSION_CONTRACT_VERSION;
  readonly code: DataInfusionErrorCode;
  readonly message: string;
}

export type DataInfusionResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DataInfusionFailure };

export interface DataInfusionAuthorization {
  readonly confirmed: boolean;
  readonly actor?: {
    readonly userId?: string;
    readonly requestId?: string;
  };
}

export function dataInfusionFailure(
  code: DataInfusionErrorCode,
): { readonly ok: false; readonly error: DataInfusionFailure } {
  return {
    ok: false,
    error: {
      contractVersion: DATA_INFUSION_CONTRACT_VERSION,
      code,
      message: "The target adapter rejected the operation. No changes were made.",
    },
  };
}

export function stableDataInfusionJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableDataInfusionJson).join(",")}]`;
  }
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${stableDataInfusionJson(object[key])}`,
    )
    .join(",")}}`;
}

function normalizeWhitespace(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

function normalizeStoredString(value: string): string {
  const normalized = value.normalize("NFKC").replace(/\r\n?/g, "\n");
  return normalized.includes("\n") ? normalized : normalizeWhitespace(normalized);
}

export function canonicalizeDataInfusionDefinition(
  input: unknown,
): DataInfusionDefinition {
  const parsed = dataInfusionDefinitionSchema.parse(input);
  const canonical: Record<string, string> = {
    namespace: normalizeStoredString(parsed.namespace),
    slug: normalizeStoredString(parsed.slug),
    title: normalizeStoredString(parsed.title),
    body: normalizeStoredString(parsed.body),
  };
  if (parsed.category !== undefined) {
    canonical.category = normalizeStoredString(parsed.category);
  }
  if (parsed.semanticVersion !== undefined) {
    canonical.semanticVersion = normalizeStoredString(parsed.semanticVersion);
  }
  return dataInfusionDefinitionSchema.parse(canonical);
}

function normalizeIdentityValue(value: string): string {
  return normalizeWhitespace(value)
    .toLowerCase()
    .replace(/[“”‘’]/g, "'")
    .replace(/[^\p{L}\p{N}._:+-]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

export function dataInfusionStudioIdentity(
  definition: DataInfusionDefinition,
): string {
  return `${DATA_INFUSION_PROFILE_ID}::${normalizeIdentityValue(
    definition.namespace,
  )}::${normalizeIdentityValue(definition.slug)}`;
}

export function dataInfusionDefinitionFingerprint(
  definition: DataInfusionDefinition,
): string {
  return sha256(
    stableDataInfusionJson(canonicalizeDataInfusionDefinition(definition)),
  );
}

export function snapshotDataInfusionInput(
  input: unknown,
  maxBytes: number = DATA_INFUSION_LIMITS.requestBytes,
): unknown {
  let nodes = 0;
  let bytes = 0;
  const encoder = new TextEncoder();

  const visit = (value: unknown, depth: number): void => {
    nodes += 1;
    if (
      nodes > DATA_INFUSION_LIMITS.nodes ||
      depth > DATA_INFUSION_LIMITS.depth
    ) {
      throw new Error("limits_exceeded");
    }
    if (typeof value === "string") {
      bytes += encoder.encode(value).length;
    } else if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("request_invalid");
    } else if (value !== null && typeof value === "object") {
      if (
        Object.prototype.toString.call(value) !== "[object Object]" &&
        !Array.isArray(value)
      ) {
        throw new Error("request_invalid");
      }
      for (const [key, descriptor] of Object.entries(
        Object.getOwnPropertyDescriptors(value),
      )) {
        if (Array.isArray(value) && key === "length") continue;
        if (
          descriptor.get ||
          descriptor.set ||
          descriptor.enumerable !== true
        ) {
          throw new Error("request_invalid");
        }
        bytes += encoder.encode(key).length;
        visit(descriptor.value, depth + 1);
      }
      if (Object.getOwnPropertySymbols(value).length > 0) {
        throw new Error("request_invalid");
      }
    } else if (value !== null && typeof value !== "boolean") {
      throw new Error("request_invalid");
    }

    if (bytes > maxBytes) throw new Error("limits_exceeded");
  };

  visit(input, 0);
  const serialized = JSON.stringify(input);
  if (encoder.encode(serialized).length > maxBytes) {
    throw new Error("limits_exceeded");
  }
  return JSON.parse(serialized);
}

const sensitiveFieldName =
  /(?:^|[_-])(password|passwd|passphrase|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|session|cookie|private[_-]?key|ssn|social[_-]?security|credit[_-]?card|card[_-]?number|cvv|pin)(?:$|[_-])/i;
const sensitiveValuePatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*\b/i,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}\b/,
] as const;
const personalValuePatterns = [
  /\b[A-Z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b\d{3}-\d{2}-\d{4}\b/,
  /\b(?:\d[ -]*?){13,19}\b/,
] as const;

function structuredSourceUrlPath(path: string): boolean {
  return (
    /^evidence\[\d+\]\.url$/i.test(path) ||
    /^source\.sourceUrl$/i.test(path)
  );
}

export function dataInfusionContainsSensitiveData(
  value: unknown,
  basePath = "data",
): boolean {
  let sensitive = false;

  const visit = (current: unknown, path: string): void => {
    if (sensitive) return;
    if (Array.isArray(current)) {
      current.forEach((item, index) => visit(item, `${path}[${index}]`));
      return;
    }
    if (
      current !== null &&
      typeof current === "object" &&
      Object.prototype.toString.call(current) === "[object Object]"
    ) {
      for (const [key, child] of Object.entries(
        current as Record<string, unknown>,
      )) {
        if (sensitiveFieldName.test(key)) {
          sensitive = true;
          return;
        }
        visit(child, `${path}.${key}`);
      }
      return;
    }
    if (typeof current !== "string") return;

    const stripped = current.replace(/\{\{[^}]+\}\}/g, "");
    if (sensitiveValuePatterns.some((pattern) => pattern.test(stripped))) {
      sensitive = true;
      return;
    }
    if (
      !structuredSourceUrlPath(path) &&
      personalValuePatterns.some((pattern) => pattern.test(stripped))
    ) {
      sensitive = true;
    }
  };

  visit(value, basePath);
  return sensitive;
}

export function canonicalizeDataInfusionRequest(
  request: DataInfusionApplyRequest,
): DataInfusionApplyRequest {
  return {
    ...request,
    items: [...request.items]
      .map((item) => ({
        ...item,
        verificationAction: item.verificationAction ?? {
          kind: "none" as const,
        },
      }))
      .sort((left, right) =>
        left.candidateId < right.candidateId
          ? -1
          : left.candidateId > right.candidateId
            ? 1
            : 0,
      ),
  };
}

export function dataInfusionRequestFingerprint(
  request: DataInfusionApplyRequest,
): string {
  return sha256(
    stableDataInfusionJson(canonicalizeDataInfusionRequest(request)),
  );
}

export function parseDataInfusionReceipt(
  value: unknown,
): DataInfusionReceipt | null {
  const parsed = dataInfusionReceiptSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function validateDataInfusionReceiptForRequest(
  receiptInput: unknown,
  requestInput: unknown,
  capabilities: DataInfusionCapabilities,
): boolean {
  const receiptParsed = dataInfusionReceiptSchema.safeParse(receiptInput);
  const requestParsed = dataInfusionApplyRequestSchema.safeParse(requestInput);
  if (!receiptParsed.success || !requestParsed.success) return false;

  const receipt = receiptParsed.data;
  const request = requestParsed.data;
  if (
    receipt.contractVersion !== capabilities.contractVersion ||
    receipt.adapterId !== capabilities.adapterId ||
    receipt.adapterVersion !== capabilities.adapterVersion ||
    receipt.targetApp !== capabilities.targetApp ||
    request.contractVersion !== capabilities.contractVersion ||
    request.adapterId !== capabilities.adapterId ||
    request.adapterVersion !== capabilities.adapterVersion ||
    request.targetApp !== capabilities.targetApp ||
    receipt.profileId !== request.profileId ||
    receipt.profileVersion !== request.profileVersion ||
    !capabilities.supportedProfiles.some(
      (profile) =>
        profile.profileId === request.profileId &&
        profile.profileVersion === request.profileVersion,
    ) ||
    receipt.requestId !== request.requestId ||
    receipt.previewDigest !== request.previewDigest ||
    receipt.targetRevisionBefore !== request.expectedTargetRevision ||
    receipt.targetRevisionAfter === receipt.targetRevisionBefore ||
    receipt.items.length !== request.items.length ||
    receipt.items.length > capabilities.maxApplyItems ||
    receipt.requestFingerprint !== dataInfusionRequestFingerprint(request)
  ) {
    return false;
  }

  const selectedByCandidate = new Map(
    request.items.map((item) => [item.candidateId, item] as const),
  );
  if (selectedByCandidate.size !== request.items.length) return false;

  const candidates = new Set<string>();
  const identities = new Set<string>();
  const targets = new Set<string>();

  for (const receiptItem of receipt.items) {
    const selected = selectedByCandidate.get(receiptItem.candidateId);
    if (
      !selected ||
      candidates.has(receiptItem.candidateId) ||
      identities.has(receiptItem.studioIdentityKey) ||
      targets.has(receiptItem.targetRecordId) ||
      receiptItem.studioIdentityKey !== selected.studioIdentityKey ||
      receiptItem.candidateFingerprint !== selected.candidateFingerprint ||
      receiptItem.operation !== selected.operation ||
      !capabilities.supportedOperations.includes(receiptItem.operation) ||
      stableDataInfusionJson(receiptItem.verificationAction) !==
        stableDataInfusionJson(
          selected.verificationAction ?? { kind: "none" },
        )
    ) {
      return false;
    }

    if (selected.operation === "add") {
      if (
        receiptItem.targetVersionTokenBefore !== null ||
        receiptItem.verificationBefore !== null ||
        receiptItem.targetFingerprint !== selected.candidateFingerprint
      ) {
        return false;
      }
    } else if (
      receiptItem.targetRecordId !== selected.targetRecordId ||
      receiptItem.targetVersionTokenBefore !==
        selected.expectedTargetVersionToken ||
      receiptItem.targetVersionToken === receiptItem.targetVersionTokenBefore ||
      receiptItem.verificationBefore === null
    ) {
      return false;
    }

    if (receiptItem.verificationAction.kind === "none") {
      if (
        receiptItem.verificationAfter !==
        (receiptItem.verificationBefore ?? "unverified")
      ) {
        return false;
      }
    } else {
      if (
        !capabilities.verificationPromotionSupported ||
        receiptItem.verificationAfter !==
          receiptItem.verificationAction.requestedLevel
      ) {
        return false;
      }
    }

    candidates.add(receiptItem.candidateId);
    identities.add(receiptItem.studioIdentityKey);
    targets.add(receiptItem.targetRecordId);
  }

  return true;
}
