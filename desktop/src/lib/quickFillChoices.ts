/**
 * #120: opt-in, browser-local display choices. This is NOT a trusted GitHub
 * repository registry, alias authority, credential store, or prompt-content store.
 * No Prompt Vault API write or organization standard mutation is performed here.
 */
export const QUICK_FILL_CHOICES_KEY = "prompt-vault:quick-fill-choices:v1";
const SCHEMA = "prompt-vault-quick-fill-choices/1";
// #154: bounded portfolio-scale catalog, retaining the existing v1 record shape.
export const MAX_REPOSITORIES = 512;
export const MAX_REPOSITORY_IMPORT_LENGTH = 96 * 1024;
const MAX_IMPORT_ROWS = 1024;
const MAX_RECENT = 12;
const MAX_TEMPLATES = 64;
const MAX_SLOTS = 32;
// ASCII display names/IDs: covers 512 maximum-length names + favorites,
// 12 recent entries and 64 templates with 32 maximum-length slots each.
const MAX_SERIALIZED_LENGTH = 768 * 1024;
const TEMPLATE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SLOT_ID = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPOSITORY = /^[A-Za-z0-9._-]{1,100}$/;

export interface RepositoryReference {
  readonly id: string;
  readonly name: string;
  readonly commit: string;
}

const REPOSITORY_ID = /^[1-9]\d{0,19}$/;
const COMMIT = /^[0-9a-f]{40}$/;

export interface QuickFillChoiceStore {
  readonly schema: typeof SCHEMA;
  readonly repositories: readonly string[];
  readonly references?: readonly RepositoryReference[];
  readonly favorites: readonly string[];
  readonly recent: readonly string[];
  readonly templates: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

type ChoiceStorage = Pick<Storage, "getItem" | "setItem">;

function invalid(): never {
  throw new Error("Saved Quick Fill choices are invalid; existing storage was not overwritten.");
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A canonical-looking display label, not proof that a GitHub repo exists. */
export function repositoryChoiceName(raw: string): string | null {
  if (typeof raw !== "string" || raw.length > 160) return null;
  const candidate = raw.trim();
  if (candidate !== raw || candidate.includes("{{") || candidate.includes("}}")) return null;
  const parts = candidate.split("/");
  if (parts.length !== 2 || !OWNER.test(parts[0]) || !REPOSITORY.test(parts[1])) return null;
  if (parts[1] === "." || parts[1] === "..") return null;
  return candidate;
}

function validTemplate(templateId: string, slot: string): void {
  if (!TEMPLATE_ID.test(templateId) || !SLOT_ID.test(slot) ||
      ["__proto__", "constructor", "prototype"].includes(slot) ||
      ["__proto__", "constructor", "prototype"].includes(templateId)) {
    throw new Error("Invalid template identity or variable slot.");
  }
}

function empty(): QuickFillChoiceStore {
  return { schema: SCHEMA, repositories: [], favorites: [], recent: [], templates: Object.create(null) };
}

function checkedArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value) || value.length > max ||
      value.some((entry) => typeof entry !== "string" || !repositoryChoiceName(entry))) invalid();
  const entries = value as string[];
  if (new Set(entries.map((entry) => entry.toLowerCase())).size !== entries.length) invalid();
  return entries;
}

export function readQuickFillChoices(storage: ChoiceStorage): QuickFillChoiceStore {
  return parseQuickFillChoices(storage.getItem(QUICK_FILL_CHOICES_KEY));
}

function parseQuickFillChoices(raw: string | null): QuickFillChoiceStore {
  if (raw === null) return empty();
  if (raw.length > MAX_SERIALIZED_LENGTH) invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(raw) as unknown; }
  catch { invalid(); }
  if (!record(parsed) || parsed.schema !== SCHEMA || !record(parsed.templates)) invalid();
  const repositories = checkedArray(parsed.repositories, MAX_REPOSITORIES);
  const favorites = checkedArray(parsed.favorites, MAX_REPOSITORIES);
  const recent = checkedArray(parsed.recent, MAX_RECENT);
  const all = new Set(repositories.map((entry) => entry.toLowerCase()));
  if ([...favorites, ...recent].some((entry) => !all.has(entry.toLowerCase()))) invalid();

  const entries = Object.entries(parsed.templates);
  if (entries.length > MAX_TEMPLATES) invalid();
  const templates = Object.create(null) as Record<string, Record<string, string>>;
  for (const [templateId, slots] of entries) {
    if (!record(slots) || Object.keys(slots).length > MAX_SLOTS) invalid();
    const result = Object.create(null) as Record<string, string>;
    for (const [slot, value] of Object.entries(slots)) {
      validTemplate(templateId, slot);
      if (typeof value !== "string" || !all.has(value.toLowerCase())) invalid();
      result[slot] = value;
    }
    templates[templateId] = result;
  }
  if (parsed.references === undefined) return { schema: SCHEMA, repositories, favorites, recent, templates };
  if (!Array.isArray(parsed.references) || parsed.references.length > repositories.length) invalid();
  const ids = new Set<string>(), names = new Set<string>();
  const references = parsed.references.map((ref): RepositoryReference => {
    if (!record(ref) || typeof ref.id !== "string" || !REPOSITORY_ID.test(ref.id) ||
        typeof ref.name !== "string" || !repositories.includes(ref.name) ||
        typeof ref.commit !== "string" || !COMMIT.test(ref.commit) ||
        ids.has(ref.id) || names.has(ref.name.toLowerCase())) invalid();
    ids.add(ref.id);
    names.add(ref.name.toLowerCase());
    return { id: ref.id, name: ref.name, commit: ref.commit };
  });
  return { schema: SCHEMA, repositories, favorites, recent, templates, references };
}

function serializeChoices(next: QuickFillChoiceStore): string {
  const serialized = JSON.stringify(next);
  if (serialized.length > MAX_SERIALIZED_LENGTH) throw new Error("Saved repository choices have reached their local size limit.");
  return serialized;
}

function commit(storage: ChoiceStorage, next: QuickFillChoiceStore): QuickFillChoiceStore {
  storage.setItem(QUICK_FILL_CHOICES_KEY, serializeChoices(next));
  return next;
}

function findChoice(choices: readonly string[], target: string): string | undefined {
  return choices.find((entry) => entry.toLowerCase() === target.toLowerCase());
}

function picked(current: QuickFillChoiceStore, templateId: string, slot: string, choice: string): QuickFillChoiceStore {
  validTemplate(templateId, slot);
  const templates = { ...current.templates };
  if (!Object.hasOwn(templates, templateId) && Object.keys(templates).length >= MAX_TEMPLATES) {
    throw new Error("The saved-template choice limit was reached.");
  }
  const original = current.templates[templateId] ?? {};
  if (!Object.hasOwn(original, slot) && Object.keys(original).length >= MAX_SLOTS) {
    throw new Error("This template has reached the saved-slot limit.");
  }
  templates[templateId] = { ...original, [slot]: choice };
  return {
    ...current,
    templates,
    recent: [choice, ...current.recent.filter((entry) => entry.toLowerCase() !== choice.toLowerCase())].slice(0, MAX_RECENT),
  };
}

export interface RepositoryImportPreview {
  readonly input: string;
  readonly baseline: string | null;
  readonly additions: readonly string[];
  readonly referenceChanges: readonly { previous?: RepositoryReference; next: RepositoryReference }[];
  readonly duplicateCount: number;
  readonly invalidRows: readonly number[];
  readonly error: string;
}

/** Preview one plain owner/repository name per line. No storage writes or slot changes. */
export function previewRepositoryImport(storage: ChoiceStorage, input: string): RepositoryImportPreview {
  const baseline = storage.getItem(QUICK_FILL_CHOICES_KEY);
  const current = parseQuickFillChoices(baseline);
  const additions: string[] = [], invalidRows: number[] = [];
  const referenceChanges: { previous?: RepositoryReference; next: RepositoryReference }[] = [];
  const byId = new Map(current.references?.map((ref) => [ref.id, ref]));
  const byName = new Map(current.references?.map((ref) => [ref.name.toLowerCase(), ref.id]));
  const incoming = new Map<string, RepositoryReference>();
  let duplicateCount = 0;
  const finish = (error: string): RepositoryImportPreview => ({
    input, baseline, additions, referenceChanges, duplicateCount, invalidRows, error,
  });
  if (input.length > MAX_REPOSITORY_IMPORT_LENGTH) return finish("Paste exceeds the import text limit. Split the list and review each batch.");
  const rows = input.split(/\r\n|\n|\r/);
  if (rows.length > MAX_IMPORT_ROWS) return finish("Paste exceeds 1,024 lines. Split the list and review each batch.");
  const seen = new Map(current.repositories.map((name) => [name.toLowerCase(), name]));
  rows.forEach((row, index) => {
    const trimmed = row.trim();
    if (!trimmed) return;
    const pinned = /^([1-9]\d{0,19})[ \t]+https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/commit\/([0-9a-f]{40})$/.exec(trimmed);
    const name = repositoryChoiceName(pinned ? pinned[2] : trimmed);
    if (!name) { invalidRows.push(index + 1); return; }
    const key = name.toLowerCase();
    const display = seen.get(key) ?? name;
    if (pinned) {
      const [, id, , commit] = pinned;
      const previous = byId.get(id);
      const earlier = incoming.get(id);
      if ((byName.has(key) && byName.get(key) !== id) ||
          (earlier && (earlier.name !== display || earlier.commit !== commit))) {
        invalidRows.push(index + 1);
        return;
      }
      const next = { id, name: display, commit };
      if (!earlier && (previous?.name !== display || previous.commit !== commit)) {
        referenceChanges.push({ previous, next });
      }
      incoming.set(id, next);
      byName.set(key, id);
    }
    if (seen.has(key)) { duplicateCount++; return; }
    seen.set(key, name);
    additions.push(name);
  });
  if (invalidRows.length) return finish("Correct every invalid line before adding repositories.");
  if (current.repositories.length + additions.length > MAX_REPOSITORIES) {
    return finish(`The catalog would exceed ${MAX_REPOSITORIES} repositories. Review a smaller batch.`);
  }
  if (!additions.length && !referenceChanges.length) return finish("No new repository names to add.");
  try { serializeChoices(importedChoices(current, additions, referenceChanges)); }
  catch { return finish("Saved repository choices would exceed their local size limit."); }
  return finish("");
}

function importedChoices(current: QuickFillChoiceStore, additions: readonly string[],
  changes: RepositoryImportPreview["referenceChanges"]): QuickFillChoiceStore {
  const repositories = [...current.repositories, ...additions];
  if (!changes.length) return { ...current, repositories };
  const references = new Map(current.references?.map((ref) => [ref.id, ref]));
  for (const { next } of changes) references.set(next.id, next);
  return { ...current, repositories, references: [...references.values()] };
}

/** Revalidate inspected input and refuse a changed baseline before one local write.
 * This is not a cross-tab transaction or authenticated repository discovery.
 */
export function commitRepositoryImport(
  storage: ChoiceStorage, reviewed: RepositoryImportPreview,
): QuickFillChoiceStore {
  const fresh = previewRepositoryImport(storage, reviewed.input);
  if (fresh.baseline !== reviewed.baseline) {
    throw new Error("Saved repositories changed since preview. Review the import again.");
  }
  if (fresh.error) throw new Error(fresh.error);
  const current = parseQuickFillChoices(fresh.baseline);
  return commit(storage, importedChoices(current, fresh.additions, fresh.referenceChanges));
}

/** Explicitly save a typed repository display choice and bind only its one slot. */
export function rememberRepositoryChoice(
  storage: ChoiceStorage, templateId: string, slot: string, candidate: string,
): QuickFillChoiceStore {
  validTemplate(templateId, slot);
  const name = repositoryChoiceName(candidate);
  if (!name) throw new Error("Use a plain owner/repository name to save this choice.");
  const current = readQuickFillChoices(storage);
  const existing = findChoice(current.repositories, name);
  if (!existing && current.repositories.length >= MAX_REPOSITORIES) {
    throw new Error("Saved repository catalog is full. Forget an unused choice first.");
  }
  const next = picked({
    ...current,
    repositories: existing ? current.repositories : [...current.repositories, name],
  }, templateId, slot, existing ?? name);
  return commit(storage, next);
}

/** Selection never modifies or implicitly binds another template variable. */
export function pickRepositoryChoice(
  storage: ChoiceStorage, templateId: string, slot: string, candidate: string,
): QuickFillChoiceStore {
  validTemplate(templateId, slot);
  const current = readQuickFillChoices(storage);
  const existing = findChoice(current.repositories, candidate);
  if (!existing) throw new Error("This repository is not in the saved local catalog.");
  return commit(storage, picked(current, templateId, slot, existing));
}

export function toggleFavoriteRepository(
  storage: ChoiceStorage, candidate: string,
): QuickFillChoiceStore {
  const current = readQuickFillChoices(storage);
  const existing = findChoice(current.repositories, candidate);
  if (!existing) throw new Error("Cannot favorite an unsaved repository.");
  const present = current.favorites.some((choice) => choice.toLowerCase() === existing.toLowerCase());
  const favorites = present
    ? current.favorites.filter((choice) => choice.toLowerCase() !== existing.toLowerCase())
    : [...current.favorites, existing];
  return commit(storage, { ...current, favorites });
}

export function forgetRepositoryChoice(
  storage: ChoiceStorage, candidate: string,
): QuickFillChoiceStore {
  const current = readQuickFillChoices(storage);
  const existing = findChoice(current.repositories, candidate);
  if (!existing) throw new Error("Cannot forget an unknown saved repository.");
  const keep = (value: string): boolean => value.toLowerCase() !== existing.toLowerCase();
  const templates = Object.create(null) as Record<string, Record<string, string>>;
  for (const [templateId, slots] of Object.entries(current.templates)) {
    const entries = Object.entries(slots).filter(([, value]) => keep(value));
    if (entries.length) templates[templateId] = Object.fromEntries(entries);
  }
  return commit(storage, {
    ...current, templates,
    ...(current.references && { references: current.references.filter((ref) => keep(ref.name)) }),
    repositories: current.repositories.filter(keep),
    favorites: current.favorites.filter(keep),
    recent: current.recent.filter(keep),
  });
}

export function orderedRepositoryChoices(store: QuickFillChoiceStore): string[] {
  const favorites = new Set(store.favorites.map((name) => name.toLowerCase()));
  const recent = new Map(store.recent.map((name, index) => [name.toLowerCase(), index]));
  const group = (name: string): number => favorites.has(name) ? 0 : recent.has(name) ? 1 : 2;
  return [...store.repositories].sort((a, b) => {
    const first = a.toLowerCase(), second = b.toLowerCase();
    return group(first) - group(second) || (recent.get(first) ?? -1) - (recent.get(second) ?? -1);
  });
}

export function rememberedTemplateChoices(
  store: QuickFillChoiceStore, templateId: string,
): Record<string, string> {
  if (!TEMPLATE_ID.test(templateId)) return {};
  return { ...(store.templates[templateId] ?? {}) };
}
