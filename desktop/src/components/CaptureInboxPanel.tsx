import React, { useEffect, useState } from "react";
import { appendCompilerEntry } from "../../../src/domain/clipboardCompiler";
import type { CaptureIntakeRecord } from "../../../src/domain/captureIntake";
import { useToast } from "./Toast";
import { isTauriAvailable } from "../lib/tauri";
import {
  dismissCaptureIntake,
  listCaptureIntake,
  markCaptureCompilerAppended,
} from "../services/captureIntakeApi";
import {
  loadActiveCompilerSession,
  saveActiveCompilerSession,
} from "../services/compilerSessionStore";

function sourceSummary(record: CaptureIntakeRecord): string {
  const source = record.source;
  return (
    source.title ??
    source.pageUrl ??
    source.linkUrl ??
    source.frameUrl ??
    source.adapter
  );
}

export function CaptureInboxPanel(): React.JSX.Element {
  const { addToast } = useToast();
  const [records, setRecords] = useState<readonly CaptureIntakeRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const nativeAvailable = isTauriAvailable();

  const load = async (): Promise<void> => {
    if (!nativeAvailable) {
      setRecords([]);
      setError(null);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      setRecords(await listCaptureIntake());
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to load capture intake.",
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [nativeAvailable]);

  const appendToCompiler = async (
    record: CaptureIntakeRecord,
  ): Promise<void> => {
    setBusyId(record.id);
    setError(null);
    try {
      const session = await loadActiveCompilerSession();
      if (!session) {
        throw new Error(
          "Start a clipboard compiler session before appending this capture.",
        );
      }

      const entryId = `intake:${record.id}`;
      if (!session.entries.some((entry) => entry.id === entryId)) {
        const next = appendCompilerEntry(session, {
          id: entryId,
          text: record.content,
        });
        await saveActiveCompilerSession(next);
      }

      await markCaptureCompilerAppended(record.id);
      addToast("Capture appended to the active compiler session.", "success", 2200);
      await load();
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to append capture.",
      );
    } finally {
      setBusyId(null);
    }
  };

  const dismiss = async (record: CaptureIntakeRecord): Promise<void> => {
    setBusyId(record.id);
    setError(null);
    try {
      await dismissCaptureIntake(record.id);
      addToast("Capture dismissed.", "success", 1800);
      await load();
    } catch (caught: unknown) {
      setError(
        caught instanceof Error ? caught.message : "Unable to dismiss capture.",
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      className="composer-panel capture-inbox-panel"
      aria-labelledby="capture-inbox-heading"
    >
      <div className="composer-panel__heading">
        <div>
          <h3 id="capture-inbox-heading">Capture inbox</h3>
          <p>
            Delivered captures remain review candidates. Source metadata is shown
            separately and never added to compiler text automatically.
          </p>
        </div>
        <button
          type="button"
          className="secondary-action"
          onClick={() => void load()}
          disabled={isLoading}
        >
          Refresh
        </button>
      </div>

      {!nativeAvailable ? (
        <p className="status">
          Capture intake review is available in the native desktop runtime.
        </p>
      ) : isLoading ? (
        <p className="status">Loading capture intake…</p>
      ) : records.length === 0 ? (
        <p className="status">No active capture intake records.</p>
      ) : (
        <div className="capture-inbox-list">
          {records.map((record) => (
            <article className="capture-inbox-card" key={record.id}>
              <div className="capture-inbox-card__meta">
                <strong>{record.kind === "link" ? "Link capture" : "Text capture"}</strong>
                <span>{record.status}</span>
                <span>{sourceSummary(record)}</span>
                <span>
                  Captured {new Date(record.capturedAt).toLocaleString()}
                </span>
                <span>
                  Route: {record.action}
                  {record.target ? ` · ${record.target}` : ""}
                </span>
              </div>

              <label>
                Captured content
                <textarea rows={6} readOnly value={record.content} />
              </label>

              {record.note && (
                <div className="capture-inbox-note">
                  <strong>Capture note</strong>
                  <p>{record.note}</p>
                </div>
              )}

              <div className="form-actions">
                {record.status === "pending-review" && (
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={() => void dismiss(record)}
                    disabled={busyId === record.id}
                  >
                    Dismiss
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void appendToCompiler(record)}
                  disabled={
                    busyId === record.id ||
                    record.status === "prompt-created" ||
                    record.status === "component-created"
                  }
                >
                  {record.status === "compiler-appended"
                    ? "Reconcile compiler append"
                    : "Append to active compiler"}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
