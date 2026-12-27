// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildBackupDocumentV2,
  buildRestorePlan,
  parseBackupText,
  serializeBackupDocument,
  sha256,
  type RecoveryLibraryPrompt,
} from "../../../../src/domain/recovery";
import type * as PromptApiModule from "../promptApi";

const storageKey = "prompt-vault:inMemoryStore:v1";
const selectionKey = "prompt-vault:browser-storage:v1";
const timestamp = "2026-10-22T00:00:00.000Z";
const source: RecoveryLibraryPrompt = {
  id: "local-1", sourceId: "local-1", slug: "preserve", title: "Preserve",
  description: null, category: null, isFavorite: false, rating: null,
  tags: ["synthetic"], createdAt: timestamp, updatedAt: timestamp,
  versions: ["original", "edited"].map((body, index) => ({
    sourceId: "version-" + index, semanticVersion: "1." + index + ".0", body,
    bodyHash: sha256(body), changelog: null, createdAt: timestamp, updatedAt: timestamp,
  })),
};
const stored = JSON.stringify({ prompts: [{ ...source, versions: source.versions.map((version) => ({ ...version, id: version.sourceId })) }] });
const content = serializeBackupDocument(buildBackupDocumentV2([source], timestamp));
const document = parseBackupText(content).document!;
const plan = buildRestorePlan(document, []);
const result = {
  sourceFormat: "2.0", policy: "add-missing-versions", newPrompts: 1, copiedPrompts: 0,
  mergedVersions: 0, skippedPrompts: 0, skippedVersions: 0, invalidRecords: 0,
  warnings: [], integrityResult: "ok", foreignKeyViolationCount: 0,
};
const jsonResponse = (data: unknown): Response => new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });

describe("browser HTTP data preservation", () => {
  let api: typeof PromptApiModule;
  beforeEach(async () => {
    vi.resetModules();
    sessionStorage.clear();
    localStorage.clear();
    localStorage.setItem(storageKey, stored);
    vi.stubGlobal("fetch", vi.fn());
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (
          name: string, _options: unknown,
          callback: (lock: { name: string; mode: "exclusive" }) => unknown,
        ) => callback({ name, mode: "exclusive" }),
      },
    });
    api = await import("../promptApi");
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, "locks"); localStorage.clear(); sessionStorage.clear(); });

  const writes = [
    ["create", (api: typeof PromptApiModule) => api.createPrompt({ slug: "new", title: "New", body: "new", semanticVersion: "1.0.0", tags: [] })],
    ["version", (api: typeof PromptApiModule) => api.addPromptVersion({ promptId: "local-1", body: "next", semanticVersion: "2.0.0" })],
    ["update", (api: typeof PromptApiModule) => api.updatePrompt({ id: "local-1", title: "Changed" })],
    ["delete", (api: typeof PromptApiModule) => api.deletePrompt("local-1")],
    ["restore", (api: typeof PromptApiModule) => api.executeBackupRestore({ content, plan, policy: "add-missing-versions" })],
  ] as const;

  for (const [name, write] of writes) {
    it.each([400, 401, 403, 409, 500, "lost-reply", "malformed-json", "malformed-data"])("never replays " + name + " locally after %s", async (failure) => {
      const fetch = vi.mocked(globalThis.fetch);
      if (failure === "lost-reply") fetch.mockRejectedValue(new TypeError("Connection lost after possible commit"));
      else if (typeof failure === "number") fetch.mockResolvedValue(new Response(JSON.stringify({ error: { code: "REFUSED", message: "Rejected" } }), { status: failure, headers: { "content-type": "application/json" } }));
      else fetch.mockResolvedValue(new Response(failure === "malformed-json" ? "{" : JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } }));
      const save = vi.spyOn(Storage.prototype, "setItem");
      await expect(write(api)).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(save).not.toHaveBeenCalled();
      expect(localStorage.getItem(storageKey)).toBe(stored);
      expect(api.getBrowserStorageSource()).toBe("http");
    });
  }

  it("keeps an in-flight request and subsequent calls on the loaded-page destination", async () => {
    let reject!: (reason: Error) => void;
    vi.mocked(globalThis.fetch).mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
    const pending = api.createPrompt({ slug: "pending", title: "Pending", body: "body", semanticVersion: "1.0.0", tags: [] });
    api.selectBrowserStorageForReload("local");
    expect(api.getBrowserStorageSource()).toBe("http");
    expect(sessionStorage.getItem(selectionKey)).toBe("local");
    reject(new Error("Lost reply"));
    await expect(pending).rejects.toThrow("Lost reply");
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response("unavailable", { status: 500 }));
    await expect(api.listPrompts()).rejects.toThrow();
    expect(localStorage.getItem(storageKey)).toBe(stored);
    vi.resetModules();
    const reloaded = await import("../promptApi");
    expect(reloaded.getBrowserStorageSource()).toBe("local");
    expect(await reloaded.listPromptVersions("local-1")).toHaveLength(2);
  });

  it("propagates failed reads, status and preview without exposing the other library", async () => {
    vi.mocked(globalThis.fetch).mockRejectedValue(new Error("Offline"));
    for (const operation of [() => api.listPrompts(), () => api.searchPrompts({}), () => api.listPromptVersions("local-1"), () => api.getStorageStatus(), () => api.previewBackupRestore(content), () => api.exportVerifiedBackup()]) {
      await expect(operation()).rejects.toThrow("Offline");
    }
    expect(localStorage.getItem(storageKey)).toBe(stored);
  });

  it("exports 101 prompts and all 202 versions through the complete endpoint", async () => {
    const library = Array.from({ length: 101 }, (_, index) => ({ ...source, id: "p-" + index, sourceId: "p-" + index, slug: "prompt-" + index }));
    const full = serializeBackupDocument(buildBackupDocumentV2(library, timestamp));
    vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(full, { headers: { "content-type": "application/json" } }));
    const exported = await api.exportVerifiedBackup();
    expect(exported.verification).toMatchObject({ verified: true, promptCount: 101, versionCount: 202 });
    expect(exported.content).toBe(full);
    expect(await api.getRecoveryLibrary()).toHaveLength(101);
    expect(vi.mocked(globalThis.fetch).mock.calls.every(([url]) => String(url).endsWith("/recovery/export"))).toBe(true);
  });

  it("rejects invalid full export instead of replacing it with local data", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(JSON.stringify({ data: { prompts: [] } })));
    await expect(api.exportVerifiedBackup()).rejects.toThrow(/validation failed/);
    expect(localStorage.getItem(storageKey)).toBe(stored);
  });

  it("obtains the recovery plan from the complete server preview endpoint", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(jsonResponse({ validation: parseBackupText(content), plan }));
    expect((await api.previewBackupRestore(content)).plan).toEqual(plan);
    expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/recovery\/preview$/), expect.objectContaining({ method: "POST", body: JSON.stringify({ content }) }));
  });

  it.each([
    { integrityResult: "unavailable" },
    { invalidRecords: 1 },
    { foreignKeyViolationCount: 1 },
  ])("rejects an unverified HTTP restore result %j without local writes", async (invalidResult) => {
    vi.mocked(globalThis.fetch).mockResolvedValue(jsonResponse({ ...result, ...invalidResult }));
    const save = vi.spyOn(Storage.prototype, "setItem");
    await expect(api.executeBackupRestore({ content, plan, policy: "add-missing-versions" })).rejects.toThrow(/Invalid API restore response/);
    expect(save).not.toHaveBeenCalled();
    expect(localStorage.getItem(storageKey)).toBe(stored);
  });

  it.each(["{", JSON.stringify({ prompts: {} }), JSON.stringify({ prompts: [{ id: "broken", versions: [] }] })])(
    "preserves unreadable local storage instead of creating over it: %s",
    async (raw) => {
      sessionStorage.setItem(selectionKey, "local");
      localStorage.setItem(storageKey, raw);
      vi.resetModules();
      const localApi = await import("../promptApi");
      const save = vi.spyOn(Storage.prototype, "setItem");
      await expect(localApi.createPrompt({ slug: "new", title: "New", body: "body", semanticVersion: "1.0.0", tags: [] })).rejects.toThrow(/could not be read/);
      expect(save).not.toHaveBeenCalled();
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(localStorage.getItem(storageKey)).toBe(raw);
    },
  );

  async function transferPreview(): Promise<PromptApiModule.BrowserTransferPreview & { plan: ReturnType<typeof buildRestorePlan> }> {
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { content: string };
      const validation = parseBackupText(body.content);
      const differentServerVersion = { ...source, id: "server-1", versions: [{ ...source.versions[1], body: "different server body", bodyHash: sha256("different server body") }] };
      return jsonResponse({ validation, plan: buildRestorePlan(validation.document!, [differentServerVersion]) });
    });
    const preview = await api.previewBrowserTransfer();
    expect(preview.plan?.entries[0].kind).toBe("copy-required-conflict");
    expect(preview.validation.versionCount).toBe(2);
    return { ...preview, plan: preview.plan! };
  }

  it("transfers complete history only after explicit preview and preserves local bytes after success", async () => {
    const preview = await transferPreview();
    vi.mocked(globalThis.fetch).mockResolvedValue(jsonResponse({ ...result, policy: "import-as-copy", newPrompts: 0, copiedPrompts: 1 }));
    await expect(api.executeBrowserTransfer({ ...preview, policy: "import-as-copy" })).resolves.toMatchObject({ copiedPrompts: 1 });
    expect(localStorage.getItem(storageKey)).toBe(stored);
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls.at(-1)?.[1]?.body));
    expect(JSON.parse(body.content).prompts[0].versions.map((v: { body: string }) => v.body)).toEqual(["original", "edited"]);
  });

  it.each([409, 500, "lost-reply", "malformed"])("retains source after transfer %s", async (failure) => {
    const preview = await transferPreview();
    if (failure === "lost-reply") vi.mocked(globalThis.fetch).mockRejectedValue(new Error("possible commit"));
    else vi.mocked(globalThis.fetch).mockResolvedValue(new Response("{", { status: typeof failure === "number" ? failure : 200 }));
    await expect(api.executeBrowserTransfer({ ...preview, policy: "import-as-copy" })).rejects.toThrow();
    expect(localStorage.getItem(storageKey)).toBe(stored);
  });

  it("refuses transfer when local history changed after preview", async () => {
    const preview = await transferPreview();
    const changed = JSON.parse(stored);
    changed.prompts[0].versions[0].body = "new local edit";
    localStorage.setItem(storageKey, JSON.stringify(changed));
    vi.mocked(globalThis.fetch).mockClear();
    await expect(api.executeBrowserTransfer({ ...preview, policy: "import-as-copy" })).rejects.toThrow(/changed after preview/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(localStorage.getItem(storageKey)).toBe(JSON.stringify(changed));
  });
});
