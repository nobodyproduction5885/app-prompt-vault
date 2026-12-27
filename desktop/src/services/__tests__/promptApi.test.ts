// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreatePromptInput } from "../../types/prompt";
import type * as PromptApiModule from "../promptApi";

const STORAGE_KEY = "prompt-vault:inMemoryStore:v1";
const STORAGE_ERROR =
  "Unable to save prompt changes to local browser storage. Check storage availability and try again.";

const createInput = (
  slug: string,
  title: string,
): CreatePromptInput => ({
  slug,
  title,
  body: `${title} body`,
  semanticVersion: "1.0.0",
  tags: ["daily"],
});

function backupContent(slug: string): string {
  return JSON.stringify({
    format: "prompt-vault-backup",
    version: "2.0",
    exportedAt: "2026-07-01T00:00:00.000Z",
    summary: { promptCount: 1, versionCount: 2 },
    prompts: [
      {
        sourceId: "source-prompt",
        slug,
        title: "Recovered browser prompt",
        description: null,
        category: "Recovery",
        isFavorite: true,
        rating: 5,
        tags: ["browser", "recovery"],
        createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-02T00:00:00.000Z",
        versions: [
          {
            sourceId: "source-version-1",
            semanticVersion: "1.0.0",
            body: "Recovered original body",
            changelog: "Initial",
            createdAt: "2026-07-01T00:00:00.000Z",
            updatedAt: "2026-07-01T00:00:00.000Z",
          },
          {
            sourceId: "source-version-2",
            semanticVersion: "1.1.0",
            body: "Recovered second body",
            changelog: "Second",
            createdAt: "2026-07-02T00:00:00.000Z",
            updatedAt: "2026-07-02T00:00:00.000Z",
          },
        ],
      },
    ],
  });
}

describe("promptApi explicit browser-local persistence", () => {
  let api: typeof PromptApiModule;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-29T12:00:00.000Z"));
    vi.resetModules();
    localStorage.clear();
    sessionStorage.setItem("prompt-vault:browser-storage:v1", "local");
    // jsdom has no browser Web Locks; model a cooperating granted lock so all
    // existing real browser-local persistence tests use the mandatory boundary.
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: vi.fn(async (
          name: string,
          options: { mode: string; ifAvailable: boolean },
          callback: (lock: { name: string; mode: "exclusive" } | null) => unknown,
        ) => {
          expect(options).toMatchObject({ mode: "exclusive", ifAvailable: true });
          return callback({ name, mode: "exclusive" });
        }),
      },
    });
    delete (
      window as typeof window & {
        __TAURI_INTERNALS__?: { invoke?: unknown };
      }
    ).__TAURI_INTERNALS__;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("HTTP API unavailable")),
    );
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "debug").mockImplementation(() => undefined);

    api = await import("../promptApi");
    await Promise.resolve();
    await Promise.resolve();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "locks");
    localStorage.clear();
  });

  it("refuses stale create across two independent tabs and permits explicit refresh", async () => {
    await expect(api.listPrompts()).resolves.toEqual([]);
    vi.resetModules();
    const other = await import("../promptApi");
    await expect(other.listPrompts()).resolves.toEqual([]);

    const first = await api.createPrompt(createInput("first", "First"));
    const persisted = localStorage.getItem(STORAGE_KEY);
    await expect(other.createPrompt(createInput("stale", "Stale")))
      .rejects.toThrow(/changed in another tab/);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(persisted);
    expect((await api.listPrompts()).map((prompt) => prompt.id)).toEqual([first.id]);

    // A new explicit read/reload makes the latest library the next baseline.
    await other.listPrompts();
    const second = await other.createPrompt(createInput("second", "Second"));
    expect((await other.listPrompts()).map((prompt) => prompt.id)).toEqual([
      first.id, second.id,
    ]);
    await expect(api.createPrompt(createInput("stale-again", "Stale again")))
      .rejects.toThrow(/changed in another tab/);
  });

  it("blocks stale add-version, update and delete without losing history", async () => {
    const prompt = await api.createPrompt(createInput("preserve", "Preserve"));
    await api.listPromptVersions(prompt.id);

    vi.resetModules();
    const other = await import("../promptApi");
    await other.listPromptVersions(prompt.id);

    await api.addPromptVersion({
      promptId: prompt.id, body: "First tab version", semanticVersion: "1.1.0",
    });
    const verifiedBytes = localStorage.getItem(STORAGE_KEY);
    await expect(other.addPromptVersion({
      promptId: prompt.id, body: "Second tab version", semanticVersion: "1.2.0",
    })).rejects.toThrow(/changed in another tab/);
    await expect(other.updatePrompt({ id: prompt.id, title: "Stale title" }))
      .rejects.toThrow(/changed in another tab/);
    await expect(other.deletePrompt(prompt.id)).rejects.toThrow(/changed in another tab/);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(verifiedBytes);

    await other.listPromptVersions(prompt.id);
    await other.updatePrompt({ id: prompt.id, title: "Reviewed new title" });
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}").prompts[0];
    expect(saved.title).toBe("Reviewed new title");
    expect(saved.versions.map((version: { body: string }) => version.body))
      .toEqual(["Preserve body", "First tab version"]);
    await expect(api.deletePrompt(prompt.id)).rejects.toThrow(/changed in another tab/);
  });

  it("refuses writes when lock ownership is unavailable, busy or denied", async () => {
    const initial = await api.createPrompt(createInput("safe", "Safe"));
    await api.listPrompts();
    const verifiedBytes = localStorage.getItem(STORAGE_KEY);
    const locks = navigator.locks;

    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    await expect(api.createPrompt(createInput("unsafe", "Unsafe")))
      .rejects.toThrow(/require browser Web Locks/);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(verifiedBytes);

    Object.defineProperty(navigator, "locks", { configurable: true, value: {
      request: async (_name: string, _options: unknown,
        callback: (lock: null) => unknown) => callback(null),
    } });
    await expect(api.deletePrompt(initial.id)).rejects.toThrow(/Another Prompt Vault tab/);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(verifiedBytes);

    Object.defineProperty(navigator, "locks", { configurable: true, value: {
      request: async () => { throw new DOMException("Denied", "SecurityError"); },
    } });
    await expect(api.updatePrompt({ id: initial.id, title: "Denied" }))
      .rejects.toThrow();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(verifiedBytes);

    Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
  });

  it("refuses an old restore preview after a different tab commits", async () => {
    const initial = await api.createPrompt(createInput("current", "Current"));
    const content = backupContent("new-backup");
    const preview = await api.previewBackupRestore(content);
    expect(preview.plan).toBeDefined();

    vi.resetModules();
    const other = await import("../promptApi");
    await other.listPrompts();
    await other.addPromptVersion({
      promptId: initial.id, body: "Concurrent version", semanticVersion: "1.1.0",
    });
    const actual = localStorage.getItem(STORAGE_KEY);
    await expect(api.executeBackupRestore({
      content, plan: preview.plan!, policy: "skip-existing",
    })).rejects.toThrow(/changed in another tab/);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(actual);
  });

  it("exports full history for a 101-prompt, 202-version browser-local library", async () => {
    const now = "2026-10-29T10:00:00.000Z";
    const prompts = Array.from({ length: 101 }, (_, index) => {
      const versions = ["original", "edited"].map((text, versionIndex) => ({
        id: "v-" + index + "-" + versionIndex,
        semanticVersion: "1." + versionIndex + ".0",
        body: index + ":" + text,
        changelog: null,
        createdAt: now,
        updatedAt: now,
      }));
      return {
        id: "p-" + index, slug: "prompt-" + index, title: "Prompt " + index,
        tags: [], category: undefined, description: undefined, rating: null,
        isFavorite: false, createdAt: now, updatedAt: now,
        versions, latestVersion: versions[1],
      };
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ prompts }));
    await expect(api.listPrompts()).resolves.toHaveLength(101);
    const exported = await api.exportVerifiedBackup(now);
    expect(exported.verification).toMatchObject({
      verified: true, promptCount: 101, versionCount: 202,
    });
    const doc = JSON.parse(exported.content);
    expect(doc.summary).toEqual({ promptCount: 101, versionCount: 202 });
    expect(doc.prompts.every((prompt: { versions: unknown[] }) =>
      prompt.versions.length === 2)).toBe(true);
    expect(localStorage.getItem(STORAGE_KEY))
      .toBe(JSON.stringify({ prompts }));
  });

  it("retains every local version across reconnect without automatic promotion", async () => {
    const prompt = await api.createPrompt({ ...createInput("reconnect", "Reconnect"), category: "Synthetic" });
    await api.addPromptVersion({ promptId: prompt.id, body: "Second complete version", semanticVersion: "1.1.0" });
    await api.updatePrompt({ id: prompt.id, category: null });
    const before = localStorage.getItem(STORAGE_KEY);
    const fetch = vi.fn(async () => new Response(JSON.stringify({ data: { prompts: [{ slug: "reconnect", latestVersion: { semanticVersion: "1.1.0", body: "Different server body" } }] } }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(15000);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(before);
    expect(await api.listPromptVersions(prompt.id)).toHaveLength(2);
    expect(fetch).not.toHaveBeenCalled();
  });


  it("refuses blocked browser-local reads without treating the previous library as empty", async () => {
    const original = await api.createPrompt(createInput("protected", "Protected"));
    const before = localStorage.getItem(STORAGE_KEY);
    const actualGetItem = Storage.prototype.getItem;
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage, key: string,
    ) {
      if (key === STORAGE_KEY) throw new DOMException("Access refused", "SecurityError");
      return actualGetItem.call(this, key);
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    try {
      await expect(api.listPrompts()).rejects.toThrow(/Browser-local data could not be read/);
      await expect(api.searchPrompts({ text: "Protected" }))
        .rejects.toThrow(/Browser-local data could not be read/);
      await expect(api.exportVerifiedBackup())
        .rejects.toThrow(/Browser-local data could not be read/);
      await expect(api.createPrompt(createInput("blocked", "Blocked")))
        .rejects.toThrow(/Browser-local data could not be read/);
      await expect(api.deletePrompt(original.id))
        .rejects.toThrow(/Browser-local data could not be read/);
      expect(setItem).not.toHaveBeenCalled();
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
    expect(localStorage.getItem(STORAGE_KEY)).toBe(before);
    await expect(api.listPrompts()).resolves.toEqual([
      expect.objectContaining({ id: original.id, title: "Protected" }),
    ]);
  });

  it("reads historical nullable metadata without rewriting any saved bytes", async () => {
    const original = await api.createPrompt(createInput("legacy", "Legacy"));
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as {
      prompts: Array<Record<string, unknown>>;
    };
    saved.prompts[0].description = null;
    saved.prompts[0].category = null;
    saved.prompts[0].isFavorite = null;
    delete saved.prompts[0].latestVersion;
    const legacyBytes = JSON.stringify(saved);
    localStorage.setItem(STORAGE_KEY, legacyBytes);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    vi.resetModules();
    const legacy = await import("../promptApi");
    await expect(legacy.listPrompts()).resolves.toEqual([
      expect.objectContaining({
        title: "Legacy", description: null, category: null, isFavorite: null,
        latestVersion: original.latestVersion,
      }),
    ]);
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(legacyBytes);
  });

  it.each([
    "non-string tag",
    "invalid stored version ID",
    "invalid stored version timestamp",
    "malformed latest version",
    "wrong-type metadata",
  ])("preserves deeply malformed local bytes without offering a write: %s", async (failure) => {
    await api.createPrompt(createInput("original", "Original"));
    const validBytes = localStorage.getItem(STORAGE_KEY);
    const candidate = JSON.parse(validBytes!) as {
      prompts: Array<{
        tags: unknown[];
        versions: Array<Record<string, unknown>>;
        latestVersion?: Record<string, unknown>;
        isFavorite?: unknown;
      }>;
    };
    const prompt = candidate.prompts[0];
    if (failure === "non-string tag") prompt.tags.push({ label: "not a string" });
    if (failure === "invalid stored version ID") prompt.versions[0].id = 42;
    if (failure === "invalid stored version timestamp") prompt.versions[0].updatedAt = null;
    if (failure === "malformed latest version") prompt.latestVersion!.body = { value: "wrong type" };
    if (failure === "wrong-type metadata") prompt.isFavorite = "yes";
    const corruptedBytes = JSON.stringify(candidate);
    localStorage.setItem(STORAGE_KEY, corruptedBytes);
    vi.resetModules();
    const reloaded = await import("../promptApi");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    await expect(reloaded.listPrompts()).rejects.toThrow(/could not be read/);
    await expect(reloaded.createPrompt(createInput("new", "New")))
      .rejects.toThrow(/could not be read/);
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(corruptedBytes);

    // This is deliberate synthetic-fixture replacement, not an app repair.
    localStorage.setItem(STORAGE_KEY, validBytes!);
    await expect(reloaded.listPrompts()).resolves.toHaveLength(1);
  });

  it("rolls back metadata, tags and timestamp on a quota-denied update", async () => {
    const original = await api.createPrompt(createInput("quota", "Quota"));
    const before = localStorage.getItem(STORAGE_KEY);
    const notifications: boolean[] = [];
    const unsubscribe = api.subscribeFallback((active) => notifications.push(active));
    notifications.length = 0;
    vi.setSystemTime(new Date("2026-07-30T12:00:00.000Z"));
    const setItem = vi.spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => { throw new DOMException("Quota exceeded", "QuotaExceededError"); });
    try {
      await expect(api.updatePrompt({
        id: original.id, title: "Never persisted", tags: ["different"], isFavorite: true,
      })).rejects.toThrow(STORAGE_ERROR);
      expect(setItem).toHaveBeenCalledExactlyOnceWith(STORAGE_KEY, expect.any(String));
      expect(notifications).toEqual([]);
    } finally {
      setItem.mockRestore();
      unsubscribe();
    }
    expect(localStorage.getItem(STORAGE_KEY)).toBe(before);
    await expect(api.listPrompts()).resolves.toEqual([
      expect.objectContaining({
        id: original.id, title: "Quota", tags: ["daily"], isFavorite: false,
        updatedAt: original.updatedAt, latestVersion: original.latestVersion,
      }),
    ]);
  });

  it("rejects failed creation, restores inventory order, and emits no success notification", async () => {
    const first = await api.createPrompt(createInput("first", "First"));
    const second = await api.createPrompt(createInput("second", "Second"));
    const notifications: boolean[] = [];
    const unsubscribe = api.subscribeFallback((active) => {
      notifications.push(active);
    });
    notifications.length = 0;

    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage full");
      });

    await expect(
      api.createPrompt(createInput("failed", "Failed")),
    ).rejects.toThrow(STORAGE_ERROR);
    expect(notifications).toEqual([]);

    setItem.mockRestore();
    await expect(api.listPrompts()).resolves.toEqual([
      expect.objectContaining({ id: first.id, title: "First" }),
      expect.objectContaining({ id: second.id, title: "Second" }),
    ]);
    expect(
      JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}").prompts,
    ).toHaveLength(2);
    unsubscribe();
  });

  it("rejects failed add-version and restores versions, latest version, and timestamp", async () => {
    const prompt = await api.createPrompt(createInput("versioned", "Versioned"));
    const previousVersions = await api.listPromptVersions(prompt.id);
    const previousPrompt = (await api.listPrompts()).find(
      (candidate) => candidate.id === prompt.id,
    );
    const notifications: boolean[] = [];
    const unsubscribe = api.subscribeFallback((active) => {
      notifications.push(active);
    });
    notifications.length = 0;
    vi.setSystemTime(new Date("2026-07-30T12:00:00.000Z"));

    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage full");
      });

    await expect(
      api.addPromptVersion({
        promptId: prompt.id,
        body: "non-durable version",
        semanticVersion: "1.1.0",
      }),
    ).rejects.toThrow(STORAGE_ERROR);
    expect(notifications).toEqual([]);

    setItem.mockRestore();
    await expect(api.listPromptVersions(prompt.id)).resolves.toEqual(
      previousVersions,
    );
    const restoredPrompt = (await api.listPrompts()).find(
      (candidate) => candidate.id === prompt.id,
    );
    expect(restoredPrompt?.latestVersion).toEqual(
      previousPrompt?.latestVersion,
    );
    expect(restoredPrompt?.updatedAt).toBe(previousPrompt?.updatedAt);
    unsubscribe();
  });

  it("rejects failed deletion and restores the prompt at its original index", async () => {
    const first = await api.createPrompt(createInput("first", "First"));
    const second = await api.createPrompt(createInput("second", "Second"));
    const third = await api.createPrompt(createInput("third", "Third"));
    const notifications: boolean[] = [];
    const unsubscribe = api.subscribeFallback((active) => {
      notifications.push(active);
    });
    notifications.length = 0;

    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage full");
      });

    await expect(api.deletePrompt(second.id)).rejects.toThrow(STORAGE_ERROR);
    expect(notifications).toEqual([]);

    setItem.mockRestore();
    await expect(
      api.listPrompts().then((prompts) => prompts.map(({ id }) => id)),
    ).resolves.toEqual([first.id, second.id, third.id]);
    unsubscribe();
  });

  it("retains successful create, add-version, and delete fallback behavior", async () => {
    const notifications: boolean[] = [];
    const unsubscribe = api.subscribeFallback((active) => {
      notifications.push(active);
    });
    notifications.length = 0;

    const prompt = await api.createPrompt(createInput("durable", "Durable"));
    expect(notifications).toEqual([true]);
    notifications.length = 0;

    await api.addPromptVersion({
      promptId: prompt.id,
      body: "durable second version",
      semanticVersion: "1.1.0",
    });
    expect(notifications).toEqual([true]);
    await expect(api.listPromptVersions(prompt.id)).resolves.toHaveLength(2);
    notifications.length = 0;

    await expect(api.deletePrompt(prompt.id)).resolves.toBeUndefined();
    expect(notifications).toEqual([true]);
    expect(
      JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}").prompts,
    ).toEqual([]);
    unsubscribe();
  });

  it("previews without mutation and persists a complete browser restore once", async () => {
    const content = backupContent("browser-recovery");
    const preview = await api.previewBackupRestore(content);
    expect(preview.validation).toMatchObject({
      valid: true,
      promptCount: 1,
      versionCount: 2,
    });
    expect(preview.plan?.entries[0].kind).toBe("new-prompt");
    expect(await api.listPrompts()).toEqual([]);

    await expect(
      api.executeBackupRestore({
        content,
        plan: preview.plan!,
        policy: "skip-existing",
      }),
    ).resolves.toMatchObject({
      newPrompts: 1,
      integrityResult: "unavailable",
    });
    const [restored] = await api.listPrompts();
    expect(restored).toMatchObject({
      slug: "browser-recovery",
      isFavorite: true,
      rating: 5,
      tags: ["browser", "recovery"],
      latestVersion: { body: "Recovered second body" },
    });
    await expect(api.listPromptVersions(restored.id)).resolves.toHaveLength(2);
  });

  it("restores the complete browser snapshot when final persistence fails", async () => {
    const existing = await api.createPrompt(createInput("existing", "Existing"));
    const content = backupContent("failed-browser-recovery");
    const preview = await api.previewBackupRestore(content);
    const before = localStorage.getItem(STORAGE_KEY);
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage full");
      });

    await expect(
      api.executeBackupRestore({
        content,
        plan: preview.plan!,
        policy: "skip-existing",
      }),
    ).rejects.toThrow(STORAGE_ERROR);
    setItem.mockRestore();
    expect(localStorage.getItem(STORAGE_KEY)).toBe(before);
    const prompts = await api.listPrompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0].id).toBe(existing.id);
  });
});
