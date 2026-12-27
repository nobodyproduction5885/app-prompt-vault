import type {
  AddPromptVersionInput,
  CreatePromptInput,
  PromptSummary,
  PromptVersionSummary,
  UpdatePromptInput,
} from "../types/prompt";
import {
  buildBackupDocumentV2,
  buildRestorePlan,
  fingerprintRecoveryDocument,
  fingerprintLibrary,
  parseBackupText,
  planMatches,
  serializeBackupDocument,
  sha256,
  verifyBackupExport,
  versionIdentity,
  type BackupValidationResult,
  type BackupDocumentV2,
  type LegacyRecoveryPreview,
  type LegacySourceStatus,
  type RecoveryDocument,
  type RecoveryLibraryPrompt,
  type RestorePlan,
  type RestorePolicy,
  type RestoreResult,
  type StorageStatus,
} from "../../../src/domain/recovery";
import { invokeOrThrow, isTauriAvailable } from "../lib/tauri";
import { httpFetch } from "../../../src/lib/platform-connectors";
import type {
  PromptVersionSummary as Version,
  PromptSummary as Summary,
} from "../types/prompt";

type ApiTag = string | { id?: string; label?: string };

type ApiErrorEnvelope = {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

type ApiSuccessEnvelope<T> = {
  data: T;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function isErrorEnvelope(value: unknown): value is ApiErrorEnvelope {
  if (!isRecord(value)) return false;
  if (!isRecord(value.error)) return false;
  return typeof value.error.code === "string" &&
    typeof value.error.message === "string";
}

export function unwrapApiEnvelope<T>(payload: unknown): T {
  if (!isRecord(payload) || !("data" in payload)) {
    throw new Error("Invalid API response: missing data envelope");
  }
  return (payload as ApiSuccessEnvelope<T>).data;
}

class PromptVaultApiError extends Error {
  public readonly code: string;

  public readonly status: number;

  public readonly details?: unknown;

  public constructor(input: {
    code: string;
    message: string;
    status: number;
    details?: unknown;
  }) {
    super(input.message);
    this.name = "PromptVaultApiError";
    this.code = input.code;
    this.status = input.status;
    this.details = input.details;
  }
}

function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const labels = tags
    .map((tag) => {
      if (typeof tag === "string") return tag;
      if (tag && typeof tag === "object" && "label" in tag) {
        const label = (tag as { label?: unknown }).label;
        return typeof label === "string" ? label : "";
      }
      return "";
    })
    .map((label) => label.trim())
    .filter((label) => label.length > 0);
  return labels;
}

function normalizePromptSummary(raw: unknown): PromptSummary {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id || typeof raw.slug !== "string" || typeof raw.title !== "string") {
    throw new Error("Invalid API prompt response. Verify server state before retrying.");
  }
  const candidate = raw as Partial<PromptSummary> & { tags?: ApiTag[] };
  return {
    id: candidate.id ?? "",
    slug: candidate.slug ?? "",
    title: candidate.title ?? "",
    description: candidate.description,
    category: candidate.category?.trim() || undefined,
    isFavorite: Boolean(candidate.isFavorite),
    rating: candidate.rating ?? null,
    tags: normalizeTags(candidate.tags),
    createdAt: candidate.createdAt ?? nowIso(),
    updatedAt: candidate.updatedAt ?? nowIso(),
    latestVersion: candidate.latestVersion,
  };
}

export interface SearchPromptsInput {
  text?: string;
  tag?: string;
  category?: string;
  projectTagId?: string;
  page?: number;
  pageSize?: number;
}

export type PromptBundleFormat = "json" | "yaml";

export interface ExportPromptBundleInput {
  format: PromptBundleFormat;
  promptIds?: string[];
  includeMetadata?: boolean;
}

export interface ImportPromptBundleInput {
  format: PromptBundleFormat;
  content: string;
  conflictStrategy?: "skip" | "addVersion";
}

// Explicit browser-local storage. HTTP failures never select or write this store.
type InMemoryPrompt = Summary & { versions: Version[] };
const inMemoryStore: { prompts: InMemoryPrompt[] } = { prompts: [] };

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix = "p"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now()}`;
}

// Browser API base URL - can be configured via environment variable
const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || "http://localhost:3001/api";

async function browserApiCall<T>(
  endpoint: string,
  options?: RequestInit,
): Promise<T> {
  const url = `${API_BASE_URL}${endpoint}`;
  const response = await httpFetch(url, {
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
    ...options,
  });

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.toLowerCase().includes("application/json");

  if (!response.ok) {
    if (isJson) {
      const json = (await response.json().catch(() => undefined)) as unknown;
      if (isErrorEnvelope(json)) {
        const detailIssues = isRecord(json.error.details) &&
          Array.isArray(json.error.details.issues)
          ? json.error.details.issues.filter(
              (issue): issue is string => typeof issue === "string",
            )
          : [];
        throw new PromptVaultApiError({
          code: json.error.code,
          message: detailIssues[0] ?? json.error.message,
          details: json.error.details,
          status: response.status,
        });
      }
    }
    throw new Error(`API call failed: ${response.status} ${response.statusText}`);
  }

  const json = (await response.json()) as unknown;
  return unwrapApiEnvelope<T>(json);
}

async function browserApiCallText(
  endpoint: string,
  options?: RequestInit,
): Promise<string> {
  const url = `${API_BASE_URL}${endpoint}`;
  const response = await httpFetch(url, {
    headers: {
      ...options?.headers,
    },
    ...options,
  });

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.toLowerCase().includes("application/json");

  if (!response.ok) {
    if (isJson) {
      const json = (await response.json().catch(() => undefined)) as unknown;
      if (isErrorEnvelope(json)) {
        throw new PromptVaultApiError({
          code: json.error.code,
          message: json.error.message,
          details: json.error.details,
          status: response.status,
        });
      }
    }
    throw new Error(`API call failed: ${response.status} ${response.statusText}`);
  }

  return response.text();
}

async function browserApiCallVoid(
  endpoint: string,
  options?: RequestInit,
): Promise<void> {
  const url = `${API_BASE_URL}${endpoint}`;
  const response = await httpFetch(url, {
    headers: {
      ...options?.headers,
    },
    ...options,
  });

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.toLowerCase().includes("application/json");

  if (!response.ok) {
    if (isJson) {
      const json = (await response.json().catch(() => undefined)) as unknown;
      if (isErrorEnvelope(json)) {
        throw new PromptVaultApiError({
          code: json.error.code,
          message: json.error.message,
          details: json.error.details,
          status: response.status,
        });
      }
    }
    throw new Error(`API call failed: ${response.status} ${response.statusText}`);
  }
  if (response.status !== 204) {
    throw new Error("Unexpected API deletion response. Verify server state before retrying.");
  }
}

// --- Persistence and fallback state management ---
const LOCAL_STORAGE_KEY = "prompt-vault:inMemoryStore:v1";
const STORAGE_PERSISTENCE_ERROR =
  "Unable to save prompt changes to local browser storage. Check storage availability and try again.";
const LOCAL_WRITE_LOCK = "prompt-vault:browser-local-library-write:v1";
const LOCAL_STALE_ERROR =
  "Browser-local library changed in another tab. Reload before saving; no changes were overwritten.";
const LOCAL_BUSY_ERROR =
  "Another Prompt Vault tab is saving. Try again after its write finishes.";
const LOCAL_LOCK_UNAVAILABLE =
  "Safe browser-local writes require browser Web Locks. This library was not changed.";
const LOCAL_READ_ERROR =
  "Browser-local data could not be read. It has been preserved; do not overwrite it.";

// Denied access is not an empty library. Never mutate on an unreadable source.
function readLocalLibrary(): string | null {
  try {
    return localStorage.getItem(LOCAL_STORAGE_KEY);
  } catch {
    throw new Error(LOCAL_READ_ERROR);
  }
}

// Store only a digest of the last successfully read snapshot, never another
// plaintext copy of prompt content. Existing storage and backends are preserved.
let lastObservedRevision: string | undefined;
let activeWriteRevision: string | undefined;
function snapshotRevision(raw: string | null): string {
  return sha256(raw === null ? "absent" : "present:" + raw);
}
function currentRevision(): string {
  return snapshotRevision(readLocalLibrary());
}

/**
 * Origin-wide, exclusive, non-stealable browser write permission.
 * Stale tabs must explicitly reload. No timeout can confer lock ownership.
 */
async function withBrowserLocalWrite<T>(mutation: () => T): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks?.request) {
    throw new Error(LOCAL_LOCK_UNAVAILABLE);
  }
  return navigator.locks.request(
    LOCAL_WRITE_LOCK, { mode: "exclusive", ifAvailable: true },
    (lock) => {
      if (!lock) throw new Error(LOCAL_BUSY_ERROR);
      const revision = currentRevision();
      if (lastObservedRevision !== undefined && lastObservedRevision !== revision) {
        throw new Error(LOCAL_STALE_ERROR);
      }
      activeWriteRevision = revision;
      try {
        return mutation();
      } finally {
        activeWriteRevision = undefined;
      }
    },
  );
}
export type BrowserStorageSource = "http" | "local";
const BROWSER_STORAGE_KEY = "prompt-vault:browser-storage:v1";
function readBrowserStorageSource(): BrowserStorageSource {
  try {
    return sessionStorage.getItem(BROWSER_STORAGE_KEY) === "local" ? "local" : "http";
  } catch {
    return "http";
  }
}
// Capture once per loaded page, so even a pending request cannot change destination.
const browserStorageSource = readBrowserStorageSource();
export function getBrowserStorageSource(): BrowserStorageSource {
  return browserStorageSource;
}
export function selectBrowserStorageForReload(source: BrowserStorageSource): void {
  if (source !== "http" && source !== "local") throw new Error("Unknown browser storage source.");
  sessionStorage.setItem(BROWSER_STORAGE_KEY, source);
}
const fallbackSubscribers = new Set<(b: boolean) => void>();

function notifyFallback(active: boolean): void {
  for (const cb of fallbackSubscribers) cb(active);
}

export function isUsingFallback(): boolean {
  return !isTauriAvailable() && browserStorageSource === "local";
}

export function subscribeFallback(cb: (b: boolean) => void): () => void {
  fallbackSubscribers.add(cb);
  cb(isUsingFallback());
  return () => fallbackSubscribers.delete(cb);
}

function saveStore(): boolean {
  if (activeWriteRevision === undefined) throw new Error(LOCAL_LOCK_UNAVAILABLE);
  try {
    // Other cooperating tabs cannot write while this Web Lock is held.
    // Check once more to refuse an uncoordinated change before setItem.
    // Older, uncoordinated clients are not covered by an atomicity guarantee.
    if (currentRevision() !== activeWriteRevision) throw new Error(LOCAL_STALE_ERROR);
    const serialized = JSON.stringify(inMemoryStore);
    localStorage.setItem(LOCAL_STORAGE_KEY, serialized);
    lastObservedRevision = snapshotRevision(serialized);
    activeWriteRevision = lastObservedRevision;
    return true;
  } catch (err) {
    if (err instanceof Error && err.message === LOCAL_STALE_ERROR) throw err;
    console.warn("Failed to save inMemoryStore to localStorage", err);
    return false;
  }
}

function persistStoreOrRollback(rollback: () => void): void {
  try {
    if (saveStore()) return;
  } catch (error) {
    rollback();
    throw error;
  }
  rollback();
  throw new Error(STORAGE_PERSISTENCE_ERROR);
}

function isStoredBrowserVersion(value: unknown): value is Version {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.semanticVersion === "string" &&
    typeof value.body === "string" &&
    typeof value.updatedAt === "string" &&
    (value.createdAt === undefined || typeof value.createdAt === "string") &&
    (value.changelog == null || typeof value.changelog === "string");
}

function isStoredBrowserPrompt(value: unknown): value is InMemoryPrompt {
  if (!isRecord(value)) return false;
  // Preserve historical omitted/null metadata while refusing wrong-type nested
  // fields that would otherwise be silently persisted by a later user write.
  return typeof value.id === "string" &&
    typeof value.slug === "string" &&
    typeof value.title === "string" &&
    (value.description == null || typeof value.description === "string") &&
    (value.category == null || typeof value.category === "string") &&
    (value.isFavorite == null || typeof value.isFavorite === "boolean") &&
    (value.rating == null || (typeof value.rating === "number" && Number.isFinite(value.rating))) &&
    (value.createdAt === undefined || typeof value.createdAt === "string") &&
    (value.updatedAt === undefined || typeof value.updatedAt === "string") &&
    Array.isArray(value.tags) && value.tags.every((tag) => typeof tag === "string") &&
    Array.isArray(value.versions) && value.versions.every(isStoredBrowserVersion) &&
    (value.latestVersion == null || isStoredBrowserVersion(value.latestVersion));
}

function loadStore(): void {
  const raw = readLocalLibrary();
  if (raw === null) {
    inMemoryStore.prompts = [];
    lastObservedRevision = snapshotRevision(null);
    return;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.prompts) ||
        !parsed.prompts.every(isStoredBrowserPrompt)) {
      throw new Error("Invalid local prompt library.");
    }
    inMemoryStore.prompts = parsed.prompts;
    lastObservedRevision = snapshotRevision(raw);
  } catch {
    throw new Error(LOCAL_READ_ERROR);
  }
}

// Reconnection never promotes, deletes, or replays browser-local records.

// --- In-memory fallback helpers ---
function listPromptsFromMemory(): Summary[] {
  // ensure loaded
  loadStore();
  return inMemoryStore.prompts.map((p) => ({
    id: p.id,
    slug: p.slug,
    title: p.title,
    description: p.description,
    category: p.category,
    isFavorite: p.isFavorite,
    rating: p.rating ?? null,
    tags: p.tags,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    latestVersion: p.versions.length
      ? p.versions[p.versions.length - 1]
      : undefined,
  }));
}

function createPromptInMemory(input: CreatePromptInput): Summary {
  loadStore();
  const id = makeId("p");
  const createdAt = nowIso();
  const versionId = makeId("v");
  const version: Version = {
    id: versionId,
    semanticVersion: input.semanticVersion,
    changelog: input.changelog ?? null,
    createdAt,
    updatedAt: createdAt,
    body: input.body,
  };

  const prompt: InMemoryPrompt = {
    id,
    slug: input.slug,
    title: input.title,
    description: input.description,
    category: input.category,
    isFavorite: input.isFavorite ?? false,
    rating: input.rating ?? null,
    tags: input.tags || [],
    createdAt,
    updatedAt: createdAt,
    latestVersion: version,
    versions: [version],
  };

  const insertionIndex = inMemoryStore.prompts.length;
  inMemoryStore.prompts.push(prompt);
  persistStoreOrRollback(() => {
    inMemoryStore.prompts.splice(insertionIndex, 1);
  });
  notifyFallback(true);
  return {
    id: prompt.id,
    slug: prompt.slug,
    title: prompt.title,
    description: prompt.description,
    category: prompt.category,
    isFavorite: prompt.isFavorite,
    rating: prompt.rating ?? null,
    tags: prompt.tags,
    createdAt: prompt.createdAt,
    updatedAt: prompt.updatedAt,
    latestVersion: version,
  };
}

function addPromptVersionInMemory(input: AddPromptVersionInput): Version {
  loadStore();
  const prompt = inMemoryStore.prompts.find((p) => p.id === input.promptId);
  if (!prompt) throw new Error(`Prompt not found: ${input.promptId}`);
  const previousVersions = [...prompt.versions];
  const previousLatestVersion = prompt.latestVersion;
  const previousUpdatedAt = prompt.updatedAt;
  const createdAt = nowIso();
  const v: Version = {
    id: makeId("v"),
    semanticVersion: input.semanticVersion,
    changelog: input.changelog ?? null,
    createdAt,
    updatedAt: createdAt,
    body: input.body,
  };
  prompt.versions.push(v);
  prompt.latestVersion = v;
  prompt.updatedAt = v.updatedAt;
  persistStoreOrRollback(() => {
    prompt.versions.splice(
      0,
      prompt.versions.length,
      ...previousVersions,
    );
    prompt.latestVersion = previousLatestVersion;
    prompt.updatedAt = previousUpdatedAt;
  });
  notifyFallback(true);
  return v;
}

function listPromptVersionsFromMemory(promptId: string): Version[] {
  loadStore();
  const prompt = inMemoryStore.prompts.find((p) => p.id === promptId);
  if (!prompt) throw new Error(`Prompt not found: ${promptId}`);
  return [...prompt.versions].slice().reverse();
}

function deletePromptFromMemory(promptId: string): void {
  loadStore();
  const promptIndex = inMemoryStore.prompts.findIndex(
    (prompt) => prompt.id === promptId,
  );
  if (promptIndex === -1) {
    throw new Error(`Prompt not found: ${promptId}`);
  }
  const [deletedPrompt] = inMemoryStore.prompts.splice(promptIndex, 1);
  persistStoreOrRollback(() => {
    inMemoryStore.prompts.splice(promptIndex, 0, deletedPrompt);
  });
  notifyFallback(true);
}

function updatePromptInMemory(input: UpdatePromptInput): Summary {
  loadStore();
  const prompt = inMemoryStore.prompts.find((p) => p.id === input.id);
  if (!prompt) throw new Error(`Prompt not found: ${input.id}`);
  const previous = {
    title: prompt.title,
    description: prompt.description,
    category: prompt.category,
    isFavorite: prompt.isFavorite,
    rating: prompt.rating,
    tags: [...prompt.tags],
    updatedAt: prompt.updatedAt,
    latestVersion: prompt.latestVersion,
  };
  if (input.title !== undefined) prompt.title = input.title;
  if (input.description !== undefined) prompt.description = input.description;
  if (input.category !== undefined) {
    prompt.category = input.category?.trim() || undefined;
  }
  if (input.isFavorite !== undefined) prompt.isFavorite = input.isFavorite;
  if (input.rating !== undefined) prompt.rating = input.rating;
  if (input.tags !== undefined) prompt.tags = input.tags;
  prompt.updatedAt = nowIso();
  prompt.latestVersion = prompt.versions.length
    ? prompt.versions[prompt.versions.length - 1]
    : undefined;
  persistStoreOrRollback(() => {
    Object.assign(prompt, previous);
  });
  notifyFallback(true);
  return {
    id: prompt.id,
    slug: prompt.slug,
    title: prompt.title,
    description: prompt.description,
    category: prompt.category,
    isFavorite: prompt.isFavorite,
    rating: prompt.rating ?? null,
    tags: prompt.tags,
    createdAt: prompt.createdAt,
    updatedAt: prompt.updatedAt,
    latestVersion: prompt.latestVersion,
  };
}

export async function listPrompts(): Promise<PromptSummary[]> {
  if (isTauriAvailable()) {
    const response = await invokeOrThrow<{ prompts: PromptSummary[] }>("list_prompts");
    return response.prompts.map(normalizePromptSummary);
  }
  if (isUsingFallback()) return listPromptsFromMemory();
  const response = await browserApiCall<{ prompts: unknown[] }>("/prompts?page=0&pageSize=100");
  return response.prompts.map(normalizePromptSummary);
}

/**
 * Resolves an edit-route prompt through the shared list contract so web and
 * Tauri keep one UI path. The browser API list is currently capped at 100
 * prompts; a dedicated cross-platform read endpoint can remove that limit.
 */
export async function getPromptById(
  promptId: string,
): Promise<PromptSummary | undefined> {
  const prompts = await listPrompts();
  return prompts.find((prompt) => prompt.id === promptId);
}

export async function searchPrompts(
  input: SearchPromptsInput,
): Promise<PromptSummary[]> {
  const page = input.page ?? 0;
  const pageSize = input.pageSize ?? 100;

  if (isTauriAvailable()) {
    if (!Number.isSafeInteger(page) || page < 0 || page > 1_000_000 ||
        !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500) {
      throw new Error("Native search requires a bounded, nonnegative page and a page size from 1 to 500.");
    }
    if (input.projectTagId?.trim()) {
      throw new Error("Project-tag search is not supported by the native prompt listing. No fallback query was run.");
    }

    // Use the already registered, app-owned native command. Do not invoke
    // an unregistered search_prompts IPC or return browser fallback data.
    const nativePrompts = await listPrompts();
    const text = input.text?.trim().toLowerCase();
    const tag = input.tag?.trim().toLowerCase();
    const category = input.category?.trim().toLowerCase();
    const matches = nativePrompts.filter((prompt) => {
      if (tag && !prompt.tags.some((entry) => entry.toLowerCase() === tag)) return false;
      if (category && (prompt.category ?? "").toLowerCase() !== category) return false;
      if (!text) return true;
      return [
        prompt.title, prompt.description, prompt.category,
        ...prompt.tags, prompt.latestVersion?.body,
      ].some((candidate) => candidate?.toLowerCase().includes(text));
    });
    const offset = page * pageSize;
    return matches.slice(offset, offset + pageSize);
  }

  if (isUsingFallback()) {
    const all = listPromptsFromMemory();
    const normalizedText = input.text?.toLowerCase().trim();
    return all.filter((prompt) => {
      if (input.tag && input.tag.trim()) {
        if (
          !prompt.tags.some(
            (tag) => tag.toLowerCase() === input.tag?.toLowerCase().trim(),
          )
        )
          return false;
      }
      if (input.category && input.category.trim()) {
        if (
          (prompt.category ?? "").toLowerCase() !==
          input.category.toLowerCase().trim()
        )
          return false;
      }
      // projectTagId filtering is not supported in the in-memory fallback store
      if (normalizedText) {
        const title = prompt.title?.toLowerCase() ?? "";
        const desc = prompt.description?.toLowerCase() ?? "";
        const cat = prompt.category?.toLowerCase() ?? "";
        const tags = prompt.tags.join(" ").toLowerCase();
        const body = prompt.latestVersion?.body?.toLowerCase() ?? "";
        return (
          title.includes(normalizedText) ||
          desc.includes(normalizedText) ||
          cat.includes(normalizedText) ||
          tags.includes(normalizedText) ||
          body.includes(normalizedText)
        );
      }
      return true;
    });
  }

    const params = new URLSearchParams();
    if (input.text && input.text.trim()) params.set("text", input.text.trim());
    if (input.tag && input.tag.trim()) params.set("tags", input.tag.trim());
    if (input.category && input.category.trim())
      params.set("category", input.category.trim());
    if (input.projectTagId && input.projectTagId.trim())
      params.set("projectTagId", input.projectTagId.trim());
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));

    const response = await browserApiCall<{ prompts: unknown[] }>(
      `/prompts?${params.toString()}`,
    );
    return response.prompts.map((prompt) => normalizePromptSummary(prompt));
}

export async function exportPromptBundle(
  input: ExportPromptBundleInput,
): Promise<string> {
  const params = new URLSearchParams();
  params.set("format", input.format);
  if (input.promptIds && input.promptIds.length > 0) {
    params.set("ids", input.promptIds.join(","));
  }
  if (typeof input.includeMetadata === "boolean") {
    params.set("includeMetadata", String(input.includeMetadata));
  }

  if (isTauriAvailable() || isUsingFallback()) throw new Error("Raw bundle export requires the HTTP library. Use the verified full-history backup for this storage source.");
  return browserApiCallText(`/bundles/prompts?${params.toString()}`);
}

export async function importPromptBundle(
  input: ImportPromptBundleInput,
): Promise<{ imported: number; skipped: number }> {
  if (isTauriAvailable() || isUsingFallback()) throw new Error("Raw bundle import requires the HTTP library. Use backup recovery for this storage source.");
  const response = await browserApiCall<{ imported: number; skipped: number }>(
    "/bundles/prompts/import",
    {
      method: "POST",
      body: JSON.stringify({
        format: input.format,
        content: input.content,
        conflictStrategy: input.conflictStrategy,
      }),
    },
  );
  return response;
}

export async function createPrompt(input: CreatePromptInput): Promise<PromptSummary> {
  if (isTauriAvailable()) {
    const response = await invokeOrThrow<{ prompt: PromptSummary }>("create_prompt", { payload: input });
    return normalizePromptSummary(response.prompt);
  }
  if (isUsingFallback()) return withBrowserLocalWrite(() => createPromptInMemory(input));
  const response = await browserApiCall<{ prompt: unknown }>("/prompts", { method: "POST", body: JSON.stringify(input) });
  return normalizePromptSummary(response.prompt);
}

export async function addPromptVersion(input: AddPromptVersionInput): Promise<PromptVersionSummary> {
  if (isTauriAvailable()) {
    const response = await invokeOrThrow<{ version: PromptVersionSummary }>("add_prompt_version", { payload: input });
    return response.version;
  }
  if (isUsingFallback()) return withBrowserLocalWrite(() => addPromptVersionInMemory(input));
  const response = await browserApiCall<{ version: PromptVersionSummary }>("/prompts/" + input.promptId + "/versions", {
    method: "POST", body: JSON.stringify({ body: input.body, semanticVersion: input.semanticVersion, changelog: input.changelog }),
  });
  if (!response.version || typeof response.version.id !== "string" || typeof response.version.body !== "string") throw new Error("Invalid API version response. Verify server state before retrying.");
  return response.version;
}

export async function updatePrompt(input: UpdatePromptInput): Promise<PromptSummary> {
  if (isTauriAvailable()) {
    const response = await invokeOrThrow<{ prompt: PromptSummary }>("update_prompt", { payload: input });
    return normalizePromptSummary(response.prompt);
  }
  if (isUsingFallback()) return withBrowserLocalWrite(() => updatePromptInMemory(input));
  const response = await browserApiCall<{ prompt: unknown }>("/prompts/" + input.id, { method: "PUT", body: JSON.stringify(input) });
  return normalizePromptSummary(response.prompt);
}

export async function listPromptVersions(promptId: string): Promise<PromptVersionSummary[]> {
  if (isTauriAvailable()) {
    const response = await invokeOrThrow<{ versions: PromptVersionSummary[] }>("list_prompt_versions", { payload: { promptId } });
    return response.versions;
  }
  if (isUsingFallback()) return listPromptVersionsFromMemory(promptId);
  const response = await browserApiCall<{ versions: PromptVersionSummary[] }>("/prompts/" + promptId + "/versions");
  if (!Array.isArray(response.versions)) throw new Error("Invalid API versions response.");
  return response.versions;
}

export async function deletePrompt(promptId: string): Promise<void> {
  if (isTauriAvailable()) {
    await invokeOrThrow<void>("delete_prompt", { payload: { promptId } });
    return;
  }
  if (isUsingFallback()) return withBrowserLocalWrite(() => deletePromptFromMemory(promptId));
  await browserApiCallVoid("/prompts/" + promptId, { method: "DELETE" });
}

function memoryRecoveryLibrary(): RecoveryLibraryPrompt[] {
  loadStore();
  return inMemoryStore.prompts.map((prompt) => ({
    id: prompt.id,
    sourceId: prompt.id,
    slug: prompt.slug.trim().toLowerCase(),
    title: prompt.title,
    description: prompt.description ?? null,
    category: prompt.category ?? null,
    isFavorite: prompt.isFavorite,
    rating: prompt.rating ?? null,
    tags: [...prompt.tags],
    createdAt: prompt.createdAt,
    updatedAt: prompt.updatedAt,
    versions: prompt.versions.map((version) => ({
      sourceId: version.id,
      semanticVersion: version.semanticVersion,
      body: version.body,
      bodyHash: sha256(version.body),
      changelog: version.changelog ?? null,
      createdAt: version.createdAt ?? version.updatedAt,
      updatedAt: version.updatedAt,
    })),
  }));
}

export async function getRecoveryLibrary(): Promise<RecoveryLibraryPrompt[]> {
  if (!isTauriAvailable()) {
    if (isUsingFallback()) return memoryRecoveryLibrary();
    const { content } = await exportHttpBackup();
    const parsed = parseBackupText(content).document!;
    return parsed.prompts.map((prompt, index) => ({ ...prompt, id: prompt.sourceId ?? ("source-" + index) }));
  }
  const prompts = await listPrompts();
  return Promise.all(
    prompts.map(async (prompt): Promise<RecoveryLibraryPrompt> => {
      const versions = await listPromptVersions(prompt.id);
      return {
        id: prompt.id,
        sourceId: prompt.id,
        slug: prompt.slug.trim().toLowerCase(),
        title: prompt.title,
        description: prompt.description ?? null,
        category: prompt.category ?? null,
        isFavorite: prompt.isFavorite,
        rating: prompt.rating ?? null,
        tags: [...prompt.tags],
        createdAt: prompt.createdAt,
        updatedAt: prompt.updatedAt,
        versions: versions.map((version) => ({
          sourceId: version.id,
          semanticVersion: version.semanticVersion,
          body: version.body,
          bodyHash: sha256(version.body),
          changelog: version.changelog ?? null,
          createdAt: version.createdAt ?? version.updatedAt,
          updatedAt: version.updatedAt,
        })),
      };
    }),
  );
}

async function exportHttpBackup(): Promise<{ content: string; verification: ReturnType<typeof verifyBackupExport> }> {
  const content = await browserApiCallText("/recovery/export");
  const validation = parseBackupText(content);
  if (!validation.valid || validation.version !== "2.0") throw new Error("Server backup validation failed. No local data was changed.");
  const verification = verifyBackupExport(JSON.parse(content) as BackupDocumentV2);
  if (!verification.verified) throw new Error("Backup verification failed: " + verification.errors.join(" "));
  return { content, verification };
}

export async function exportVerifiedBackup(exportedAt = new Date().toISOString()): Promise<{
  content: string;
  verification: ReturnType<typeof verifyBackupExport>;
}> {
  if (!isTauriAvailable() && !isUsingFallback()) return exportHttpBackup();
  const document = buildBackupDocumentV2(await getRecoveryLibrary(), exportedAt);
  const verification = verifyBackupExport(document);
  if (!verification.verified) throw new Error("Backup verification failed: " + verification.errors.join(" "));
  return { content: serializeBackupDocument(document), verification };
}

async function previewHttpRestore(content: string): Promise<{ validation: BackupValidationResult; plan?: RestorePlan }> {
  const validation = parseBackupText(content);
  if (!validation.valid || !validation.document) return { validation };
  const response = await browserApiCall<{ validation: BackupValidationResult; plan: RestorePlan }>("/recovery/preview", {
    method: "POST", body: JSON.stringify({ content }),
  });
  const plan = response.plan;
  if (!response.validation?.valid || !plan || plan.planVersion !== "1" ||
      !/^[a-f0-9]{64}$/.test(plan.planId) || !/^[a-f0-9]{64}$/.test(plan.currentLibraryFingerprint) ||
      plan.documentFingerprint !== fingerprintRecoveryDocument(validation.document) ||
      !Array.isArray(plan.entries) || plan.entries.length !== validation.promptCount || !Array.isArray(plan.warnings)) {
    throw new Error("Invalid API recovery preview. Create a new preview.");
  }
  return { validation, plan };
}

export async function previewBackupRestore(content: string): Promise<{ validation: BackupValidationResult; plan?: RestorePlan }> {
  if (!isTauriAvailable() && !isUsingFallback()) return previewHttpRestore(content);
  const validation = parseBackupText(content);
  if (!validation.valid || !validation.document) return { validation };
  return { validation, plan: buildRestorePlan(validation.document, await getRecoveryLibrary()) };
}

export interface BrowserTransferPreview {
  content: string;
  sourceFingerprint: string;
  validation: BackupValidationResult;
  plan?: RestorePlan;
}

export async function previewBrowserTransfer(): Promise<BrowserTransferPreview> {
  if (isTauriAvailable()) throw new Error("Browser transfer is unavailable in the native app.");
  const source = memoryRecoveryLibrary();
  const document = buildBackupDocumentV2(source, new Date().toISOString());
  const verification = verifyBackupExport(document);
  if (!verification.verified) throw new Error("Browser-local backup validation failed. Source data is unchanged.");
  const content = serializeBackupDocument(document);
  const sourceFingerprint = fingerprintLibrary(source);
  const preview = await previewHttpRestore(content);
  return { ...preview, content, sourceFingerprint };
}

export async function executeBrowserTransfer(input: BrowserTransferPreview & { plan: RestorePlan; policy: RestorePolicy }): Promise<RestoreResult> {
  if (isTauriAvailable()) throw new Error("Browser transfer is unavailable in the native app.");
  const source = memoryRecoveryLibrary();
  const validation = parseBackupText(input.content);
  if (!validation.valid || !validation.document || fingerprintLibrary(source) !== input.sourceFingerprint ||
      fingerprintRecoveryDocument(parseBackupText(serializeBackupDocument(buildBackupDocumentV2(source, validation.document.exportedAt))).document!) !== input.plan.documentFingerprint) {
    throw new Error("Browser-local source changed after preview. Create a new preview.");
  }
  // The HTTP transaction checks the destination plan. Keep the complete source,
  // including after a lost reply, so a fresh preview can resolve an ambiguous result.
  return executeHttpRestore({ content: input.content, plan: input.plan, policy: input.policy });
}

async function executeHttpRestore(input: { content: string; plan: RestorePlan; policy: RestorePolicy }): Promise<RestoreResult> {
  const result = await browserApiCall<RestoreResult>("/recovery/execute", { method: "POST", body: JSON.stringify(input) });
  if (!result || result.policy !== input.policy || result.integrityResult !== "ok" ||
      result.invalidRecords !== 0 || result.foreignKeyViolationCount !== 0 ||
      ![result.newPrompts, result.copiedPrompts, result.mergedVersions, result.skippedPrompts, result.skippedVersions, result.invalidRecords, result.foreignKeyViolationCount].every((value) => Number.isSafeInteger(value) && value >= 0) ||
      !Array.isArray(result.warnings)) throw new Error("Invalid API restore response. Verify the server with a new preview before retrying.");
  return result;
}

function addDocumentPromptToMemory(
  prompt: RecoveryDocument["prompts"][number],
  slug: string,
  title: string,
): void {
  const id = makeId("p");
  const versions: Version[] = prompt.versions.map((version) => ({
    id: makeId("v"),
    semanticVersion: version.semanticVersion,
    body: version.body,
    changelog: version.changelog,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
  }));
  inMemoryStore.prompts.push({
    id,
    slug,
    title,
    description: prompt.description ?? undefined,
    category: prompt.category ?? undefined,
    isFavorite: prompt.isFavorite,
    rating: prompt.rating,
    tags: [...prompt.tags],
    createdAt: prompt.createdAt,
    updatedAt: prompt.updatedAt,
    latestVersion: versions.at(-1),
    versions,
  });
}

function executeMemoryRestore(
  document: RecoveryDocument,
  plan: RestorePlan,
  policy: RestorePolicy,
): RestoreResult {
  const current = memoryRecoveryLibrary();
  if (
    fingerprintRecoveryDocument(document) !== plan.documentFingerprint ||
    !planMatches(plan, document, current)
  ) {
    throw new Error("The source or current library changed after preview. Create a new preview.");
  }
  const snapshot = JSON.stringify(inMemoryStore);
  const sourceBySlug = new Map(document.prompts.map((prompt) => [prompt.slug, prompt]));
  let newPrompts = 0;
  let copiedPrompts = 0;
  let mergedVersions = 0;
  let skippedPrompts = 0;
  let skippedVersions = 0;
  try {
    for (const entry of plan.entries) {
      const source = sourceBySlug.get(entry.sourceSlug);
      if (!source) throw new Error("Restore plan source is missing.");
      if (entry.kind === "new-prompt") {
        addDocumentPromptToMemory(source, source.slug, source.title);
        newPrompts += 1;
        continue;
      }
      if (policy === "skip-existing") {
        skippedPrompts += 1;
        skippedVersions += source.versions.length;
        continue;
      }
      if (policy === "import-as-copy") {
        if (!entry.copySlug || !entry.copyTitle) throw new Error("Restore copy target is missing.");
        addDocumentPromptToMemory(source, entry.copySlug, entry.copyTitle);
        copiedPrompts += 1;
        continue;
      }
      const target = inMemoryStore.prompts.find((prompt) => prompt.id === entry.currentPromptId);
      if (!target) throw new Error("Restore merge target is missing.");
      const missing = new Set(entry.missingVersionIdentities);
      for (const version of source.versions) {
        if (!missing.has(versionIdentity(version))) {
          skippedVersions += 1;
          continue;
        }
        target.versions.push({
          id: makeId("v"),
          semanticVersion: version.semanticVersion,
          body: version.body,
          changelog: version.changelog,
          createdAt: version.createdAt,
          updatedAt: version.updatedAt,
        });
        mergedVersions += 1;
      }
      target.versions.sort((left, right) =>
        (left.createdAt ?? left.updatedAt).localeCompare(right.createdAt ?? right.updatedAt),
      );
      target.latestVersion = target.versions.at(-1);
      target.updatedAt = target.versions.reduce(
        (latest, version) => (version.updatedAt > latest ? version.updatedAt : latest),
        target.updatedAt,
      );
      if (entry.missingVersionIdentities.length === 0) skippedPrompts += 1;
    }
    if (!saveStore()) throw new Error(STORAGE_PERSISTENCE_ERROR);
  } catch (error) {
    const parsed = JSON.parse(snapshot) as { prompts: InMemoryPrompt[] };
    inMemoryStore.prompts = parsed.prompts;
    throw error;
  }
  notifyFallback(true);
  return {
    sourceFormat: document.sourceVersion,
    policy,
    newPrompts,
    copiedPrompts,
    mergedVersions,
    skippedPrompts,
    skippedVersions,
    invalidRecords: 0,
    warnings: plan.warnings,
    integrityResult: "unavailable",
    foreignKeyViolationCount: 0,
  };
}

export async function executeBackupRestore(input: {
  content: string;
  plan: RestorePlan;
  policy: RestorePolicy;
}): Promise<RestoreResult> {
  const validation = parseBackupText(input.content);
  if (!validation.valid || !validation.document) {
    throw new Error(validation.errors.join(" ") || "Backup validation failed.");
  }
  if (isTauriAvailable()) {
        return invokeOrThrow<RestoreResult>("execute_backup_restore", {
      payload: {
        document: validation.document,
        plan: input.plan,
        policy: input.policy,
      },
    });
  }
  if (isUsingFallback()) return withBrowserLocalWrite(() =>
    executeMemoryRestore(validation.document!, input.plan, input.policy));
  return executeHttpRestore(input);
}

export async function getStorageStatus(integrityRequested = false): Promise<StorageStatus> {
  if (isTauriAvailable()) {
        return invokeOrThrow<StorageStatus>("get_storage_status", { integrityRequested });
  }
  if (!isUsingFallback()) {
    return browserApiCall<StorageStatus>(
      `/storage/status?integrity=${String(integrityRequested)}`,
    );
  }
  loadStore();
  return {
      runtime: "browser-fallback",
      storage: "localStorage",
      databasePath: null,
      databaseExists: null,
      databaseSize: null,
      sqliteUserVersion: null,
      promptCount: inMemoryStore.prompts.length,
      versionCount: inMemoryStore.prompts.reduce(
        (count, prompt) => count + prompt.versions.length,
        0,
      ),
      tagCount: null,
      relationshipCount: null,
      walExists: null,
      walSize: null,
      shmExists: null,
      shmSize: null,
      integrityStatus: "unavailable",
      nativeSqliteAvailable: false,
      legacyRecoveryAvailable: false,
      plaintextWarning: "Browser-local storage keeps plaintext prompt data in this browser. Transfer to the HTTP library is explicit and retains this source.",
    };
}

export async function inspectLegacySource(): Promise<LegacySourceStatus> {
  if (!isTauriAvailable()) throw new Error("Legacy database recovery is available only in the native Windows app.");
    return invokeOrThrow<LegacySourceStatus>("inspect_legacy_database");
}

export async function previewLegacyRestore(): Promise<{
  preview: LegacyRecoveryPreview;
  plan: RestorePlan;
}> {
  if (!isTauriAvailable()) throw new Error("Legacy database recovery is available only in the native Windows app.");
    const preview = await invokeOrThrow<LegacyRecoveryPreview>("preview_legacy_recovery");
  const plan = buildRestorePlan(preview.document, await getRecoveryLibrary());
  return { preview, plan };
}

export async function executeLegacyRestore(input: {
  sourceHash: string;
  plan: RestorePlan;
  policy: RestorePolicy;
}): Promise<RestoreResult> {
  if (!isTauriAvailable()) throw new Error("Legacy database recovery is available only in the native Windows app.");
    return invokeOrThrow<RestoreResult>("execute_legacy_restore", { payload: input });
}
