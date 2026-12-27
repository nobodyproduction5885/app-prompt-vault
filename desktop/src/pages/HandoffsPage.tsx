import React, { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useToast } from "../components/Toast";
import { copyTextToClipboard } from "../lib/clipboard";
import {
  exportDesktopHandoffCatalog,
  installStarterHandoffRecipes,
  listHandoffRecipeRecords,
  resolveHandoff,
  saveHandoffRecipe,
  type HandoffRecipeRecord,
} from "../services/handoffApi";
import {
  HANDOFF_PROTOCOL,
  type HandoffRecipe,
  type ResolvedHandoffSuccess,
} from "../../../src/domain/handoff";
import { handoffRecipeKey } from "../../../src/domain/handoffCatalog";

interface RecipeEditorState {
  id: string;
  version: string;
  description: string;
  projectIdentity: string;
  template: string;
  parametersJson: string;
  commit: boolean;
  push: boolean;
  maxPublication: "none" | "private" | "public";
  clipboard: boolean;
  codex: boolean;
}

interface SessionReceipt {
  readonly id: string;
  readonly createdAt: string;
  readonly compactInput: string;
  readonly expandedText: string;
  readonly expandedDigest: string;
  readonly dependencies: ResolvedHandoffSuccess["dependencies"];
  readonly copied: boolean;
}

const EMPTY_RECIPE: RecipeEditorState = {
  id: "",
  version: "1.0.0",
  description: "",
  projectIdentity: "app-prompt-vault",
  template: "",
  parametersJson: "{}",
  commit: false,
  push: false,
  maxPublication: "none",
  clipboard: true,
  codex: false,
};

const INITIAL_HANDOFF = [
  HANDOFF_PROTOCOL,
  'recipe="repo-inspect"',
  'recipeVersion="1.0.0"',
  'project="app-prompt-vault"',
  'task="Describe the exact inspection task here."',
  'param.focus="State the inspection boundary."',
  "scope.commit=false",
  "scope.push=false",
  'scope.publication="none"',
  'scope.transport="clipboard"',
].join("\n");

function receiptId(): string {
  return globalThis.crypto?.randomUUID?.() ??
    `receipt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function recipeToEditor(recipe: HandoffRecipe): RecipeEditorState {
  return {
    id: recipe.id,
    version: recipe.version,
    description: recipe.description,
    projectIdentity: recipe.projectIdentity ?? "",
    template: recipe.template,
    parametersJson: JSON.stringify(recipe.parameters, null, 2),
    commit: recipe.allowedScope.commit,
    push: recipe.allowedScope.push,
    maxPublication: recipe.allowedScope.maxPublication,
    clipboard: recipe.allowedScope.transports.includes("clipboard"),
    codex: recipe.allowedScope.transports.includes("codex"),
  };
}

function buildRecipeCandidate(form: RecipeEditorState): unknown {
  let parameters: unknown;
  try {
    parameters = JSON.parse(form.parametersJson);
  } catch {
    throw new Error("Parameter definitions must be valid JSON.");
  }
  if (
    !parameters ||
    typeof parameters !== "object" ||
    Array.isArray(parameters)
  ) {
    throw new Error("Parameter definitions must be a JSON object.");
  }

  return {
    id: form.id.trim(),
    version: form.version.trim(),
    description: form.description.trim(),
    ...(form.projectIdentity.trim()
      ? { projectIdentity: form.projectIdentity.trim() }
      : {}),
    template: form.template,
    parameters,
    allowedScope: {
      commit: form.commit,
      push: form.push,
      maxPublication: form.maxPublication,
      transports: [
        ...(form.clipboard ? ["clipboard" as const] : []),
        ...(form.codex ? ["codex" as const] : []),
      ],
    },
  };
}

function diagnosticSummary(
  diagnostics: readonly { field?: string; message: string }[],
): string[] {
  return diagnostics.map((diagnostic) =>
    diagnostic.field
      ? `${diagnostic.field}: ${diagnostic.message}`
      : diagnostic.message,
  );
}

function wordCount(value: string): number {
  const trimmed = value.trim();
  return trimmed ? trimmed.split(/\s+/u).length : 0;
}

export function HandoffsPage(): React.JSX.Element {
  const { addToast } = useToast();
  const [records, setRecords] = useState<readonly HandoffRecipeRecord[]>([]);
  const [catalogSelection, setCatalogSelection] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [isLoadingRecipes, setIsLoadingRecipes] = useState(true);
  const [recipeError, setRecipeError] = useState<string | null>(null);
  const [editor, setEditor] = useState<RecipeEditorState>(EMPTY_RECIPE);
  const [isSavingRecipe, setIsSavingRecipe] = useState(false);
  const [isInstallingStarters, setIsInstallingStarters] = useState(false);

  const [compactInput, setCompactInput] = useState(INITIAL_HANDOFF);
  const [preview, setPreview] = useState<ResolvedHandoffSuccess | null>(null);
  const [previewReceiptId, setPreviewReceiptId] = useState<string | null>(null);
  const [resolveErrors, setResolveErrors] = useState<readonly string[]>([]);
  const [isResolving, setIsResolving] = useState(false);
  const [receipts, setReceipts] = useState<readonly SessionReceipt[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const loadRecipes = async (): Promise<void> => {
    setIsLoadingRecipes(true);
    setRecipeError(null);
    try {
      const loaded = await listHandoffRecipeRecords();
      setRecords(loaded);
      setCatalogSelection(
        new Set(loaded.map((record) => handoffRecipeKey(record.recipe))),
      );
    } catch (caught: unknown) {
      setRecipeError(
        caught instanceof Error ? caught.message : "Unable to load recipes.",
      );
    } finally {
      setIsLoadingRecipes(false);
    }
  };

  useEffect(() => {
    void loadRecipes();
  }, []);

  const uniqueRecipeIds = useMemo(
    () => [...new Set(records.map((record) => record.recipe.id))],
    [records],
  );

  const invalidatePreview = (value: string): void => {
    setCompactInput(value);
    setPreview(null);
    setPreviewReceiptId(null);
    setResolveErrors([]);
  };

  const handleResolve = async (): Promise<void> => {
    setIsResolving(true);
    setResolveErrors([]);
    setPreview(null);
    setPreviewReceiptId(null);
    try {
      const result = await resolveHandoff(compactInput);
      if (!result.ok) {
        setResolveErrors(diagnosticSummary(result.diagnostics));
        return;
      }

      const id = receiptId();
      const receipt: SessionReceipt = {
        id,
        createdAt: new Date().toISOString(),
        compactInput,
        expandedText: result.expandedText,
        expandedDigest: result.expandedDigest,
        dependencies: result.dependencies,
        copied: false,
      };
      setPreview(result);
      setPreviewReceiptId(id);
      setReceipts((current) => [receipt, ...current]);
    } catch (caught: unknown) {
      setResolveErrors([
        caught instanceof Error ? caught.message : "Unable to resolve handoff.",
      ]);
    } finally {
      setIsResolving(false);
    }
  };

  const handleCopyExpanded = async (): Promise<void> => {
    if (!preview || !previewReceiptId) return;
    try {
      await copyTextToClipboard(preview.expandedText);
      setReceipts((current) =>
        current.map((receipt) =>
          receipt.id === previewReceiptId
            ? { ...receipt, copied: true }
            : receipt,
        ),
      );
      addToast("Expanded handoff copied.", "success", 1800);
    } catch {
      addToast("Clipboard copy failed. The preview remains unchanged.", "error");
    }
  };

  const handleRecipeSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    setRecipeError(null);
    setIsSavingRecipe(true);
    try {
      const result = await saveHandoffRecipe(buildRecipeCandidate(editor));
      addToast(
        result.created
          ? `Saved ${result.recipe.id}@${result.recipe.version}.`
          : "That exact recipe version already exists unchanged.",
        result.created ? "success" : "info",
      );
      setEditor(recipeToEditor(result.recipe));
      await loadRecipes();
    } catch (caught: unknown) {
      setRecipeError(
        caught instanceof Error ? caught.message : "Unable to save recipe.",
      );
    } finally {
      setIsSavingRecipe(false);
    }
  };

  const installStarters = async (): Promise<void> => {
    setIsInstallingStarters(true);
    setRecipeError(null);
    try {
      const result = await installStarterHandoffRecipes();
      await loadRecipes();
      addToast(
        result.created > 0
          ? `Installed ${result.created} starter recipe${result.created === 1 ? "" : "s"}.`
          : "Starter recipes are already installed unchanged.",
        result.created > 0 ? "success" : "info",
      );
    } catch (caught: unknown) {
      setRecipeError(
        caught instanceof Error
          ? caught.message
          : "Unable to install starter recipes.",
      );
    } finally {
      setIsInstallingStarters(false);
    }
  };

  const startNewRecipe = (): void => {
    setEditor(EMPTY_RECIPE);
    setRecipeError(null);
  };

  const startNewVersion = (recipe: HandoffRecipe): void => {
    setEditor({
      ...recipeToEditor(recipe),
      version: "",
    });
    setRecipeError(null);
  };

  const toggleCatalogRecipe = (key: string): void => {
    setCatalogSelection((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedCatalogRefs = useMemo(
    () =>
      records
        .filter((record) =>
          catalogSelection.has(handoffRecipeKey(record.recipe)),
        )
        .map((record) => ({
          id: record.recipe.id,
          version: record.recipe.version,
        })),
    [catalogSelection, records],
  );

  const copyCatalog = async (
    format: "chat" | "json",
  ): Promise<void> => {
    setCatalogError(null);
    if (selectedCatalogRefs.length === 0) {
      setCatalogError("Select at least one recipe version to export.");
      return;
    }
    try {
      const exported = await exportDesktopHandoffCatalog(selectedCatalogRefs);
      await copyTextToClipboard(
        format === "chat" ? exported.chatFriendly : exported.machineReadable,
      );
      addToast(
        format === "chat"
          ? "Chat-friendly catalog copied."
          : "Machine-readable catalog copied.",
        "success",
        1800,
      );
    } catch (caught: unknown) {
      setCatalogError(
        caught instanceof Error ? caught.message : "Catalog export failed.",
      );
    }
  };

  return (
    <div
      className="handoff-workspace"
      data-feedback-id="prompt-vault.handoffs"
      data-feedback-private
      data-feedback-redact
    >
      <header className="handoff-workspace__heading">
        <div>
          <h2>Handoffs</h2>
          <p>
            Resolve pinned local recipes into inspectable prompt text. Expansion
            and clipboard copy are separate actions; neither executes the result.
          </p>
        </div>
      </header>

      <section className="handoff-panel" aria-labelledby="handoff-resolve-heading">
        <div className="handoff-panel__heading">
          <div>
            <h3 id="handoff-resolve-heading">Compact handoff</h3>
            <p>Paste or edit a {HANDOFF_PROTOCOL} payload, then preview it locally.</p>
          </div>
          <button
            type="button"
            onClick={() => void handleResolve()}
            disabled={isResolving || !compactInput.trim()}
          >
            {isResolving ? "Expanding…" : "Expand"}
          </button>
        </div>

        <div className="handoff-split">
          <label>
            Compact input
            <textarea
              rows={18}
              value={compactInput}
              onChange={(event) => invalidatePreview(event.target.value)}
              spellCheck={false}
              aria-describedby="handoff-input-help"
            />
            <small id="handoff-input-help">
              Every field after the protocol line uses key=&lt;JSON value&gt;.
              Changing input invalidates the previous preview.
            </small>
          </label>

          <label>
            Expanded preview
            <textarea
              rows={18}
              value={preview?.expandedText ?? ""}
              readOnly
              placeholder="A successful deterministic expansion appears here."
            />
            <small>
              {preview
                ? `SHA-256: ${preview.expandedDigest}`
                : "No current expansion."}
            </small>
            {preview && (
              <small>
                Copy/paste size: compact {compactInput.length} characters /{" "}
                {wordCount(compactInput)} words → expanded{" "}
                {preview.expandedText.length} characters /{" "}
                {wordCount(preview.expandedText)} words. These counts are not
                receiving-model token or cost estimates.
              </small>
            )}
          </label>
        </div>

        {resolveErrors.length > 0 && (
          <div className="error" role="alert">
            <strong>Expansion failed.</strong>
            <ul>
              {resolveErrors.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="form-actions">
          <button
            type="button"
            className="secondary-action"
            onClick={() => invalidatePreview(INITIAL_HANDOFF)}
          >
            Reset example
          </button>
          <button
            type="button"
            onClick={() => void handleCopyExpanded()}
            disabled={!preview}
          >
            Copy expanded handoff
          </button>
        </div>
      </section>

      <section className="handoff-panel" aria-labelledby="handoff-recipes-heading">
        <div className="handoff-panel__heading">
          <div>
            <h3 id="handoff-recipes-heading">Versioned recipes</h3>
            <p>
              Recipe meanings are immutable by exact ID/version. Save changes as a
              new version.
            </p>
          </div>
          <div className="handoff-recipe-card__actions">
            <button
              type="button"
              className="secondary-action"
              onClick={() => void installStarters()}
              disabled={isInstallingStarters}
            >
              {isInstallingStarters ? "Installing…" : "Install starter recipes"}
            </button>
            <button type="button" className="secondary-action" onClick={startNewRecipe}>
              New recipe
            </button>
          </div>
        </div>

        {isLoadingRecipes ? (
          <p className="status">Loading recipes…</p>
        ) : records.length === 0 ? (
          <p className="status">
            No recipes yet. Create the first recipe below; ordinary prompts are
            stored separately.
          </p>
        ) : (
          <div className="handoff-recipe-list" aria-label="Saved recipe versions">
            {records.map(({ recipe }) => (
              <div className="handoff-recipe-card" key={handoffRecipeKey(recipe)}>
                <div>
                  <strong>{recipe.id}@{recipe.version}</strong>
                  <p>{recipe.description}</p>
                  <small>
                    Project: {recipe.projectIdentity ?? "not bound"} · commit{" "}
                    {recipe.allowedScope.commit ? "allowed" : "disabled"} · push{" "}
                    {recipe.allowedScope.push ? "allowed" : "disabled"}
                  </small>
                </div>
                <div className="handoff-recipe-card__actions">
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => setEditor(recipeToEditor(recipe))}
                  >
                    Inspect
                  </button>
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => startNewVersion(recipe)}
                  >
                    New version
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <form className="handoff-recipe-editor" onSubmit={handleRecipeSubmit}>
          <div className="handoff-grid">
            <label>
              Recipe ID
              <input
                required
                value={editor.id}
                onChange={(event) =>
                  setEditor((current) => ({ ...current, id: event.target.value }))
                }
                placeholder="repo-change"
              />
            </label>
            <label>
              Version
              <input
                required
                value={editor.version}
                onChange={(event) =>
                  setEditor((current) => ({
                    ...current,
                    version: event.target.value,
                  }))
                }
                placeholder="1.0.0"
              />
            </label>
            <label>
              Exact project identity <span className="field-optional">Optional</span>
              <input
                value={editor.projectIdentity}
                onChange={(event) =>
                  setEditor((current) => ({
                    ...current,
                    projectIdentity: event.target.value,
                  }))
                }
                placeholder="app-prompt-vault"
              />
            </label>
          </div>

          <label>
            Description
            <input
              required
              value={editor.description}
              onChange={(event) =>
                setEditor((current) => ({
                  ...current,
                  description: event.target.value,
                }))
              }
              placeholder="What this recipe expands and when to use it"
            />
          </label>

          <label>
            Recipe instructions
            <textarea
              required
              rows={9}
              value={editor.template}
              onChange={(event) =>
                setEditor((current) => ({
                  ...current,
                  template: event.target.value,
                }))
              }
              placeholder="Use {{param:name}} for declared literal substitutions."
            />
          </label>

          <label>
            Parameter definitions
            <textarea
              rows={8}
              value={editor.parametersJson}
              onChange={(event) =>
                setEditor((current) => ({
                  ...current,
                  parametersJson: event.target.value,
                }))
              }
              spellCheck={false}
            />
            <small>
              JSON object keyed by parameter name. Each entry declares type,
              required/default, optional choices, and description.
            </small>
          </label>

          <fieldset className="handoff-scope-fieldset">
            <legend>Maximum recipe authority</legend>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={editor.commit}
                onChange={(event) =>
                  setEditor((current) => ({
                    ...current,
                    commit: event.target.checked,
                    push: event.target.checked ? current.push : false,
                  }))
                }
              />
              Allow commit
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={editor.push}
                disabled={!editor.commit}
                onChange={(event) =>
                  setEditor((current) => ({
                    ...current,
                    push: event.target.checked,
                  }))
                }
              />
              Allow push
            </label>
            <label>
              Maximum publication
              <select
                value={editor.maxPublication}
                onChange={(event) =>
                  setEditor((current) => ({
                    ...current,
                    maxPublication: event.target.value as RecipeEditorState["maxPublication"],
                  }))
                }
              >
                <option value="none">None</option>
                <option value="private">Private</option>
                <option value="public">Public</option>
              </select>
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={editor.clipboard}
                onChange={(event) =>
                  setEditor((current) => ({
                    ...current,
                    clipboard: event.target.checked,
                  }))
                }
              />
              Allow clipboard transport
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={editor.codex}
                onChange={(event) =>
                  setEditor((current) => ({
                    ...current,
                    codex: event.target.checked,
                  }))
                }
              />
              Declare Codex transport compatibility
            </label>
          </fieldset>

          {recipeError && <p className="error" role="alert">{recipeError}</p>}
          <div className="form-actions">
            <button type="button" className="secondary-action" onClick={startNewRecipe}>
              Clear editor
            </button>
            <button type="submit" disabled={isSavingRecipe}>
              {isSavingRecipe ? "Saving…" : "Save exact version"}
            </button>
          </div>
        </form>
      </section>

      <section className="handoff-panel" aria-labelledby="handoff-catalog-heading">
        <div className="handoff-panel__heading">
          <div>
            <h3 id="handoff-catalog-heading">Assistant catalog export</h3>
            <p>
              Export approved metadata only. Recipe bodies and default parameter
              values are omitted.
            </p>
          </div>
        </div>

        {records.length > 0 && (
          <div className="handoff-catalog-selection">
            {records.map(({ recipe }) => {
              const key = handoffRecipeKey(recipe);
              return (
                <label className="checkbox-field" key={key}>
                  <input
                    type="checkbox"
                    checked={catalogSelection.has(key)}
                    onChange={() => toggleCatalogRecipe(key)}
                  />
                  {key}
                </label>
              );
            })}
          </div>
        )}

        {catalogError && <p className="error" role="alert">{catalogError}</p>}
        <div className="form-actions">
          <span className="field-optional">
            {selectedCatalogRefs.length} version
            {selectedCatalogRefs.length === 1 ? "" : "s"} selected
          </span>
          <div className="form-actions__primary">
            <button
              type="button"
              className="secondary-action"
              onClick={() => void copyCatalog("json")}
              disabled={selectedCatalogRefs.length === 0}
            >
              Copy JSON catalog
            </button>
            <button
              type="button"
              onClick={() => void copyCatalog("chat")}
              disabled={selectedCatalogRefs.length === 0}
            >
              Copy chat catalog
            </button>
          </div>
        </div>
      </section>

      <section className="handoff-panel" aria-labelledby="handoff-receipts-heading">
        <div className="handoff-panel__heading">
          <div>
            <h3 id="handoff-receipts-heading">Session receipts</h3>
            <p>
              Receipts stay in this page session only. “Expanded” and “copied”
              are recorded separately; neither means delivered or executed.
            </p>
          </div>
          {receipts.length > 0 && (
            <button
              type="button"
              className="secondary-action"
              onClick={() => setReceipts([])}
            >
              Clear receipts
            </button>
          )}
        </div>

        {receipts.length === 0 ? (
          <p className="status">No expansion receipts in this session.</p>
        ) : (
          <div className="handoff-receipts">
            {receipts.map((receipt) => (
              <details key={receipt.id} className="handoff-receipt">
                <summary>
                  <span>{receipt.expandedDigest.slice(0, 12)}…</span>
                  <span>
                    expanded · {receipt.copied ? "copied" : "not copied"}
                  </span>
                </summary>
                <dl>
                  <div>
                    <dt>Expanded at</dt>
                    <dd>{receipt.createdAt}</dd>
                  </div>
                  <div>
                    <dt>Digest</dt>
                    <dd><code>{receipt.expandedDigest}</code></dd>
                  </div>
                  <div>
                    <dt>Dependencies</dt>
                    <dd>
                      {receipt.dependencies.map((dependency) =>
                        `${dependency.id}@${dependency.version}:${dependency.digest.slice(0, 12)}…`,
                      ).join(", ")}
                    </dd>
                  </div>
                </dl>
                <label>
                  Compact input
                  <textarea rows={8} readOnly value={receipt.compactInput} />
                </label>
                <label>
                  Exact expanded output
                  <textarea rows={12} readOnly value={receipt.expandedText} />
                </label>
                <button
                  type="button"
                  className="text-button"
                  onClick={() =>
                    setReceipts((current) =>
                      current.filter((candidate) => candidate.id !== receipt.id),
                    )
                  }
                >
                  Delete receipt
                </button>
              </details>
            ))}
          </div>
        )}
      </section>

      {uniqueRecipeIds.length > 0 && (
        <p className="handoff-workspace__footnote">
          {uniqueRecipeIds.length} recipe identit
          {uniqueRecipeIds.length === 1 ? "y" : "ies"} available locally.
        </p>
      )}
    </div>
  );
}
