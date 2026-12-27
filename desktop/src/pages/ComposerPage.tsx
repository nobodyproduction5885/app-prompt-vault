import React, { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useToast } from "../components/Toast";
import { ClipboardCompilerPanel } from "../components/ClipboardCompilerPanel";
import { CaptureInboxPanel } from "../components/CaptureInboxPanel";
import { copyTextToClipboard } from "../lib/clipboard";
import {
  compileComposition,
  listComponentRecords,
  listCompositionRecords,
  saveComponent,
  saveComposition,
  type ComponentRecord,
  type CompositionRecord,
} from "../services/composerApi";
import type {
  CompositionItem,
  PromptComponent,
  PromptComposition,
} from "../../../src/domain/composer";
import {
  componentKey,
  compositionKey,
} from "../../../src/domain/composerCatalog";

interface ComponentEditor {
  id: string;
  version: string;
  title: string;
  description: string;
  category: string;
  body: string;
}

interface CompositionEditor {
  id: string;
  version: string;
  title: string;
  description: string;
  separator: string;
}

const EMPTY_COMPONENT: ComponentEditor = {
  id: "",
  version: "1.0.0",
  title: "",
  description: "",
  category: "",
  body: "",
};

const EMPTY_COMPOSITION: CompositionEditor = {
  id: "",
  version: "1.0.0",
  title: "",
  description: "",
  separator: "\n\n",
};

function componentToEditor(component: PromptComponent): ComponentEditor {
  return {
    id: component.id,
    version: component.version,
    title: component.title,
    description: component.description ?? "",
    category: component.category ?? "",
    body: component.body,
  };
}

function compositionToEditor(
  composition: PromptComposition,
): CompositionEditor {
  return {
    id: composition.id,
    version: composition.version,
    title: composition.title,
    description: composition.description ?? "",
    separator: composition.separator,
  };
}

function itemKey(item: Pick<CompositionItem, "componentId" | "componentVersion">): string {
  return `${item.componentId}@${item.componentVersion}`;
}

export function ComposerPage(): React.JSX.Element {
  const { addToast } = useToast();
  const [components, setComponents] = useState<readonly ComponentRecord[]>([]);
  const [compositions, setCompositions] = useState<readonly CompositionRecord[]>([]);
  const [componentEditor, setComponentEditor] =
    useState<ComponentEditor>(EMPTY_COMPONENT);
  const [compositionEditor, setCompositionEditor] =
    useState<CompositionEditor>(EMPTY_COMPOSITION);
  const [items, setItems] = useState<readonly CompositionItem[]>([]);
  const [compiledSource, setCompiledSource] = useState<string | null>(null);
  const [editableOutput, setEditableOutput] = useState("");
  const [compileDigest, setCompileDigest] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const load = async (): Promise<void> => {
    setError(null);
    try {
      const [componentRecords, compositionRecords] = await Promise.all([
        listComponentRecords(),
        listCompositionRecords(),
      ]);
      setComponents(componentRecords);
      setCompositions(compositionRecords);
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to load composer data.",
      );
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const selectedKeys = useMemo(
    () => new Set(items.map(itemKey)),
    [items],
  );

  const resetCompiledOutput = (): void => {
    setCompiledSource(null);
    setEditableOutput("");
    setCompileDigest(null);
  };

  const handleComponentSave = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    setIsBusy(true);
    setError(null);
    try {
      const result = await saveComponent({
        id: componentEditor.id.trim(),
        version: componentEditor.version.trim(),
        title: componentEditor.title.trim(),
        ...(componentEditor.description.trim()
          ? { description: componentEditor.description.trim() }
          : {}),
        ...(componentEditor.category.trim()
          ? { category: componentEditor.category.trim() }
          : {}),
        body: componentEditor.body,
      });
      addToast(
        result.created
          ? `Saved component ${componentKey(result.component)}.`
          : "That exact component version already exists unchanged.",
        result.created ? "success" : "info",
      );
      setComponentEditor(componentToEditor(result.component));
      await load();
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to save component.",
      );
    } finally {
      setIsBusy(false);
    }
  };

  const toggleComponent = (component: PromptComponent): void => {
    const key = componentKey(component);
    setItems((current) => {
      if (current.some((item) => itemKey(item) === key)) {
        return current.filter((item) => itemKey(item) !== key);
      }
      const maxOrder = current.reduce(
        (max, item) => Math.max(max, item.order),
        0,
      );
      return [
        ...current,
        {
          componentId: component.id,
          componentVersion: component.version,
          enabled: true,
          priority: (current.length + 1) * 100,
          order: maxOrder + 1,
        },
      ];
    });
    resetCompiledOutput();
  };

  const updateItem = (
    key: string,
    patch: Partial<Pick<CompositionItem, "enabled" | "priority" | "order">>,
  ): void => {
    setItems((current) =>
      current.map((item) =>
        itemKey(item) === key ? { ...item, ...patch } : item,
      ),
    );
    resetCompiledOutput();
  };

  const currentCompositionCandidate = (): unknown => ({
    id: compositionEditor.id.trim(),
    version: compositionEditor.version.trim(),
    title: compositionEditor.title.trim(),
    ...(compositionEditor.description.trim()
      ? { description: compositionEditor.description.trim() }
      : {}),
    separator: compositionEditor.separator,
    components: items,
  });

  const compile = async (
    copyImmediately: boolean,
  ): Promise<void> => {
    setIsBusy(true);
    setError(null);
    try {
      const result = await compileComposition(currentCompositionCandidate());
      if (!result.ok) {
        setError(
          result.component
            ? `${result.message}: ${result.component.id}@${result.component.version}`
            : result.message,
        );
        resetCompiledOutput();
        return;
      }

      setCompiledSource(result.compiled.text);
      setEditableOutput(result.compiled.text);
      setCompileDigest(result.compiled.digest);

      if (copyImmediately) {
        await copyTextToClipboard(result.compiled.text);
        addToast("Compiled prompt copied.", "success", 1800);
      }
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to compile composition.",
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleCopyEdited = async (): Promise<void> => {
    if (!compiledSource) return;
    try {
      await copyTextToClipboard(editableOutput);
      addToast(
        editableOutput === compiledSource
          ? "Compiled prompt copied."
          : "Edited compiled prompt copied; source components were not changed.",
        "success",
        1800,
      );
    } catch {
      addToast("Clipboard copy failed. The editable preview was preserved.", "error");
    }
  };

  const handleCompositionSave = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    try {
      const result = await saveComposition(currentCompositionCandidate());
      addToast(
        result.created
          ? `Saved composition ${compositionKey(result.composition)}.`
          : "That exact composition version already exists unchanged.",
        result.created ? "success" : "info",
      );
      setCompositionEditor(compositionToEditor(result.composition));
      setItems(result.composition.components);
      await load();
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to save composition.",
      );
    } finally {
      setIsBusy(false);
    }
  };

  const loadComposition = (composition: PromptComposition): void => {
    setCompositionEditor(compositionToEditor(composition));
    setItems(composition.components);
    resetCompiledOutput();
    setError(null);
  };

  const startComponentVersion = (component: PromptComponent): void => {
    setComponentEditor({
      ...componentToEditor(component),
      version: "",
    });
    setError(null);
  };

  const startCompositionVersion = (composition: PromptComposition): void => {
    setCompositionEditor({
      ...compositionToEditor(composition),
      version: "",
    });
    setItems(composition.components);
    resetCompiledOutput();
    setError(null);
  };

  return (
    <div
      className="composer-workspace"
      data-feedback-id="prompt-vault.composer"
      data-feedback-private
      data-feedback-redact
    >
      <header className="composer-workspace__heading">
        <h2>Composer</h2>
        <p>
          Assemble exact reusable component versions deterministically. Priority
          sorts first; unique order resolves same-priority items explicitly.
        </p>
      </header>

      {error && <p className="error" role="alert">{error}</p>}

      <section className="composer-panel" aria-labelledby="component-editor-heading">
        <div className="composer-panel__heading">
          <div>
            <h3 id="component-editor-heading">Reusable components</h3>
            <p>Component versions are immutable once saved.</p>
          </div>
          <button
            type="button"
            className="secondary-action"
            onClick={() => setComponentEditor(EMPTY_COMPONENT)}
          >
            New component
          </button>
        </div>

        {components.length > 0 && (
          <div className="composer-record-list">
            {components.map(({ component }) => (
              <div className="composer-record-card" key={componentKey(component)}>
                <div>
                  <strong>{component.title}</strong>
                  <small>
                    {componentKey(component)}
                    {component.category ? ` · ${component.category}` : ""}
                  </small>
                </div>
                <div className="composer-record-actions">
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => setComponentEditor(componentToEditor(component))}
                  >
                    Inspect
                  </button>
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => startComponentVersion(component)}
                  >
                    New version
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <form className="composer-form" onSubmit={handleComponentSave}>
          <div className="composer-grid">
            <label>
              Component ID
              <input
                required
                value={componentEditor.id}
                onChange={(event) =>
                  setComponentEditor((current) => ({
                    ...current,
                    id: event.target.value,
                  }))
                }
                placeholder="repository-context"
              />
            </label>
            <label>
              Version
              <input
                required
                value={componentEditor.version}
                onChange={(event) =>
                  setComponentEditor((current) => ({
                    ...current,
                    version: event.target.value,
                  }))
                }
                placeholder="1.0.0"
              />
            </label>
            <label>
              Category <span className="field-optional">Optional</span>
              <input
                value={componentEditor.category}
                onChange={(event) =>
                  setComponentEditor((current) => ({
                    ...current,
                    category: event.target.value,
                  }))
                }
                placeholder="context, behavior, constraints, output…"
              />
            </label>
          </div>
          <label>
            Title
            <input
              required
              value={componentEditor.title}
              onChange={(event) =>
                setComponentEditor((current) => ({
                  ...current,
                  title: event.target.value,
                }))
              }
            />
          </label>
          <label>
            Description <span className="field-optional">Optional</span>
            <input
              value={componentEditor.description}
              onChange={(event) =>
                setComponentEditor((current) => ({
                  ...current,
                  description: event.target.value,
                }))
              }
            />
          </label>
          <label>
            Component text
            <textarea
              required
              rows={8}
              value={componentEditor.body}
              onChange={(event) =>
                setComponentEditor((current) => ({
                  ...current,
                  body: event.target.value,
                }))
              }
            />
          </label>
          <div className="form-actions">
            <button type="submit" disabled={isBusy}>
              Save exact component version
            </button>
          </div>
        </form>
      </section>

      <section className="composer-panel" aria-labelledby="composition-builder-heading">
        <div className="composer-panel__heading">
          <div>
            <h3 id="composition-builder-heading">Composition builder</h3>
            <p>
              Saved compositions reference component IDs/versions only; they do
              not duplicate component text.
            </p>
          </div>
          <button
            type="button"
            className="secondary-action"
            onClick={() => {
              setCompositionEditor(EMPTY_COMPOSITION);
              setItems([]);
              resetCompiledOutput();
            }}
          >
            New composition
          </button>
        </div>

        {compositions.length > 0 && (
          <div className="composer-record-list">
            {compositions.map(({ composition }) => (
              <div
                className="composer-record-card"
                key={compositionKey(composition)}
              >
                <div>
                  <strong>{composition.title}</strong>
                  <small>
                    {compositionKey(composition)} · {composition.components.length} refs
                  </small>
                </div>
                <div className="composer-record-actions">
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => loadComposition(composition)}
                  >
                    Load
                  </button>
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => startCompositionVersion(composition)}
                  >
                    New version
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="composer-grid">
          <label>
            Composition ID
            <input
              value={compositionEditor.id}
              onChange={(event) => {
                setCompositionEditor((current) => ({
                  ...current,
                  id: event.target.value,
                }));
                resetCompiledOutput();
              }}
              placeholder="repo-task"
            />
          </label>
          <label>
            Version
            <input
              value={compositionEditor.version}
              onChange={(event) => {
                setCompositionEditor((current) => ({
                  ...current,
                  version: event.target.value,
                }));
                resetCompiledOutput();
              }}
              placeholder="1.0.0"
            />
          </label>
          <label>
            Title
            <input
              value={compositionEditor.title}
              onChange={(event) => {
                setCompositionEditor((current) => ({
                  ...current,
                  title: event.target.value,
                }));
                resetCompiledOutput();
              }}
            />
          </label>
        </div>

        <label>
          Description <span className="field-optional">Optional</span>
          <input
            value={compositionEditor.description}
            onChange={(event) => {
              setCompositionEditor((current) => ({
                ...current,
                description: event.target.value,
              }));
              resetCompiledOutput();
            }}
          />
        </label>

        <label>
          Separator
          <textarea
            rows={2}
            value={compositionEditor.separator}
            onChange={(event) => {
              setCompositionEditor((current) => ({
                ...current,
                separator: event.target.value,
              }));
              resetCompiledOutput();
            }}
          />
        </label>

        <div className="composer-component-picker">
          <h4>Component versions</h4>
          {components.length === 0 ? (
            <p className="status">Create a component before building a composition.</p>
          ) : (
            components.map(({ component }) => {
              const key = componentKey(component);
              const item = items.find((candidate) => itemKey(candidate) === key);
              return (
                <div className="composer-component-row" key={key}>
                  <label className="checkbox-field">
                    <input
                      type="checkbox"
                      checked={selectedKeys.has(key)}
                      onChange={() => toggleComponent(component)}
                    />
                    <span>
                      <strong>{component.title}</strong>
                      <small>{key}</small>
                    </span>
                  </label>
                  {item && (
                    <div className="composer-component-controls">
                      <label className="checkbox-field">
                        <input
                          type="checkbox"
                          checked={item.enabled}
                          onChange={(event) =>
                            updateItem(key, { enabled: event.target.checked })
                          }
                        />
                        Enabled
                      </label>
                      <label>
                        Priority
                        <input
                          type="number"
                          value={item.priority}
                          onChange={(event) =>
                            updateItem(key, {
                              priority: Number(event.target.value),
                            })
                          }
                        />
                      </label>
                      <label>
                        Order
                        <input
                          type="number"
                          min={0}
                          value={item.order}
                          onChange={(event) =>
                            updateItem(key, {
                              order: Number(event.target.value),
                            })
                          }
                        />
                      </label>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="form-actions form-actions--balanced">
          <button
            type="button"
            className="secondary-action"
            onClick={() => void handleCompositionSave()}
            disabled={isBusy || items.length === 0}
          >
            Save composition
          </button>
          <div className="form-actions__primary">
            <button
              type="button"
              className="secondary-action"
              onClick={() => void compile(false)}
              disabled={isBusy || items.length === 0}
            >
              Compile preview
            </button>
            <button
              type="button"
              onClick={() => void compile(true)}
              disabled={isBusy || items.length === 0}
            >
              Compile &amp; copy
            </button>
          </div>
        </div>

        <label>
          Editable compiled output
          <textarea
            rows={14}
            value={editableOutput}
            disabled={compiledSource === null}
            onChange={(event) => setEditableOutput(event.target.value)}
            placeholder="Compile a valid composition to preview the exact output."
          />
          <small>
            {compiledSource === null
              ? "No compiled output."
              : editableOutput === compiledSource
                ? `Matches deterministic source compilation · SHA-256 ${compileDigest}`
                : "Edited locally for this copy only; source components and saved composition are unchanged."}
          </small>
        </label>

        <div className="form-actions">
          <button
            type="button"
            onClick={() => void handleCopyEdited()}
            disabled={compiledSource === null}
          >
            Copy exact preview
          </button>
        </div>
      </section>

      <ClipboardCompilerPanel />
      <CaptureInboxPanel />
    </div>
  );
}
