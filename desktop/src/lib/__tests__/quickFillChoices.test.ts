import { describe, expect, it } from "vitest";
import {
  QUICK_FILL_CHOICES_KEY, forgetRepositoryChoice, orderedRepositoryChoices,
  pickRepositoryChoice, readQuickFillChoices, rememberRepositoryChoice,
  repositoryChoiceName, rememberedTemplateChoices, toggleFavoriteRepository,
  MAX_REPOSITORIES, MAX_REPOSITORY_IMPORT_LENGTH, previewRepositoryImport, commitRepositoryImport,
} from "../quickFillChoices";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> & { contents: Map<string, string> } {
  const contents = new Map<string, string>();
  return {
    contents,
    getItem(key: string) { return contents.get(key) ?? null; },
    setItem(key: string, value: string) { contents.set(key, value); },
  };
}

describe("Quick Fill #120 local-only repository choices", () => {
  const subject = "Nobodyworld/dev-dependency-governor";
  const tool = "Nobodyworld/demo-command-tools";
  const alternative = "Nobodyworld/demo-workflow";

  it("saves two independent slots, restores per-template values and switches only one", () => {
    const storage = memoryStorage();
    rememberRepositoryChoice(storage, "prompt-1", "subject_repo", subject);
    rememberRepositoryChoice(storage, "prompt-1", "tool_repo", tool);
    rememberRepositoryChoice(storage, "prompt-2", "tool_repo", alternative);
    pickRepositoryChoice(storage, "prompt-1", "tool_repo", alternative);
    const restored = readQuickFillChoices(storage);
    expect(rememberedTemplateChoices(restored, "prompt-1")).toEqual({
      subject_repo: subject, tool_repo: alternative,
    });
    expect(rememberedTemplateChoices(restored, "prompt-2")).toEqual({ tool_repo: alternative });
    expect(restored.repositories).toEqual([subject, tool, alternative]);
    expect(restored.recent[0]).toBe(alternative);
    expect(storage.contents.get(QUICK_FILL_CHOICES_KEY)).not.toContain("Compare {{");
  });

  it("pins favorites, preserves the local catalog and forgets only explicitly selected values", () => {
    const storage = memoryStorage();
    rememberRepositoryChoice(storage, "prompt-1", "subject_repo", subject);
    rememberRepositoryChoice(storage, "prompt-1", "tool_repo", tool);
    rememberRepositoryChoice(storage, "prompt-2", "other", subject);
    toggleFavoriteRepository(storage, subject);
    const pinned = readQuickFillChoices(storage);
    expect(pinned.favorites).toEqual([subject]);
    expect(orderedRepositoryChoices(pinned)[0]).toBe(subject);
    forgetRepositoryChoice(storage, subject);
    const forgotten = readQuickFillChoices(storage);
    expect(forgotten.repositories).toEqual([tool]);
    expect(forgotten.favorites).toEqual([]);
    expect(rememberedTemplateChoices(forgotten, "prompt-1")).toEqual({ tool_repo: tool });
    expect(rememberedTemplateChoices(forgotten, "prompt-2")).toEqual({});
    expect(() => pickRepositoryChoice(storage, "prompt-1", "subject_repo", subject)).toThrow(/not in the saved/);
  });

  it("reviews pinned revisions and renames without rewriting a saved template slot", () => {
    const storage = memoryStorage();
    const first = "a".repeat(40), second = "b".repeat(40);
    const pin = (name: string, sha: string, id = "42"): string => `${id} https://github.com/${name}/commit/${sha}`;
    rememberRepositoryChoice(storage, "t", "subject", "Owner/Old");
    const initial = previewRepositoryImport(storage, pin("Owner/Old", first));
    expect(initial.additions).toEqual([]);
    expect(commitRepositoryImport(storage, initial).references).toHaveLength(1);
    const rename = previewRepositoryImport(storage, pin("Owner/New", second));
    expect(rename.referenceChanges[0].previous?.name).toBe("Owner/Old");
    expect(readQuickFillChoices(storage).references?.[0].name).toBe("Owner/Old");
    const result = commitRepositoryImport(storage, rename);
    expect(result.templates.t.subject).toBe("Owner/Old");
    expect(result.repositories).toEqual(["Owner/Old", "Owner/New"]);
    expect(result.references).toEqual([{ id: "42", name: "Owner/New", commit: second }]);
    for (const ambiguous of [pin("Owner/New", first, "43"),
      pin("Owner/Another", first) + "\n" + pin("Owner/Different", second),
      pin("Owner/Another", first) + "\n" + pin("Owner/Another", second),
      pin("Owner/New", "main")]) {
      const review = previewRepositoryImport(storage, ambiguous);
      expect(review.invalidRows.length).toBeGreaterThan(0);
      expect(() => commitRepositoryImport(storage, review)).toThrow();
      expect(readQuickFillChoices(storage)).toEqual(result);
    }
    expect(forgetRepositoryChoice(storage, "Owner/New").references).toEqual([]);
  });

  it("keeps one-off text and malformed display identities out of saved records", () => {
    const storage = memoryStorage();
    for (const value of ["the governor", "https://github.com/example/repo", "Nobodyworld/{{unsafe}}",
      "../repo", "owner/", "owner/repo path", " owner/repo", "owner/repo/extra"]) {
      expect(repositoryChoiceName(value)).toBeNull();
      expect(() => rememberRepositoryChoice(storage, "prompt-1", "tool_repo", value)).toThrow();
    }
    expect(storage.contents.has(QUICK_FILL_CHOICES_KEY)).toBe(false);
    expect(repositoryChoiceName(tool)).toBe(tool);
  });

  it("refuses corrupted preferences without writing over the originals", () => {
    const storage = memoryStorage();
    storage.contents.set(QUICK_FILL_CHOICES_KEY, '{"schema":"incorrect","repositories":[]}');
    const original = storage.contents.get(QUICK_FILL_CHOICES_KEY);
    expect(() => readQuickFillChoices(storage)).toThrow(/not overwritten/);
    expect(() => rememberRepositoryChoice(storage, "prompt-1", "tool_repo", tool)).toThrow();
    expect(storage.contents.get(QUICK_FILL_CHOICES_KEY)).toBe(original);
  });

  it("fails closed when the browser rejects the preference write", () => {
    const storage = memoryStorage();
    const failing = {
      getItem: storage.getItem,
      setItem: () => { throw new Error("quota"); },
    };
    expect(() => rememberRepositoryChoice(failing, "prompt-1", "subject_repo", subject)).toThrow("quota");
    expect(storage.contents.has(QUICK_FILL_CHOICES_KEY)).toBe(false);
  });

  it("rejects a 33rd remembered slot without corrupting earlier choices", () => {
    const storage = memoryStorage();
    for (let index = 0; index < 32; index++) {
      rememberRepositoryChoice(storage, "prompt-with-many-versions", `slot_${index}`, subject);
    }
    const before = storage.contents.get(QUICK_FILL_CHOICES_KEY);
    expect(() => rememberRepositoryChoice(
      storage, "prompt-with-many-versions", "slot_32", subject,
    )).toThrow(/saved-slot limit/);
    expect(storage.contents.get(QUICK_FILL_CHOICES_KEY)).toBe(before);
  });

  it("does not treat imported template keys and reserved properties as safe identities", () => {
    const storage = memoryStorage();
    expect(() => rememberRepositoryChoice(storage, "__proto__", "subject_repo", subject)).toThrow();
    expect(() => rememberRepositoryChoice(storage, "constructor", "subject_repo", subject)).toThrow();
    expect(() => rememberRepositoryChoice(storage, "prompt-1", "constructor", subject)).toThrow();
    expect(storage.contents.has(QUICK_FILL_CHOICES_KEY)).toBe(false);
  });
});

describe("Quick Fill #154 portfolio catalog", () => {
  it("previews a trimmed CRLF list, deduplicates case-insensitively and appends without changing bindings", () => {
    const storage = memoryStorage();
    rememberRepositoryChoice(storage, "prompt-1", "subject_repo", "Owner/Existing");
    toggleFavoriteRepository(storage, "Owner/Existing");
    const before = readQuickFillChoices(storage);
    const raw = storage.contents.get(QUICK_FILL_CHOICES_KEY);
    const preview = previewRepositoryImport(storage, " owner/existing \r\n Owner/New \r\n\r\nOWNER/NEW\r\nOwner/Other");
    expect(preview.additions).toEqual(["Owner/New", "Owner/Other"]);
    expect(preview.duplicateCount).toBe(2);
    expect(preview.invalidRows).toEqual([]);
    expect(preview.error).toBe("");
    expect(storage.contents.get(QUICK_FILL_CHOICES_KEY)).toBe(raw);
    const result = commitRepositoryImport(storage, preview);
    expect(result).toEqual({ ...before, repositories: ["Owner/Existing", "Owner/New", "Owner/Other"] });
    expect(readQuickFillChoices(storage)).toEqual(result);
  });

  it("refuses an entire invalid batch and leaves existing bytes unchanged", () => {
    const storage = memoryStorage();
    rememberRepositoryChoice(storage, "prompt-1", "subject_repo", "Owner/Existing");
    const before = storage.contents.get(QUICK_FILL_CHOICES_KEY);
    const preview = previewRepositoryImport(storage, "Owner/Valid\nhttps://example.invalid/repo\n\nOwner/..");
    expect(preview.invalidRows).toEqual([2, 4]);
    expect(preview.additions).toEqual(["Owner/Valid"]);
    expect(() => commitRepositoryImport(storage, preview)).toThrow(/invalid line/);
    expect(storage.contents.get(QUICK_FILL_CHOICES_KEY)).toBe(before);
  });

  it("fits the actual 512-name maximum, preserves the v1 record and refuses overflow", () => {
    const storage = memoryStorage();
    const names = Array.from({ length: MAX_REPOSITORIES }, (_, index) =>
      `${"o".repeat(39)}/${"r".repeat(97)}${String(index).padStart(3, "0")}`);
    const preview = previewRepositoryImport(storage, names.join("\n"));
    expect(preview.error).toBe("");
    commitRepositoryImport(storage, preview);
    expect(MAX_REPOSITORIES).toBe(512);
    expect(readQuickFillChoices(storage).repositories).toEqual(names);
    const before = storage.contents.get(QUICK_FILL_CHOICES_KEY);
    expect(() => commitRepositoryImport(storage, previewRepositoryImport(storage, "Owner/Overflow"))).toThrow(/exceed 512/);
    expect(() => rememberRepositoryChoice(storage, "prompt-1", "subject_repo", "Owner/Overflow")).toThrow(/catalog is full/);
    expect(storage.contents.get(QUICK_FILL_CHOICES_KEY)).toBe(before);
    pickRepositoryChoice(storage, "prompt-1", "subject_repo", names[511]);
    expect(rememberedTemplateChoices(readQuickFillChoices(storage), "prompt-1")).toEqual({ subject_repo: names[511] });
  });

  it("accepts maximum valid v1 fields within the serialized limit", () => {
    const storage = memoryStorage();
    const repositories = Array.from({ length: MAX_REPOSITORIES }, (_, i) =>
      `${"o".repeat(39)}/${"r".repeat(97)}${String(i).padStart(3, "0")}`);
    const templates = Object.fromEntries(Array.from({ length: 64 }, (_, i) =>
      [`${"t".repeat(126)}${String(i).padStart(2, "0")}`, Object.fromEntries(
        Array.from({ length: 32 }, (_, j) => [`${"s".repeat(62)}${String(j).padStart(2, "0")}`, repositories[j]]),
      )]));
    const record = { schema: "prompt-vault-quick-fill-choices/1", repositories,
      favorites: repositories, recent: repositories.slice(0, 12), templates };
    storage.contents.set(QUICK_FILL_CHOICES_KEY, JSON.stringify(record));
    expect(readQuickFillChoices(storage)).toEqual(record);
    expect(toggleFavoriteRepository(storage, repositories[511]).favorites).toHaveLength(511);
  });

  it("refuses duplicate-only, blank, oversized and too-many-line batches without writing", () => {
    const storage = memoryStorage();
    rememberRepositoryChoice(storage, "prompt-1", "subject_repo", "Owner/Existing");
    const before = storage.contents.get(QUICK_FILL_CHOICES_KEY);
    for (const raw of ["owner/existing", "\n   ", "x".repeat(MAX_REPOSITORY_IMPORT_LENGTH + 1),
      Array.from({ length: 1025 }, () => "Owner/Name").join("\n")]) {
      const preview = previewRepositoryImport(storage, raw);
      expect(preview.error).not.toBe("");
      expect(() => commitRepositoryImport(storage, preview)).toThrow();
      expect(storage.contents.get(QUICK_FILL_CHOICES_KEY)).toBe(before);
    }
  });

  it("refuses stale previews, corrupted storage and quota failures without losing earlier data", () => {
    const storage = memoryStorage();
    const stale = previewRepositoryImport(storage, "Owner/New");
    rememberRepositoryChoice(storage, "prompt-1", "subject_repo", "Owner/Existing");
    const before = storage.contents.get(QUICK_FILL_CHOICES_KEY);
    expect(() => commitRepositoryImport(storage, stale)).toThrow(/changed since preview/);
    const fresh = previewRepositoryImport(storage, "Owner/New");
    let writes = 0;
    expect(() => commitRepositoryImport({ getItem: storage.getItem, setItem: () => {
      writes++; throw new Error("quota");
    } }, fresh)).toThrow("quota");
    expect(writes).toBe(1);
    expect(storage.contents.get(QUICK_FILL_CHOICES_KEY)).toBe(before);
    storage.contents.set(QUICK_FILL_CHOICES_KEY, "{bad-json");
    expect(() => previewRepositoryImport(storage, "Owner/New")).toThrow(/not overwritten/);
    expect(() => commitRepositoryImport(storage, fresh)).toThrow(/not overwritten/);
    expect(storage.contents.get(QUICK_FILL_CHOICES_KEY)).toBe("{bad-json");
  });
});
