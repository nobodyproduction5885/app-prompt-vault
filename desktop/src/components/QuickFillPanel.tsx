import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { extractTemplateVariables, renderTemplate } from "../../../src/domain/templating";
import {
  forgetRepositoryChoice, orderedRepositoryChoices, pickRepositoryChoice,
  readQuickFillChoices, rememberedTemplateChoices, rememberRepositoryChoice,
  repositoryChoiceName, toggleFavoriteRepository, type QuickFillChoiceStore,
  commitRepositoryImport, previewRepositoryImport, MAX_REPOSITORIES, type RepositoryImportPreview,
} from "../lib/quickFillChoices";

interface Props {
  readonly title: string;
  readonly body: string;
  /** Stable prompt ID; local choices never contain or key on the prompt body. */
  readonly templateId?: string;
  readonly onCopy: (filled: string) => Promise<void>;
  readonly onClose: () => void;
}

const MAX_VALUE_LENGTH = 1000;
const MAX_TEMPLATE_LENGTH = 50_000;
const MAX_SLOTS = 32;
const MAX_VISIBLE_CHOICES = 8;
const CATALOG_PAGE_SIZE = 12;
const windowsClipboard = typeof navigator !== "undefined" && navigator.platform.startsWith("Win");
const builtins = new Set(["now", "today", "date", "time", "uuid"]);

interface ChoicePage {
  items: string[];
  page: number;
  start: number;
  total: number;
}

function choicePage(choices: readonly string[], query: string, requestedPage: number, size: number): ChoicePage {
  const needle = query.trim().toLowerCase();
  const matches = choices.filter((repo) => repo.toLowerCase().includes(needle));
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(matches.length / size) - 1));
  const start = page * size;
  return { items: matches.slice(start, start + size), page, start, total: matches.length };
}

function ChoicePager({ result, label, disabled, onPage }: {
  result: ChoicePage;
  label: string;
  disabled: boolean;
  onPage: (page: number) => void;
}): React.JSX.Element {
  const end = result.start + result.items.length;
  return (
    <div className="library-quick-fill__pager">
      <span aria-live="polite">{result.total
        ? `${result.start + 1}–${end} of ${result.total}` : "No matching repositories."}</span>
      {(result.page > 0 || end < result.total) && (
        <>
          <button type="button" className="secondary-action"
            aria-label={`Previous repositories for ${label}`}
            disabled={disabled || result.page === 0} onClick={() => onPage(result.page - 1)}>Previous</button>
          <button type="button" className="secondary-action"
            aria-label={`Next repositories for ${label}`}
            disabled={disabled || end >= result.total} onClick={() => onPage(result.page + 1)}>Next</button>
        </>
      )}
    </div>
  );
}

/**
 * Explicit clipboard-only expansion. Saved repo names are opt-in local DISPLAY
 * choices, never authenticated GitHub identities or authority to execute.
 * Typing and copying alone do not change the choice store or saved prompts.
 */
export function QuickFillPanel({ title, body, templateId, onCopy, onClose }: Props): React.JSX.Element {
  const baseId = useId();
  const firstInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLTextAreaElement>(null);
  const initialChoices = useMemo((): { store: QuickFillChoiceStore | null; error: string } => {
    if (!templateId) return { store: null, error: "" };
    try { return { store: readQuickFillChoices(localStorage), error: "" }; }
    catch { return { store: null, error: "Saved choices could not be read. Existing preferences were not overwritten." }; }
  }, [templateId]);
  const [saved, setSaved] = useState<QuickFillChoiceStore | null>(initialChoices.store);
  const [choiceError, setChoiceError] = useState(initialChoices.error);
  const [values, setValues] = useState<Record<string, string>>(
    () => templateId && initialChoices.store ? rememberedTemplateChoices(initialChoices.store, templateId) : {},
  );
  const [searches, setSearches] = useState<Record<string, string>>({});
  const [pages, setPages] = useState<Record<string, number>>({});
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogPage, setCatalogPage] = useState(0);
  const [importText, setImportText] = useState("");
  const [importPreview, setImportPreview] = useState<RepositoryImportPreview | null>(null);
  const [importNotice, setImportNotice] = useState("");
  const [copying, setCopying] = useState(false);
  const source = useMemo(() => ({ title, body, templateId }), [title, body, templateId]);
  const currentSource = useRef<typeof source | null>(source);
  const copyPending = useRef(false);
  const [feedback, setFeedback] = useState<{ source: typeof source; message: string } | null>(null);
  useLayoutEffect(() => {
    currentSource.current = source;
    return () => { currentSource.current = null; };
  }, [source]);

  const slots = useMemo(() => extractTemplateVariables(body), [body]);
  const savedChoices = useMemo(() => saved ? orderedRepositoryChoices(saved) : [], [saved]);
  const catalog = choicePage(savedChoices, catalogSearch, catalogPage, CATALOG_PAGE_SIZE);
  useEffect(() => { firstInput.current?.focus(); }, []);
  const output = useMemo(() => {
    if (body.length > MAX_TEMPLATE_LENGTH || slots.length > MAX_SLOTS) {
      return { preview: "", missing: slots, error: "Template exceeds Quick Fill limits." };
    }
    const provided = Object.fromEntries(
      Object.entries(values)
        .filter(([, value]) => value.trim().length > 0)
        .map(([name, value]) => [name, value]),
    );
    if (Object.values(provided).some((value) =>
      value.length > MAX_VALUE_LENGTH || value.includes("{{") || value.includes("}}"))) {
      return { preview: "", missing: [], error: "Values must be plain text without template markers." };
    }
    try {
      const result = renderTemplate(body, provided);
      // The Windows plain-text clipboard serializes line breaks as CRLF.
      const preview = windowsClipboard ? result.rendered.replace(/\r\n?|\n/g, "\r\n") : result.rendered;
      const tooLong = preview.length > MAX_TEMPLATE_LENGTH;
      const leftover = preview.includes("{{") || preview.includes("}}");
      return {
        preview,
        missing: result.missingVariables,
        error: tooLong ? "Filled prompt is too long." :
          leftover ? "Unresolved markers remain; review this template before copying." : "",
      };
    } catch {
      return { preview: "", missing: [], error: "Template could not be rendered on this host." };
    }
  }, [body, slots, values]);
  const lineEndingHintId = windowsClipboard && output.preview.includes("\n")
    ? `${baseId}-line-endings` : undefined;
  const ready = slots.length > 0 && !output.error && output.missing.length === 0 &&
    Boolean(output.preview.trim()) && !copying;

  function updateSaved(operation: () => QuickFillChoiceStore, slot?: string): boolean {
    if (!templateId || copyPending.current) return false;
    try {
      const updated = operation();
      setSaved(updated);
      setChoiceError("");
      setImportPreview(null);
      setImportNotice("");
      if (slot !== undefined) {
        const binding = updated.templates[templateId][slot];
        setValues((current) => ({ ...current, [slot]: binding }));
      }
      setFeedback(null);
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Storage is unavailable.";
      setChoiceError(`Saved choices were not changed: ${reason}`);
      return false;
    }
  }

  function reviewImport(): void {
    if (!templateId || copyPending.current) return;
    setImportPreview(null);
    setImportNotice("");
    try {
      setImportPreview(previewRepositoryImport(localStorage, importText));
      setChoiceError("");
    } catch {
      setChoiceError("Saved choices could not be read. Existing preferences were not overwritten.");
    }
  }

  function addReviewedRepositories(): void {
    if (!importPreview || importPreview.error || importPreview.input !== importText || copyPending.current) return;
    const count = importPreview.additions.length;
    if (updateSaved(() => commitRepositoryImport(localStorage, importPreview))) {
      setImportText("");
      setImportNotice(importPreview.referenceChanges.length
        ? `Saved ${importPreview.referenceChanges.length} reviewed repository references. Existing slot values were preserved.`
        : `Added ${count} repositories to the local catalog.`);
      // The confirmation control disappears; return to preparation rather than body focus.
      (firstInput.current ?? importInput.current)?.focus();
    } else {
      // A stale or failed write requires another explicit review.
      setImportPreview(null);
      importInput.current?.focus();
    }
  }

  async function copyFilled(): Promise<void> {
    if (!ready || copyPending.current) return;
    copyPending.current = true;
    setCopying(true);
    setFeedback(null);
    try {
      // Copy exactly the currently displayed result; never re-render here.
      await onCopy(output.preview);
      if (currentSource.current === source) {
        setFeedback({ source, message: "Filled prompt copied." });
      }
    } catch {
      if (currentSource.current === source) {
        setFeedback({ source, message: "Copy failed. Clipboard contents were not confirmed." });
      }
    } finally {
      copyPending.current = false;
      if (currentSource.current) setCopying(false);
    }
  }

  return (
    <section className="library-quick-fill" aria-label={`Quick Fill ${title}`}
      data-feedback-private data-feedback-redact>
      <header className="library-quick-fill__header">
        <div>
          <h3>Quick Fill: {title}</h3>
          <p>Choose each value independently, inspect the whole result, then copy. No prompt is saved or executed.</p>
        </div>
        <button type="button" className="secondary-action" onClick={onClose}
          disabled={copying} aria-label="Close Quick Fill">Close</button>
      </header>
      <div className="library-quick-fill__slots">
        {slots.map((slot, index) => {
          const query = Object.hasOwn(searches, slot) ? searches[slot] : "";
          const result = choicePage(savedChoices, query, Object.hasOwn(pages, slot) ? pages[slot] : 0, MAX_VISIBLE_CHOICES);
          return (
          <div className="library-quick-fill__slot" key={slot}>
            <label htmlFor={`${baseId}-${slot}`}>
              <span>{slot}{builtins.has(slot) ? " (optional built-in)" : ""}</span>
              <input id={`${baseId}-${slot}`} type="text" ref={index === 0 ? firstInput : undefined}
                value={values[slot] ?? ""}
                maxLength={MAX_VALUE_LENGTH} disabled={copying}
                placeholder={builtins.has(slot) ? "Use built-in or enter a value" : "Enter a value"}
                aria-label={slot}
                data-feedback-private data-feedback-redact
                onChange={(event) => {
                  if (copyPending.current) return;
                  setValues((current) => ({ ...current, [slot]: event.target.value }));
                  setFeedback(null);
                }} />
            </label>
            {templateId && !builtins.has(slot) && (
              <div className="library-quick-fill__choice-controls">
                <button type="button" className="secondary-action" disabled={copying ||
                    !repositoryChoiceName(values[slot] ?? "")}
                  aria-label={`Remember repository for ${slot}`}
                  onClick={() => updateSaved(
                    () => rememberRepositoryChoice(localStorage, templateId, slot, values[slot] ?? ""),
                    slot,
                  )}>
                  Save repository
                </button>
                {savedChoices.length > 0 && (
                  <>
                    <input type="search" aria-label={`Find saved repositories for ${slot}`}
                      placeholder="Find saved repository"
                      value={query} disabled={copying}
                      data-feedback-private data-feedback-redact
                      onChange={(event) => {
                        setSearches((current) => ({ ...current, [slot]: event.target.value }));
                        setPages((current) => ({ ...current, [slot]: 0 }));
                      }} />
                    <div className="library-quick-fill__choices" aria-label={`Saved choices for ${slot}`}>
                      {result.items.map((repo) => (
                          <button type="button" key={repo} className="secondary-action"
                            disabled={copying} aria-label={`Use saved ${repo} for ${slot}`}
                            aria-pressed={values[slot] === repo}
                            onClick={() => {
                              if (updateSaved(() => pickRepositoryChoice(localStorage, templateId, slot, repo), slot)) {
                                // A recent choice can move to another page; keep focus in this slot.
                                document.getElementById(`${baseId}-${slot}`)?.focus();
                              }
                            }}>{repo}</button>
                        ))}
                    </div>
                    <ChoicePager result={result} label={slot} disabled={copying}
                      onPage={(page) => setPages((current) => ({ ...current, [slot]: page }))} />
                  </>
                )}
              </div>
            )}
          </div>
          );
        })}
      </div>
      {templateId && (
        <div className="library-quick-fill__saved-catalog" data-feedback-private data-feedback-redact>
          <p>Saved repository names live only in this browser profile. They are display text,
            not verified GitHub targets. Saving or choosing one never edits a prompt.</p>
          <p>{savedChoices.length} of {MAX_REPOSITORIES} repository names saved.</p>
          <details className="library-quick-fill__import">
            <summary>Import repository names</summary>
            <label className="library-quick-fill__preview">
              <span>Enter one owner/repository per line. To pin a reference, enter its numeric GitHub repository ID, a space, and its full GitHub commit URL.</span>
              <textarea ref={importInput} rows={5} value={importText} disabled={copying}
                aria-label="Repository names to import" data-feedback-private data-feedback-redact
                onChange={(event) => {
                  setImportText(event.target.value);
                  setImportPreview(null);
                  setImportNotice("");
                }} />
            </label>
            <button type="button" className="secondary-action" disabled={copying || !importText.trim()}
              onClick={reviewImport}>Preview import</button>
            {importPreview && (
              <div className="library-quick-fill__import-review" aria-label="Repository import preview">
                <p aria-live="polite">{importPreview.additions.length} new; {importPreview.duplicateCount} duplicates; {importPreview.invalidRows.length} invalid.</p>
                {importPreview.invalidRows.length > 0 && <p>Invalid lines: {importPreview.invalidRows.join(", ")}.</p>}
                {importPreview.error && <p role="alert">{importPreview.error}</p>}
                {importPreview.referenceChanges.length > 0 && (
                  <label className="library-quick-fill__preview">
                    <span>Review repository IDs, names and commit changes. Earlier names stay available for saved slots.</span>
                    <textarea readOnly rows={4} aria-label="Repository reference changes"
                      value={importPreview.referenceChanges.map(({ previous, next }) =>
                        `#${next.id}  ${previous ? `${previous.name}@${previous.commit} → ` : ""}${next.name}@${next.commit}`,
                      ).join("\n")} />
                  </label>
                )}
                {importPreview.additions.length > 0 && (
                  <label className="library-quick-fill__preview">
                    <span>New repository names (review only)</span>
                    <textarea rows={5} readOnly value={importPreview.additions.join("\n")}
                      aria-label="New repository names" data-feedback-private data-feedback-redact />
                  </label>
                )}
                <button type="button" className="primary-action"
                  disabled={copying || Boolean(importPreview.error)} onClick={addReviewedRepositories}>Add reviewed repositories</button>
              </div>
            )}
            {importNotice && <p role="status">{importNotice}</p>}
          </details>
          {savedChoices.length > 0 && (
            <>
            <label className="library-quick-fill__catalog-search">
              <span>Find repositories to manage</span>
              <input type="search" value={catalogSearch} disabled={copying}
                data-feedback-private data-feedback-redact
                onChange={(event) => { setCatalogSearch(event.target.value); setCatalogPage(0); }} />
            </label>
            <div className="library-quick-fill__saved-list" aria-label="Manage saved repositories">
              {catalog.items.map((repo) => {
                const pinned = saved?.favorites.includes(repo) ?? false;
                const reference = saved?.references?.find((ref) => ref.name === repo);
                return (
                  <div className="library-quick-fill__saved-item" key={repo}>
                    <span>{repo}{reference &&
                      <small title={`Repository #${reference.id} at ${reference.commit}`}> · {reference.commit.slice(0, 12)}</small>}</span>
                    <button type="button" className="secondary-action" disabled={copying}
                      aria-label={`${pinned ? "Unpin" : "Pin"} ${repo}`}
                      onClick={() => updateSaved(() => toggleFavoriteRepository(localStorage, repo))}>
                      {pinned ? "★ Pinned" : "☆ Pin"}
                    </button>
                    <button type="button" className="secondary-action" disabled={copying}
                      aria-label={`Forget ${repo}`}
                      onClick={() => updateSaved(() => forgetRepositoryChoice(localStorage, repo))}>
                      Forget
                    </button>
                  </div>
                );
              })}
            </div>
            <ChoicePager result={catalog} label="catalog" disabled={copying} onPage={setCatalogPage} />
            </>
          )}
          {choiceError && <p role="alert">{choiceError}</p>}
        </div>
      )}
      {output.missing.length > 0 &&
        <p role="status">Fill all required slots: {output.missing.join(", ")}</p>}
      {output.error && <p role="alert">{output.error}</p>}
      <label className="library-quick-fill__preview">
        <span>Filled prompt preview (exact copy text)</span>
        {lineEndingHintId && <span id={lineEndingHintId}>Windows clipboard line endings (CRLF)</span>}
        <textarea rows={8} readOnly value={output.preview}
          aria-describedby={lineEndingHintId}
          aria-label="Filled prompt preview" data-feedback-private data-feedback-redact />
      </label>
      <div className="library-quick-fill__actions">
        <button type="button" className="primary-action" disabled={!ready}
          onClick={() => void copyFilled()}>
          {copying ? "Copying…" : "Copy filled prompt"}
        </button>
        <button type="button" className="secondary-action"
          onClick={() => { setValues({}); setFeedback(null); }} disabled={copying}>
          Reset values
        </button>
      </div>
      {feedback?.source === source && <p role="status" aria-live="polite">{feedback.message}</p>}
    </section>
  );
}
