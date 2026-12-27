import { localFragmentStore } from "./promptFragmentStore";
import type { FragmentStore } from "./promptFragmentStore";

export type FragmentEditorAccess = "pending" | "ready" | "blocked" | "unavailable";
let activeEditor: { sessionId: string; snapshot: FragmentStore | null } | null = null;

/** Hold a browser-managed, origin-wide lock; tab close/crash releases it. No timers. */
export function acquireFragmentEditor(sessionId: string, onAccess: (state: FragmentEditorAccess) => void): () => void {
  let disposed = false;
  let release = (): void => {};
  if (!navigator.locks?.request) {
    onAccess("unavailable");
    return release;
  }
  const lifetime = new Promise<void>((resolve) => { release = resolve; });
  void navigator.locks.request("prompt-vault:fragment-editor", { mode: "exclusive", ifAvailable: true }, async (lock) => {
    if (disposed) return;
    if (!lock) { onAccess("blocked"); return; }
    const editor = { sessionId, snapshot: null as FragmentStore | null };
    activeEditor = editor;
    onAccess("ready");
    try { await lifetime; }
    finally { if (activeEditor === editor) activeEditor = null; }
  }).catch(() => { if (!disposed) onAccess("unavailable"); });
  return () => { disposed = true; release(); };
}

export function rememberFragmentSnapshot(sessionId: string, snapshot: FragmentStore): void {
  if (activeEditor?.sessionId === sessionId) activeEditor.snapshot = snapshot;
}

/** Bind provenance to the state at Save, not to receipts added during the API request. */
export function prepareFragmentSessionLink(sessionId: string): (promptId: string, promptVersionId?: string) => void {
  const editor = activeEditor?.sessionId === sessionId ? activeEditor : null;
  const expected = editor?.snapshot;
  return (promptId, promptVersionId) => {
    const current = localFragmentStore().read();
    if (!current.receipts.some((receipt) => receipt.sessionId === sessionId && receipt.status === "accepted" && !receipt.promptVersionId)) return;
    if (!editor || editor !== activeEditor || !expected || JSON.stringify(current) !== JSON.stringify(expected)) {
      throw new Error("Fragment history changed or belongs to another editor. Receipts remain unlinked.");
    }
    localFragmentStore(expected).linkSession(sessionId, promptId, promptVersionId);
  };
}
