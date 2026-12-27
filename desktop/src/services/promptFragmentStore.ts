import { z } from "zod";
import {
  isPromptFragmentSuggestible, promptFragmentDigest, promptFragmentSchema,
  hasValidFragmentSlots, resolveFragmentSlots,
} from "../../../src/domain/promptFragments";
import type { PromptFragment, PromptFragmentMatch } from "../../../src/domain/promptFragments";
import { PROMPT_FRAGMENT_STARTER_CORPUS } from "../../../src/domain/promptFragmentCorpus";
import { ORG_RULE_PILOT_PIN, preparePinnedOrgRule } from "../../../src/domain/orgStandardImport";
import type { OrgRuleImportPin } from "../../../src/domain/orgStandardImport";
import { sha256 } from "../../../src/domain/recovery";

export const FRAGMENT_STORAGE_KEY = "prompt-vault:autocomplete:v1";
const MAX_SERIALIZED_CHARACTERS = 2_000_000;
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const recordSchema = z.object({ fragment: promptFragmentSchema, digest: digestSchema }).strict();
const acceptanceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("full") }).strict(),
  z.object({ kind: z.literal("partial"), start: z.number().int().min(0), end: z.number().int().positive(), textDigest: digestSchema }).strict(),
  z.object({ kind: z.literal("resolved-slots"), textDigest: digestSchema, textLength: z.number().int().min(1).max(50_000), slotNames: z.array(z.string()).min(1).max(32) }).strict(),
]);
const receiptSchema = z.object({
  id: z.uuid(), sessionId: z.uuid(), fragmentId: z.string().max(128),
  version: z.string().max(64), digest: digestSchema,
  acceptedAt: z.iso.datetime(), status: z.enum(["accepted", "undone"]),
  promptId: z.string().min(1).max(200).optional(),
  promptVersionId: z.string().min(1).max(200).optional(),
  acceptance: acceptanceSchema.optional(),
}).strict();
const storeSchema = z.object({
  schema: z.literal("prompt-vault-autocomplete/1"),
  enabled: z.boolean(), records: z.array(recordSchema).max(64),
  disabledVersions: z.array(z.string().max(194)).max(64),
  receipts: z.array(receiptSchema).max(1000),
  revision: z.uuid().optional(),
}).strict();

export type FragmentStore = z.infer<typeof storeSchema>;
export type FragmentReceipt = z.infer<typeof receiptSchema>;
export type FragmentAcceptance = z.infer<typeof acceptanceSchema>;
export type FragmentInsertion = { kind: "full" } | { kind: "partial"; start: number; end: number } | { kind: "resolved-slots"; values: Record<string, string> };
type StoragePort = Pick<Storage, "getItem" | "setItem">;
const versionKey = (fragment: Pick<PromptFragment, "id" | "version">): string => `${fragment.id}@${fragment.version}`;

function emptyStore(): FragmentStore {
  return { schema: "prompt-vault-autocomplete/1", enabled: false, records: [], disabledVersions: [], receipts: [] };
}

function validate(value: unknown): FragmentStore {
  const store = storeSchema.parse(value);
  const versions = new Map<string, string>();
  for (const record of store.records) {
    const key = versionKey(record.fragment);
    if (versions.has(key) || record.digest !== promptFragmentDigest(record.fragment)) {
      throw new Error("Fragment storage has a conflicting version or digest.");
    }
    versions.set(key, record.digest);
  }
  if (new Set(store.disabledVersions).size !== store.disabledVersions.length || store.disabledVersions.some((key) => !versions.has(key))) {
    throw new Error("Fragment storage has an unknown disabled version.");
  }
  const receiptIds = new Set<string>();
  for (const receipt of store.receipts) {
    if (receiptIds.has(receipt.id) || versions.get(`${receipt.fragmentId}@${receipt.version}`) !== receipt.digest) {
      throw new Error("Fragment storage has invalid acceptance provenance.");
    }
    receiptIds.add(receipt.id);
    const fragment = store.records.find((record) => record.digest === receipt.digest)!.fragment;
    const acceptance = receipt.acceptance;
    if (acceptance?.kind === "partial") {
      if (fragment.slots.length || acceptance.start >= acceptance.end || acceptance.end > fragment.body.length ||
        sha256(fragment.body.slice(acceptance.start, acceptance.end)) !== acceptance.textDigest) {
        throw new Error("Fragment storage has invalid partial acceptance provenance.");
      }
    } else if (acceptance?.kind === "resolved-slots") {
      if (!hasValidFragmentSlots(fragment) || JSON.stringify(acceptance.slotNames) !== JSON.stringify(fragment.slots.map((slot) => slot.name))) {
        throw new Error("Fragment storage has invalid slot acceptance provenance.");
      }
    } else if (fragment.slots.length) {
      throw new Error("A template cannot have a full-body acceptance receipt.");
    }
  }
  return store;
}

/** Separate app-profile storage. No prompt database, HTTP/Tauri calls or polling. */
export class PromptFragmentStore {
  constructor(
    private readonly storage: StoragePort,
    private readonly expected?: FragmentStore,
    private readonly orgImportPin: OrgRuleImportPin = ORG_RULE_PILOT_PIN,
  ) {}

  read(): FragmentStore {
    const raw = this.storage.getItem(FRAGMENT_STORAGE_KEY);
    if (raw === null) return emptyStore();
    if (raw.length > MAX_SERIALIZED_CHARACTERS) throw new Error("Fragment storage exceeds its size limit.");
    return validate(JSON.parse(raw));
  }

  private write(store: FragmentStore): FragmentStore {
    if (this.expected && JSON.stringify(this.read()) !== JSON.stringify(this.expected)) {
      throw new Error("Fragment state changed. Reload autocomplete before trying again.");
    }
    const checked = validate({ ...store, revision: crypto.randomUUID() });
    const raw = JSON.stringify(checked);
    if (raw.length > MAX_SERIALIZED_CHARACTERS) throw new Error("Fragment storage is full.");
    // setItem is atomic for this document; quota errors preserve the previous value.
    this.storage.setItem(FRAGMENT_STORAGE_KEY, raw);
    return checked;
  }

  setEnabled(enabled: boolean): FragmentStore {
    const store = this.read();
    // The first explicit opt-in installs exactly this bundled snapshot.
    if (enabled && this.storage.getItem(FRAGMENT_STORAGE_KEY) === null) {
      store.records = PROMPT_FRAGMENT_STARTER_CORPUS.map((fragment) => ({ fragment, digest: promptFragmentDigest(fragment) }));
    }
    return this.write({ ...store, enabled });
  }

  install(candidates: readonly unknown[]): FragmentStore {
    const store = this.read();
    for (const candidate of candidates) {
      const fragment = promptFragmentSchema.parse(candidate);
      if (fragment.provenance.kind === "organization-standard-pinned") {
        throw new Error("Pinned organization rules must be imported from the reviewed exact-byte bundle.");
      }
      const digest = promptFragmentDigest(fragment);
      const existing = store.records.find((record) => versionKey(record.fragment) === versionKey(fragment));
      if (existing && existing.digest !== digest) throw new Error("An existing fragment version is immutable; author a new version.");
      if (!existing) store.records.push({ fragment, digest });
    }
    return this.write(store);
  }

  /** One explicit, exact-file pilot; no network, schema migrations or automatic acceptance. */
  importAcceptedOrgRule(rawBundle: string): FragmentStore {
    // Validate the trusted producer file BEFORE accessing mutable local storage.
    const fragment = preparePinnedOrgRule(rawBundle, this.orgImportPin);
    const store = this.read();
    if (!store.enabled) throw new Error("Enable local fragment autocomplete before importing a pinned rule.");
    const digest = promptFragmentDigest(fragment);
    const matching = store.records.filter((record) => record.fragment.id === fragment.id);
    if (matching.length) {
      if (matching.length === 1 && versionKey(matching[0].fragment) === versionKey(fragment) &&
          matching[0].digest === digest) return store; // Idempotent; no storage write or new receipt.
      throw new Error("A different projection of this rule exists; do not overwrite its source identity.");
    }
    return this.write({ ...store, records: [...store.records, { fragment, digest }] });
  }

  author(candidate: unknown, source?: { id: string; version: string; digest: string }): FragmentStore {
    const fragment = promptFragmentSchema.parse(candidate);
    const store = this.read();
    if (fragment.provenance.kind !== "local" || !hasValidFragmentSlots(fragment)) {
      throw new Error("Author local fragments with matching slot declarations and markers.");
    }
    if (store.records.some((record) => versionKey(record.fragment) === versionKey(fragment))) {
      throw new Error("That exact version already exists. Choose a new version.");
    }
    const family = store.records.filter((record) => record.fragment.id === fragment.id);
    if (source) {
      if (source.id !== fragment.id || !family.some((record) => record.fragment.version === source.version && record.digest === source.digest && record.fragment.provenance.kind === "local")) {
        throw new Error("New versions require an exact local source version.");
      }
    } else if (family.length) {
      throw new Error("That ID already exists. Choose New version from the library.");
    }
    if (family.some((record) => record.fragment.provenance.kind !== "local")) throw new Error("External references cannot be authored locally.");
    return this.install([fragment]);
  }

  setVersionEnabled(id: string, version: string, enabled: boolean): FragmentStore {
    const store = this.read();
    const key = `${id}@${version}`;
    if (!store.records.some((record) => versionKey(record.fragment) === key)) throw new Error("Unknown fragment version.");
    store.disabledVersions = store.disabledVersions.filter((value) => value !== key);
    if (!enabled) store.disabledVersions.push(key);
    return this.write(store);
  }

  accept(match: PromptFragmentMatch, sessionId: string, promptId?: string, insertion: FragmentInsertion = { kind: "full" }): FragmentReceipt {
    const store = this.read();
    const record = store.records.find((entry) => versionKey(entry.fragment) === versionKey(match.fragment));
    if (!store.enabled || !record || record.digest !== match.digest || promptFragmentDigest(match.fragment) !== record.digest ||
      store.disabledVersions.includes(versionKey(record.fragment)) || !isPromptFragmentSuggestible(record.fragment)) {
      throw new Error("This fragment is no longer available. Type again to refresh the suggestion.");
    }
    let acceptance: FragmentAcceptance;
    if (insertion.kind === "resolved-slots") {
      if (!record.fragment.slots.length) throw new Error("This fragment has no slots.");
      const text = resolveFragmentSlots(record.fragment, insertion.values);
      acceptance = { kind: "resolved-slots", textDigest: sha256(text), textLength: text.length, slotNames: record.fragment.slots.map((slot) => slot.name) };
    } else if (insertion.kind === "partial") {
      acceptance = { ...insertion, textDigest: sha256(record.fragment.body.slice(insertion.start, insertion.end)) };
    } else {
      acceptance = { kind: "full" };
    }
    const receipt = receiptSchema.parse({
      id: crypto.randomUUID(), sessionId, fragmentId: record.fragment.id,
      version: record.fragment.version, digest: record.digest,
      acceptedAt: new Date().toISOString(), status: "accepted", promptId,
      acceptance,
    });
    store.receipts.push(receipt);
    this.write(store); // Record provenance before changing any editor text.
    return receipt;
  }

  setReceiptStatus(id: string, status: FragmentReceipt["status"]): void {
    const store = this.read();
    const receipt = store.receipts.find((entry) => entry.id === id);
    if (!receipt) throw new Error("Unknown acceptance receipt.");
    receipt.status = status;
    this.write(store);
  }

  transitionReceipts(sessionId: string, undo: readonly string[], redo: readonly string[]): void {
    const store = this.read();
    for (const [ids, before, after] of [[undo, "accepted", "undone"], [redo, "undone", "accepted"]] as const) {
      for (const id of ids) {
        const receipt = store.receipts.find((entry) => entry.id === id);
        if (!receipt || receipt.sessionId !== sessionId || receipt.status !== before) throw new Error("Acceptance history changed. Reload autocomplete before undo or redo.");
        receipt.status = after;
      }
    }
    this.write(store);
  }

  linkSession(sessionId: string, promptId: string, promptVersionId?: string): void {
    const store = this.read();
    const receipts = store.receipts.filter((receipt) => receipt.sessionId === sessionId && receipt.status === "accepted" && !receipt.promptVersionId);
    if (!receipts.length) return;
    for (const receipt of receipts) {
      receipt.promptId = promptId;
      receipt.promptVersionId = promptVersionId;
    }
    this.write(store);
  }
}

// Delay reading localStorage until the editor mounts; importing this module has no side effects.
export function localFragmentStore(expected?: FragmentStore): PromptFragmentStore {
  return new PromptFragmentStore(window.localStorage, expected);
}

export function suggestibleStoredFragments(store: FragmentStore): PromptFragment[] {
  return store.enabled ? store.records.filter((record) => !store.disabledVersions.includes(versionKey(record.fragment))).map((record) => record.fragment) : [];
}
