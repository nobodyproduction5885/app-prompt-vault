import React, { useEffect, useState } from "react";
import { useToast } from "./Toast";
import {
  appendCompilerEntry,
  clearCompilerSession,
  compileCompilerSession,
  configureCompilerSession,
  removeCompilerEntry,
  reorderCompilerEntry,
  undoLatestCompilerCapture,
  updateCompilerEntry,
  type CompilerSession,
  type CompiledSessionOutput,
} from "../../../src/domain/clipboardCompiler";
import {
  endCompilerSession,
  loadActiveCompilerSession,
  saveActiveCompilerSession,
  startCompilerSession,
} from "../services/compilerSessionStore";
import {
  copyTextToClipboard,
  readTextFromClipboard,
} from "../lib/clipboard";

function captureId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `capture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
}

export function ClipboardCompilerPanel(): React.JSX.Element {
  const { addToast } = useToast();
  const [session, setSession] = useState<CompilerSession | null>(null);
  const [suppliedText, setSuppliedText] = useState("");
  const [compiled, setCompiled] = useState<CompiledSessionOutput | null>(null);
  const [editableOutput, setEditableOutput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isReadingClipboard, setIsReadingClipboard] = useState(false);
  const [isPersisting, setIsPersisting] = useState(false);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const loaded = await loadActiveCompilerSession();
        if (mounted) setSession(loaded);
      } catch (caught: unknown) {
        if (mounted) {
          setError(
            caught instanceof Error
              ? caught.message
              : "Stored compiler session could not be loaded.",
          );
        }
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  const persistSession = async (next: CompilerSession): Promise<void> => {
    setIsPersisting(true);
    try {
      await saveActiveCompilerSession(next);
      setSession(next);
      setCompiled(null);
      setEditableOutput("");
      setError(null);
    } finally {
      setIsPersisting(false);
    }
  };

  const mutateSession = async (
    mutation: (current: CompilerSession) => CompilerSession,
    fallbackMessage: string,
  ): Promise<boolean> => {
    if (!session) return false;
    try {
      await persistSession(mutation(session));
      return true;
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : fallbackMessage);
      return false;
    }
  };

  const start = async (): Promise<void> => {
    setIsPersisting(true);
    try {
      const existing = await loadActiveCompilerSession();
      const next = existing ?? (await startCompilerSession());
      setSession(next);
      setCompiled(null);
      setEditableOutput("");
      setError(null);
    } catch (caught: unknown) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to start compiler session.",
      );
    } finally {
      setIsPersisting(false);
    }
  };

  const appendText = async (text: string): Promise<boolean> =>
    mutateSession(
      (current) =>
        appendCompilerEntry(current, {
          id: captureId(),
          text,
        }),
      "Unable to append capture.",
    );

  const appendSupplied = async (): Promise<void> => {
    if (!suppliedText) {
      setError("Enter text before appending a supplied capture.");
      return;
    }
    if (await appendText(suppliedText)) {
      setSuppliedText("");
    }
  };

  const appendClipboard = async (): Promise<void> => {
    if (!session) return;
    setIsReadingClipboard(true);
    setError(null);
    try {
      const text = await readTextFromClipboard();
      if (!text) {
        setError("The clipboard contains no text to append.");
        return;
      }
      await appendText(text);
    } catch {
      setError(
        "Clipboard text could not be read. Paste into the supplied-text box instead.",
      );
    } finally {
      setIsReadingClipboard(false);
    }
  };

  const update = async (
    entryId: string,
    patch: { text?: string; enabled?: boolean },
  ): Promise<void> => {
    await mutateSession(
      (current) => updateCompilerEntry(current, entryId, patch),
      "Unable to update capture.",
    );
  };

  const move = async (
    entryId: string,
    direction: -1 | 1,
  ): Promise<void> => {
    if (!session) return;
    const index = session.entries.findIndex((entry) => entry.id === entryId);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= session.entries.length) return;
    await mutateSession(
      (current) => reorderCompilerEntry(current, entryId, nextIndex),
      "Unable to reorder capture.",
    );
  };

  const remove = async (entryId: string): Promise<void> => {
    await mutateSession(
      (current) => removeCompilerEntry(current, entryId),
      "Unable to remove capture.",
    );
  };

  const configure = async (
    patch: Parameters<typeof configureCompilerSession>[1],
  ): Promise<void> => {
    await mutateSession(
      (current) => configureCompilerSession(current, patch),
      "Unable to update compiler settings.",
    );
  };

  const compile = async (copyImmediately: boolean): Promise<void> => {
    if (!session) return;
    try {
      const result = compileCompilerSession(session);
      setCompiled(result);
      setEditableOutput(result.text);
      setError(null);
      if (copyImmediately) {
        await copyTextToClipboard(result.text);
        addToast("Compiler output copied.", "success", 1800);
      }
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to compile captures.",
      );
      setCompiled(null);
      setEditableOutput("");
    }
  };

  const copyEdited = async (): Promise<void> => {
    if (!compiled) return;
    try {
      await copyTextToClipboard(editableOutput);
      addToast(
        editableOutput === compiled.text
          ? "Compiler output copied."
          : "Edited compiler output copied; session entries were not changed.",
        "success",
        1800,
      );
    } catch {
      addToast("Clipboard copy failed. The preview was preserved.", "error");
    }
  };

  const clear = async (): Promise<void> => {
    await mutateSession(
      (current) => clearCompilerSession(current),
      "Unable to clear compiler session.",
    );
  };

  const undo = async (): Promise<void> => {
    await mutateSession(
      (current) => undoLatestCompilerCapture(current),
      "Unable to undo the latest capture.",
    );
  };

  const end = async (): Promise<void> => {
    setIsPersisting(true);
    try {
      await endCompilerSession();
      setSession(null);
      setCompiled(null);
      setEditableOutput("");
      setSuppliedText("");
      setError(null);
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to end compiler session.",
      );
    } finally {
      setIsPersisting(false);
    }
  };

  return (
    <section
      className="composer-panel compiler-panel"
      aria-labelledby="clipboard-compiler-heading"
    >
      <div className="composer-panel__heading">
        <div>
          <h3 id="clipboard-compiler-heading">Clipboard compiler</h3>
          <p>
            Captures enter only through an explicit action. Normal system copy
            behavior is not intercepted.
          </p>
        </div>
        {!session ? (
          <button
            type="button"
            onClick={() => void start()}
            disabled={isPersisting}
          >
            {isPersisting ? "Starting…" : "Start session"}
          </button>
        ) : (
          <button
            type="button"
            className="secondary-action"
            onClick={() => void end()}
            disabled={isPersisting}
          >
            End session
          </button>
        )}
      </div>

      {!session ? (
        <p className="status">
          No active compilation session. Starting one does not read or modify the
          clipboard.
        </p>
      ) : (
        <>
          <div className="compiler-session-meta">
            <span>Session {session.id}</span>
            <span>Revision {session.revision}</span>
            <span>
              {session.entries.length} capture
              {session.entries.length === 1 ? "" : "s"}
            </span>
          </div>

          <label>
            Supplied capture text
            <textarea
              rows={5}
              value={suppliedText}
              onChange={(event) => setSuppliedText(event.target.value)}
              placeholder="Paste or supply text, then append it explicitly."
              disabled={isPersisting}
            />
          </label>
          <div className="form-actions form-actions--balanced">
            <button
              type="button"
              className="secondary-action"
              onClick={() => void appendSupplied()}
              disabled={isPersisting}
            >
              Append supplied text
            </button>
            <button
              type="button"
              className="secondary-action"
              onClick={() => void appendClipboard()}
              disabled={isReadingClipboard || isPersisting}
            >
              {isReadingClipboard ? "Reading…" : "Append current clipboard"}
            </button>
          </div>

          {session.entries.length > 0 && (
            <div className="compiler-entry-list">
              {session.entries.map((entry, index) => (
                <div className="compiler-entry" key={entry.id}>
                  <div className="compiler-entry__heading">
                    <label className="checkbox-field">
                      <input
                        type="checkbox"
                        checked={entry.enabled}
                        disabled={isPersisting}
                        onChange={(event) =>
                          void update(entry.id, {
                            enabled: event.target.checked,
                          })
                        }
                      />
                      Capture {index + 1}
                    </label>
                    <div className="compiler-entry__actions">
                      <button
                        type="button"
                        className="secondary-action"
                        onClick={() => void move(entry.id, -1)}
                        disabled={isPersisting || index === 0}
                        aria-label={`Move capture ${index + 1} up`}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="secondary-action"
                        onClick={() => void move(entry.id, 1)}
                        disabled={
                          isPersisting || index === session.entries.length - 1
                        }
                        aria-label={`Move capture ${index + 1} down`}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="secondary-action"
                        onClick={() => void remove(entry.id)}
                        disabled={isPersisting}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={5}
                    value={entry.text}
                    disabled={isPersisting}
                    onChange={(event) =>
                      void update(entry.id, { text: event.target.value })
                    }
                    aria-label={`Capture ${index + 1} text`}
                  />
                </div>
              ))}
            </div>
          )}

          <fieldset className="compiler-settings" disabled={isPersisting}>
            <legend>Compilation settings</legend>
            <label>
              Mode
              <select
                value={session.mode}
                onChange={(event) =>
                  void configure({
                    mode: event.target.value as CompilerSession["mode"],
                  })
                }
              >
                <option value="blocks">Blocks</option>
                <option value="lines">Normalize line endings</option>
              </select>
            </label>
            <label>
              Separator
              <textarea
                rows={2}
                value={session.separator}
                onChange={(event) =>
                  void configure({ separator: event.target.value })
                }
              />
            </label>
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={session.deduplicateExact}
                onChange={(event) =>
                  void configure({ deduplicateExact: event.target.checked })
                }
              />
              Remove exact duplicate captures
            </label>
          </fieldset>

          <div className="form-actions form-actions--balanced">
            <div className="form-actions__primary">
              <button
                type="button"
                className="secondary-action"
                onClick={() => void undo()}
                disabled={isPersisting || session.entries.length === 0}
              >
                Undo latest capture
              </button>
              <button
                type="button"
                className="secondary-action"
                onClick={() => void clear()}
                disabled={isPersisting || session.entries.length === 0}
              >
                Clear session
              </button>
            </div>
            <div className="form-actions__primary">
              <button
                type="button"
                className="secondary-action"
                onClick={() => void compile(false)}
                disabled={isPersisting || session.entries.length === 0}
              >
                Compile preview
              </button>
              <button
                type="button"
                onClick={() => void compile(true)}
                disabled={isPersisting || session.entries.length === 0}
              >
                Compile &amp; copy
              </button>
            </div>
          </div>

          <label>
            Editable compiler output
            <textarea
              rows={12}
              value={editableOutput}
              disabled={!compiled}
              onChange={(event) => setEditableOutput(event.target.value)}
              placeholder="Compile the visible enabled captures to preview output."
            />
            <small>
              {!compiled
                ? "No compiled output."
                : editableOutput === compiled.text
                  ? `Deterministic session output · SHA-256 ${compiled.digest}`
                  : "Edited for this copy only; session captures remain unchanged."}
            </small>
          </label>

          {compiled && compiled.duplicateEntryIds.length > 0 && (
            <p className="status">
              Exact dedupe excluded {compiled.duplicateEntryIds.length} capture
              {compiled.duplicateEntryIds.length === 1 ? "" : "s"}.
            </p>
          )}

          <div className="form-actions">
            <button
              type="button"
              onClick={() => void copyEdited()}
              disabled={!compiled}
            >
              Copy exact compiler preview
            </button>
          </div>
        </>
      )}

      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
