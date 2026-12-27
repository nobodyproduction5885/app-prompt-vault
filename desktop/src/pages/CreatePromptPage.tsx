import React, { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router";
import { useToast } from "../components/Toast";
import { createPrompt } from "../services/promptApi";
import { PromptAutocompleteEditor } from "../components/PromptAutocompleteEditor";
import { SmartVariableReviewPanel } from "../components/SmartVariableReviewPanel";
import { prepareFragmentSessionLink } from "../services/fragmentEditorAccess";
import { prepareCapturedPrompt, readCapturedTextFile, type CapturedPromptText } from "../lib/quickCapture";

interface FormState {
  fragmentSessionId: string;
  title: string;
  body: string;
  tags: string;
  category: string;
  isFavorite: boolean;
  rating: string;
  reviewUndo: { before: string; after: string } | null;
}

const STORAGE_KEY = "prompt-vault-create-form-v2";
const INITIAL_VERSION = "1.0.0";
const INITIAL_FORM: FormState = {
  fragmentSessionId: "",
  title: "",
  body: "",
  tags: "",
  category: "",
  isFavorite: false,
  rating: "",
  reviewUndo: null,
};

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function createSlugSuffix(): string {
  const generated = globalThis.crypto?.randomUUID?.();
  return generated ? generated.slice(0, 6) : Math.random().toString(36).slice(2, 8);
}

function parseTags(input: string): string[] {
  return Array.from(
    new Set(
      input
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  );
}

function parseSavedForm(serialized: string): FormState {
  const parsed = JSON.parse(serialized) as Record<string, unknown>;
  const body = typeof parsed.body === "string" ? parsed.body : "";
  const maybeUndo = parsed.reviewUndo;
  const undo = maybeUndo && typeof maybeUndo === "object" && !Array.isArray(maybeUndo)
    ? maybeUndo as Record<string, unknown> : null;
  const reviewUndo = undo && typeof undo.before === "string" &&
    typeof undo.after === "string" && undo.after === body &&
    undo.before.length <= 50_000 && undo.after.length <= 50_000
      ? { before: undo.before, after: undo.after } : null;
  return {
    fragmentSessionId: typeof parsed.fragmentSessionId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.fragmentSessionId)
      ? parsed.fragmentSessionId : crypto.randomUUID(),
    title: typeof parsed.title === "string" ? parsed.title : "",
    body,
    reviewUndo,
    tags: typeof parsed.tags === "string" ? parsed.tags : "",
    category: typeof parsed.category === "string" ? parsed.category : "",
    isFavorite: parsed.isFavorite === true,
    rating: typeof parsed.rating === "string" ? parsed.rating : "",
  };
}

/**
 * Restore the draft and its fragmentSessionId before the editor's first mount.
 * Hydrating it in a post-mount effect replaces the keyed editor while its
 * exclusive Web Lock is still being released, leaving the new editor blocked.
 * The normal persistence effect below replaces malformed saved drafts.
 */
function initialForm(): FormState {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return parseSavedForm(saved);
  } catch (caught: unknown) {
    console.error("Failed to restore the prompt draft:", caught);
  }
  return { ...INITIAL_FORM, fragmentSessionId: crypto.randomUUID() };
}

export function CreatePromptPage(): React.JSX.Element {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [form, setForm] = useState<FormState>(initialForm);
  const latestForm = useRef(form);
  latestForm.current = form;
  const [slugSuffix, setSlugSuffix] = useState(createSlugSuffix);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [showVariableReview, setShowVariableReview] = useState(false);
  const lastConversion = form.reviewUndo;
  const capturePending = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const reviewToggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(form));
    } catch (caught: unknown) {
      console.error("Failed to save the prompt draft:", caught);
    }
  }, [form]);

  async function receiveCapture(read: () => Promise<CapturedPromptText>): Promise<void> {
    if (capturePending.current || isSubmitting) return;
    capturePending.current = true;
    setIsCapturing(true);
    setError(null);
    try {
      const captured = await read();
      // Explicit consent prevents a second paste or file from silently
      // replacing even an unsaved draft restored from a previous session.
      if ((latestForm.current.title.trim() || latestForm.current.body.trim()) &&
          !window.confirm("Replace the current unsaved draft with this prompt?")) return;
      setForm((current) => ({
        ...current, fragmentSessionId: crypto.randomUUID(),
        title: captured.title, body: captured.body, reviewUndo: null,
      }));
      setShowVariableReview(false);
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Could not read this prompt.");
    } finally {
      capturePending.current = false;
      setIsCapturing(false);
    }
  }

  function importFile(file: File): void {
    void receiveCapture(() => readCapturedTextFile(file));
  }

  const slugPreview = useMemo(() => {
    const base = slugify(form.title) || "prompt";
    return `${base}-${slugSuffix}`;
  }, [form.title, slugSuffix]);

  const resetForm = (): void => {
    setForm({ ...INITIAL_FORM, fragmentSessionId: crypto.randomUUID() });
    setSlugSuffix(createSlugSuffix());
    setShowVariableReview(false);
    localStorage.removeItem(STORAGE_KEY);
  };

  const handleSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (capturePending.current || isCapturing || isSubmitting) return;
    setError(null);

    if (!form.title.trim()) {
      setError("Give the prompt a clear title.");
      return;
    }

    if (!form.body.trim()) {
      setError("Add the prompt text you want to reuse.");
      return;
    }
    const rating = form.rating.trim()
      ? Number.parseInt(form.rating, 10)
      : null;
    if (rating !== null && (Number.isNaN(rating) || rating < 1 || rating > 5)) {
      setError("Rating must be between 1 and 5.");
      return;
    }

    setIsSubmitting(true);
    const linkFragments = prepareFragmentSessionLink(form.fragmentSessionId);
    try {
      const savedPrompt = await createPrompt({
        slug: slugPreview,
        title: form.title.trim(),
        description: undefined,
        body: form.body,
        semanticVersion: INITIAL_VERSION,
        changelog: undefined,
        tags: parseTags(form.tags),
        category: form.category.trim() || undefined,
        isFavorite: form.isFavorite,
        rating,
      });

      try { linkFragments(savedPrompt.id, savedPrompt.latestVersion?.id); }
      catch { addToast("Prompt saved, but local fragment history could not be linked. Acceptance records are retained in this profile.", "warning"); }

      addToast("Prompt saved.", "success");
      resetForm();
      navigate("/");
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to save the prompt.",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form
      className="prompt-form prompt-form--focused"
      onSubmit={handleSubmit}
      data-feedback-id="prompt-vault.editor.create"
      data-feedback-private
      data-feedback-redact
    >
      <header className="form-heading">
        <div>
          <h2>New prompt</h2>
          <p>Paste, import or write a prompt; inspect it before saving.</p>
        </div>
      </header>

      <div
        id="quick-capture"
        className="prompt-quick-capture"
        role="group"
        aria-label="Quick capture prompt text"
        data-feedback-private data-feedback-redact
        onDragOver={(event) => {
          if (Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          if (event.dataTransfer.files.length !== 1) {
            setError("Drop one .txt or .md file at a time.");
            return;
          }
          importFile(event.dataTransfer.files[0]);
        }}
      >
        <div className="prompt-quick-capture__actions">
          <button type="button" className="secondary-action"
            disabled={isSubmitting || isCapturing}
            onClick={() => void receiveCapture(async () => {
              if (!navigator.clipboard?.readText) {
                throw new Error("Clipboard reading is unavailable. Paste directly into the prompt field instead.");
              }
              return prepareCapturedPrompt(await navigator.clipboard.readText());
            })}>
            Paste from clipboard
          </button>
          <button type="button" className="secondary-action"
            disabled={isSubmitting || isCapturing}
            onClick={() => fileInput.current?.click()}>
            Import text file
          </button>
          <input ref={fileInput} hidden
            disabled={isCapturing || isSubmitting}
            type="file" accept=".txt,.md,.markdown,text/plain,text/markdown"
            aria-label="Select a prompt text file"
            onChange={(event) => {
              const selected = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (selected) importFile(selected);
            }} />
        </div>
        <p>Or drop a .txt or .md file here. Text stays in this draft until you choose Save prompt.</p>
        {isCapturing && <p role="status">Reading prompt locally…</p>}
      </div>

      <label>
        Title
        <input
          autoFocus
          required
          value={form.title}
          onChange={(event) =>
            setForm((current) => ({ ...current, title: event.target.value }))
          }
          placeholder="Example: Weekly project status update"
          data-feedback-id="prompt-vault.editor.create.title"
          data-feedback-private
          data-feedback-redact
        />
      </label>

      <PromptAutocompleteEditor key={form.fragmentSessionId}
        value={form.body} onChange={(body) => {
          setForm((current) => ({ ...current, body,
            reviewUndo: current.reviewUndo?.after === body ? current.reviewUndo : null,
          }));
        }}
        sessionId={form.fragmentSessionId} data-feedback-id="prompt-vault.editor.create.body"
        data-feedback-private data-feedback-redact
        placeholder="Write or paste the reusable prompt here…" />

      <div className="prompt-quick-capture__actions">
        <button type="button" className="secondary-action"
          ref={reviewToggleRef}
          disabled={!form.body.trim() || isSubmitting || isCapturing}
          aria-expanded={showVariableReview}
          onClick={() => { setShowVariableReview((current) => !current); setError(null); }}>
          {showVariableReview ? "Close variable review" : "Review repository mentions"}
        </button>
        {lastConversion && form.body === lastConversion.after && (
          <button type="button" className="secondary-action"
            disabled={isSubmitting || isCapturing}
            onClick={() => {
              setForm((current) => ({
                ...current, fragmentSessionId: crypto.randomUUID(),
                body: lastConversion.before, reviewUndo: null,
              }));
              setShowVariableReview(false);
              reviewToggleRef.current?.focus();
            }}>
            Undo variable conversion
          </button>
        )}
      </div>
      {showVariableReview && <SmartVariableReviewPanel
        body={form.body}
        onClose={() => { setShowVariableReview(false); reviewToggleRef.current?.focus(); }}
        onApply={(original, reviewed) => {
          if (latestForm.current.body !== original) {
            setError("The draft changed during review. Close and rescan before applying.");
            return;
          }
          setForm((current) => ({
            ...current, fragmentSessionId: crypto.randomUUID(), body: reviewed,
            reviewUndo: { before: original, after: reviewed },
          }));
          setShowVariableReview(false);
          reviewToggleRef.current?.focus();
        }}
      />}

      <label>
        Tags <span className="field-optional">Optional</span>
        <input
          value={form.tags}
          onChange={(event) =>
            setForm((current) => ({ ...current, tags: event.target.value }))
          }
          placeholder="writing, reporting, client-work"
          data-feedback-id="prompt-vault.editor.create.tags"
          data-feedback-private
          data-feedback-redact
        />
        <small>Separate tags with commas.</small>
      </label>

      <details
        className="advanced-fields"
        data-feedback-id="prompt-vault.editor.create.options"
      >
        <summary>More options</summary>
        <div className="advanced-fields__content">
          <label>
            Category
            <input
              value={form.category}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  category: event.target.value,
                }))
              }
              placeholder="Work, Personal, Research…"
              data-feedback-id="prompt-vault.editor.create.category"
              data-feedback-private
              data-feedback-redact
            />
          </label>

          <label>
            Rating
            <input
              inputMode="numeric"
              value={form.rating}
              onChange={(event) =>
                setForm((current) => ({ ...current, rating: event.target.value }))
              }
              placeholder="1–5"
              data-feedback-id="prompt-vault.editor.create.rating"
              data-feedback-private
              data-feedback-redact
            />
          </label>

          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={form.isFavorite}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  isFavorite: event.target.checked,
                }))
              }
              data-feedback-id="prompt-vault.editor.create.favorite"
            />
            Mark as favorite
          </label>

          <div className="metadata-preview metadata-preview--quiet">
            <div>
              <span className="metadata-label">Slug</span>
              <span className="metadata-value">{slugPreview}</span>
            </div>
            <div>
              <span className="metadata-label">Version</span>
              <span className="metadata-value">{INITIAL_VERSION}</span>
            </div>
          </div>
        </div>
      </details>

      {error && <p className="error" role="alert">{error}</p>}
      <div className="form-actions form-actions--balanced">
        <button
          type="button"
          className="secondary-action"
          onClick={() => navigate("/")}
          data-feedback-id="prompt-vault.editor.create.cancel"
        >
          Cancel
        </button>
        <div className="form-actions__primary">
          <button
            type="button"
            className="text-button"
            disabled={isCapturing || isSubmitting}
            onClick={() => {
              if (window.confirm("Clear this draft?")) resetForm();
            }}
            data-feedback-id="prompt-vault.editor.create.clear"
          >
            Clear draft
          </button>
          <button
            type="submit"
            disabled={isSubmitting || isCapturing}
            data-feedback-id="prompt-vault.editor.create.save"
          >
            {isSubmitting ? "Saving…" : "Save prompt"}
          </button>
        </div>
      </div>
    </form>
  );
}
