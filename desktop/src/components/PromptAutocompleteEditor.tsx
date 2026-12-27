import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPromptFragmentIndex, nextFragmentWordEnd, resolveFragmentSlots } from "../../../src/domain/promptFragments";
import type { FragmentContext, PromptFragmentMatch } from "../../../src/domain/promptFragments";
import { FRAGMENT_STORAGE_KEY, localFragmentStore, suggestibleStoredFragments } from "../services/promptFragmentStore";
import type { FragmentInsertion, FragmentStore, PromptFragmentStore } from "../services/promptFragmentStore";
import { acquireFragmentEditor, rememberFragmentSnapshot } from "../services/fragmentEditorAccess";
import type { FragmentEditorAccess } from "../services/fragmentEditorAccess";
import { FragmentLibrary, FragmentSource } from "./FragmentLibrary";
import "./PromptAutocompleteEditor.css";

interface Props {
  value: string;
  onChange(value: string): void;
  sessionId: string;
  promptId?: string;
  "data-feedback-id": string;
  "data-feedback-private": true;
  "data-feedback-redact": true;
  placeholder?: string;
}
interface Continuation { match: PromptFragmentMatch; base: string; end: number }
interface Snapshot { value: string; start: number; end: number; receipts: string[]; continuation?: Continuation }
interface History { past: Snapshot[]; present: Snapshot; future: Snapshot[] }
const STORAGE_ERROR = "Autocomplete storage is unavailable or invalid. Your prompt is still editable; stored fragments have been left intact.";

export function PromptAutocompleteEditor({ value, onChange, sessionId, promptId, "data-feedback-id": feedbackId, placeholder }: Props): React.JSX.Element {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState((): { store: FragmentStore | null; error: string | null } => {
    try { return { store: localFragmentStore().read(), error: null }; }
    catch { return { store: null, error: STORAGE_ERROR }; }
  });
  const [focused, setFocused] = useState(false);
  const [selection, setSelection] = useState({ start: value.length, end: value.length });
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [access, setAccess] = useState<FragmentEditorAccess>("pending");
  const [accessAttempt, setAccessAttempt] = useState(0);
  const [stale, setStale] = useState(false);
  const [context, setContext] = useState<FragmentContext>({});
  const [slotDraft, setSlotDraft] = useState<{ match: PromptFragmentMatch; before: string; values: Record<string, string> } | null>(null);
  const internalFocus = useRef(false);
  const writable = access === "ready" && !stale && Boolean(loaded.store);
  const history = useRef<History>({ past: [], present: { value, start: value.length, end: value.length, receipts: [] }, future: [] });
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);
  const index = useMemo(() => createPromptFragmentIndex(loaded.store ? suggestibleStoredFragments(loaded.store) : [], { ...context, mode: promptId ? "edit" : "create" }), [loaded.store, context, promptId]);
  const lineStart = value.lastIndexOf("\n") + 1;
  const line = value.slice(lineStart);
  const indentation = line.match(/^[\t ]*/)?.[0] ?? "";
  const query = line.slice(indentation.length);
  const pendingContinuation = history.current.present.continuation;
  const continuation = pendingContinuation && index.has(pendingContinuation.match.digest) ? pendingContinuation : undefined;
  const found = writable && focused && !composing && !slotDraft && selection.start === value.length && selection.end === value.length && dismissed !== value
    ? continuation ? { kind: "suggestion" as const, suggestion: continuation.match, candidates: [continuation.match] } : index.choose(query)
    : { kind: "none" as const, candidates: [] };
  const decision = found.kind === "suggestion" && value === value.slice(0, lineStart) + indentation + found.suggestion.fragment.body
    ? { kind: "none" as const, candidates: [] } : found;
  const suggestion = decision.kind === "suggestion" ? decision.suggestion : null;
  const receipts = loaded.store?.receipts.filter((receipt) => receipt.sessionId === sessionId || (promptId && receipt.promptId === promptId)) ?? [];
  useEffect(() => acquireFragmentEditor(sessionId, setAccess), [sessionId, accessAttempt]);
  useEffect(() => { if (access === "ready" && loaded.store) rememberFragmentSnapshot(sessionId, loaded.store); }, [access, loaded.store, sessionId]);

  useEffect(() => {
    function check(): void {
      try {
        if (JSON.stringify(localFragmentStore().read()) !== JSON.stringify(loaded.store)) {
          setStale(true);
          setLoaded((state) => ({ ...state, error: "Fragment state changed in this profile. Reload autocomplete before using fragments or history." }));
        }
      } catch { setStale(true); setLoaded((state) => ({ ...state, error: STORAGE_ERROR })); }
    }
    function storage(event: StorageEvent): void { if (event.key === FRAGMENT_STORAGE_KEY || event.key === null) check(); }
    window.addEventListener("storage", storage);
    window.addEventListener("focus", check);
    return () => { window.removeEventListener("storage", storage); window.removeEventListener("focus", check); };
  }, [loaded.store]);

  useLayoutEffect(() => {
    if (history.current.present.value !== value) {
      // An external restore/reset must never undo into another draft or prompt.
      history.current = { past: [], present: { value, start: value.length, end: value.length, receipts: [] }, future: [] };
    }
    const next = pendingSelection.current;
    if (next && input.current) {
      input.current.setSelectionRange(next.start, next.end);
      setSelection({ start: next.start, end: next.end });
      pendingSelection.current = null;
      internalFocus.current = true;
      input.current.focus();
      internalFocus.current = false;
    }
  }, [value]);

  useLayoutEffect(() => {
    if (mirror.current && input.current) {
      mirror.current.scrollTop = input.current.scrollTop;
      mirror.current.scrollLeft = input.current.scrollLeft;
    }
  }, [value, suggestion]);

  function refresh(): void {
    try { setLoaded({ store: localFragmentStore().read(), error: null }); setStale(false); }
    catch { setLoaded({ store: null, error: STORAGE_ERROR }); }
  }

  function checkedStore(): PromptFragmentStore {
    if (!writable || !loaded.store) throw new Error("Fragment editing is unavailable in this window. Reload or retry fragment access.");
    if (JSON.stringify(localFragmentStore().read()) !== JSON.stringify(loaded.store)) {
      setStale(true);
      setLoaded((state) => ({ ...state, error: "Fragment state changed. Reload autocomplete before trying again." }));
      throw new Error("Fragment state changed. Reload autocomplete before trying again.");
    }
    return localFragmentStore(loaded.store);
  }

  function mutate(action: (store: PromptFragmentStore) => void): void {
    action(checkedStore());
    refresh();
  }

  function focusInput(): void {
    internalFocus.current = true;
    input.current?.focus();
    internalFocus.current = false;
  }

  function select(): void {
    if (!input.current || pendingSelection.current) return;
    const next = { start: input.current.selectionStart, end: input.current.selectionEnd };
    setSelection(next);
    history.current.present.start = next.start;
    history.current.present.end = next.end;
  }

  function commit(next: Snapshot): void {
    const current = history.current;
    if (next.value === current.present.value) return;
    current.past = [...current.past, current.present].slice(-100);
    current.present = next;
    current.future = [];
    pendingSelection.current = { start: next.start, end: next.end };
    setSelection({ start: next.start, end: next.end });
    setDismissed(null);
    onChange(next.value);
  }

  function moveHistory(redo: boolean): void {
    const current = history.current;
    const from = redo ? current.future : current.past;
    const next = from.at(-1);
    if (!next) return;
    // Receipts describe explicit use, not a claim that subsequently edited text is unchanged.
    try {
      const undo = current.present.receipts.filter((entry) => !next.receipts.includes(entry));
      const redoIds = next.receipts.filter((entry) => !current.present.receipts.includes(entry));
      if (undo.length || redoIds.length) { checkedStore().transitionReceipts(sessionId, undo, redoIds); refresh(); }
    } catch { setStale(true); setLoaded((state) => ({ ...state, error: "Undo/redo was refused because fragment history could not be updated. Text and history are unchanged; reload autocomplete to retry." })); return; }
    from.pop();
    (redo ? current.past : current.future).push(current.present);
    current.present = next;
    pendingSelection.current = { start: next.start, end: next.end };
    setSelection({ start: next.start, end: next.end });
    setDismissed(next.continuation ? null : next.value);
    onChange(next.value);
  }
  const historyAction = useRef(moveHistory);
  historyAction.current = moveHistory;
  useEffect(() => {
    const element = input.current;
    function beforeInput(event: InputEvent): void {
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        event.preventDefault();
        historyAction.current(event.inputType === "historyRedo");
      }
    }
    element?.addEventListener("beforeinput", beforeInput);
    return () => element?.removeEventListener("beforeinput", beforeInput);
  }, []);

  function accept(match: PromptFragmentMatch, portion: "full" | "word" = "full", values?: Record<string, string>): void {
    const element = input.current;
    if (!element || composing || element.selectionStart !== value.length || element.selectionEnd !== value.length) return;
    try {
      const storage = checkedStore();
      if (match.fragment.slots.length && !values) { setSlotDraft({ match, before: value, values: {} }); return; }
      if (slotDraft && slotDraft.before !== value) throw new Error("The prompt changed while slots were open.");
      const start = continuation?.end ?? 0;
      const end = portion === "word" ? nextFragmentWordEnd(match.fragment.body, start) : match.fragment.body.length;
      const partial = portion === "word" || Boolean(continuation);
      const insertion: FragmentInsertion = values ? { kind: "resolved-slots", values } : partial ? { kind: "partial", start, end } : { kind: "full" };
      const text = values ? resolveFragmentSlots(match.fragment, values) : match.fragment.body.slice(0, end);
      const base = continuation?.base ?? value.slice(0, lineStart) + indentation;
      const nextValue = base + text;
      if (nextValue === value) return;
      const receipt = storage.accept(match, sessionId, promptId, insertion);
      commit({ value: nextValue, start: nextValue.length, end: nextValue.length, receipts: [...history.current.present.receipts, receipt.id],
        continuation: partial && end < match.fragment.body.length ? { match, base, end } : undefined });
      setDismissed(partial && end < match.fragment.body.length ? null : nextValue);
      setSlotDraft(null);
      refresh();
    } catch {
      setLoaded((state) => ({ ...state, error: "The suggestion could not be recorded. No text was inserted. Reload autocomplete to check storage or stale fragments." }));
      setDismissed(value);
    }
  }

  return <div className="prompt-autocomplete" data-feedback-private data-feedback-redact
    onKeyDown={(event) => {
      // Authoring/context inputs belong to the enclosing prompt form but never submit it.
      if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing && event.keyCode !== 229) event.preventDefault();
    }}>
    <label htmlFor={id}>Prompt</label>
    <div className="prompt-autocomplete__field">
      <textarea id={id} ref={input} required rows={14} value={value} placeholder={placeholder}
        aria-describedby={`${id}-help`} data-feedback-id={feedbackId} data-feedback-private data-feedback-redact
        onFocus={() => {
          setFocused(true); select();
          if (!internalFocus.current) { try { checkedStore(); } catch { if (access === "ready" && loaded.store) { setStale(true); setLoaded((state) => ({ ...state, error: "Fragment state changed. Reload autocomplete to refresh suggestions." })); } } }
        }}
        onBlur={(event) => { if (!event.currentTarget.parentElement?.parentElement?.contains(event.relatedTarget as Node | null)) setFocused(false); }}
        onSelect={select}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
        onScroll={() => { if (mirror.current && input.current) { mirror.current.scrollTop = input.current.scrollTop; mirror.current.scrollLeft = input.current.scrollLeft; } }}
        onChange={(event) => { setSlotDraft(null); commit({ value: event.target.value, start: event.target.selectionStart, end: event.target.selectionEnd, receipts: history.current.present.receipts }); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || composing || event.keyCode === 229) return;
          const command = event.ctrlKey || event.metaKey;
          if (command && !event.altKey && (event.key.toLowerCase() === "z" || event.key.toLowerCase() === "y")) {
            event.preventDefault();
            moveHistory(event.key.toLowerCase() === "y" || event.shiftKey);
          } else if (event.key === "Escape" && decision.kind !== "none") {
            event.preventDefault(); setDismissed(value);
          } else if (event.key === "Tab" && !event.shiftKey && !command && !event.altKey && suggestion) {
            event.preventDefault(); accept(suggestion);
          }
        }} />
      {suggestion && <div ref={mirror} className="prompt-autocomplete__mirror" aria-hidden="true">
        <span className="prompt-autocomplete__spacer">{value}</span>
        <span className="prompt-autocomplete__ghost">{"\n↳ "}{suggestion.fragment.body.slice(continuation?.end ?? 0)}</span>
      </div>}
    </div>
    <label className="checkbox-field">
      <input type="checkbox" checked={loaded.store?.enabled ?? false} disabled={!writable}
        onChange={(event) => {
          try { mutate((storage) => storage.setEnabled(event.target.checked)); setDismissed(null); }
          catch { setLoaded((state) => ({ ...state, error: STORAGE_ERROR })); }
        }} />
      Local fragment autocomplete
    </label>
    <small id={`${id}-help`}>Type a short phrase on the last line. Tab or Accept replaces that line; Escape dismisses. Ctrl/Cmd+Z undoes. Suggestions stay local.</small>
    {suggestion && <div className="prompt-autocomplete__suggestion" role="status">
      <span>{suggestion.fragment.title} · v{suggestion.fragment.version}</span>
      <button type="button" onClick={() => accept(suggestion)}>{suggestion.fragment.slots.length ? "Fill fragment slots" : continuation ? "Accept remaining text" : "Accept fragment"}</button>
      {!suggestion.fragment.slots.length && <button type="button" onClick={() => accept(suggestion, "word")}>Accept next word</button>}
      <button type="button" className="secondary" onClick={() => setDismissed(value)}>Dismiss</button>
      <details><summary>Preview fragment</summary><p>{suggestion.fragment.body}</p>
        <code>{suggestion.fragment.id} · {suggestion.digest}</code>
        <FragmentSource provenance={suggestion.fragment.provenance} /></details>
    </div>}
    {decision.kind === "ambiguous" && <div className="prompt-autocomplete__suggestion" role="status">
      <p>Several fragments match. Keep typing or choose a fragment; Tab moves focus.</p>
      {decision.candidates.map((match) => <details key={`${match.fragment.id}@${match.fragment.version}`}>
        <summary>{match.fragment.title} · v{match.fragment.version}</summary>
        <p>{match.fragment.body}</p><code>{match.fragment.id} · {match.digest}</code>
        <FragmentSource provenance={match.fragment.provenance} />
        <button type="button" onClick={() => accept(match)}>Use {match.fragment.title}</button>
      </details>)}
    </div>}
    {slotDraft && <fieldset className="prompt-autocomplete__slots" disabled={!writable}>
      <legend>Resolve fragment slots</legend>
      <p>Fill each slot as plain text. Nothing is inserted until you accept the resolved preview. Optional slots may be explicitly left empty.</p>
      <pre>{slotDraft.match.fragment.body}</pre>
      {slotDraft.match.fragment.slots.map((slot) => <div key={slot.name}>
        <label>Slot {slot.name} ({slot.required ? "required" : "optional"})<textarea rows={2} maxLength={10_000} value={Object.hasOwn(slotDraft.values, slot.name) ? slotDraft.values[slot.name] : ""}
          onChange={(event) => setSlotDraft({ ...slotDraft, values: { ...slotDraft.values, [slot.name]: event.target.value } })} /></label>
        <small>{slot.description}</small>
        {!slot.required && <button type="button" onClick={() => setSlotDraft({ ...slotDraft, values: { ...slotDraft.values, [slot.name]: "" } })}>Leave {slot.name} empty</button>}
      </div>)}
      <details><summary>Resolved preview</summary><pre>{(() => { try { return resolveFragmentSlots(slotDraft.match.fragment, slotDraft.values); } catch { return "Unresolved slots remain."; } })()}</pre></details>
      <button type="button" disabled={(() => { try { resolveFragmentSlots(slotDraft.match.fragment, slotDraft.values); return false; } catch { return true; } })()}
        onClick={() => accept(slotDraft.match, "full", slotDraft.values)}>Accept resolved fragment</button>{" "}
      <button type="button" onClick={() => { setSlotDraft(null); setDismissed(value); focusInput(); }}>Cancel slots</button>
    </fieldset>}
    <details><summary>Suggestion context</summary>
      <p>Only narrows candidates. No context is inserted into your prompt. Mode: {promptId ? "edit" : "create"}. Blank fields do not infer a context.</p>
      {(["repository", "workflow", "tool", "task"] as const).map((field) => <label key={field}>Context {field}<input maxLength={128} value={context[field] ?? ""}
        onChange={(event) => { setContext({ ...context, [field]: event.target.value.trim() }); history.current.present.continuation = undefined; setSlotDraft(null); setDismissed(null); }} /></label>)}
      <small>Use an owner/repository identity or a class label made of letters, numbers, dots, hyphens and underscores. Invalid context excludes suggestions.</small>
    </details>
    {access !== "ready" && <p role="alert">{access === "unavailable" ? "This host cannot coordinate fragment editing safely. Fragment changes are unavailable; ordinary text editing remains available." : access === "blocked" ? "Another editor owns fragments in this profile. Close that editor, then retry here. Ordinary text editing remains available." : "Checking fragment editor access…"}
      {access !== "pending" && <button type="button" onClick={() => { setAccess("pending"); setAccessAttempt((attempt) => attempt + 1); }}>Retry fragment access</button>}
    </p>}
    {loaded.error && <p role="alert">{loaded.error} <button type="button" onClick={() => { refresh(); setSlotDraft(null); history.current.present.continuation = undefined; setDismissed(null); }}>Reload autocomplete</button></p>}
    {loaded.store && <FragmentLibrary store={loaded.store} writable={writable} mutate={mutate} />}
    {receipts.length > 0 && <details className="prompt-autocomplete__history">
      <summary>Fragment history ({receipts.length})</summary>
      <p>Local acceptance history; text may have been edited since use. This history stays in this app profile and is separate from prompt backups.</p>
      <ul>{receipts.slice().reverse().map((receipt) => <li key={receipt.id}>
        <strong>{receipt.fragmentId} · v{receipt.version} · {receipt.status}</strong>
        <code>{receipt.digest}</code>
        <small>{receipt.acceptance?.kind === "partial" ? `Partial text [${receipt.acceptance.start}, ${receipt.acceptance.end}) · ${receipt.acceptance.textDigest}` : receipt.acceptance?.kind === "resolved-slots" ? `Resolved slots: ${receipt.acceptance.slotNames.join(", ")} · ${receipt.acceptance.textLength} characters · ${receipt.acceptance.textDigest}` : "Full fragment body"}</small>
        {receipt.promptVersionId && <small>Saved version: {receipt.promptVersionId}</small>}
        {loaded.store?.records.filter((record) => record.digest === receipt.digest).map((record) => <FragmentSource key={record.digest} provenance={record.fragment.provenance} />)}
      </li>)}</ul>
    </details>}
  </div>;
}
