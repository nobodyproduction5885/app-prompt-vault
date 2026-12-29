import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { sha256 } from "../../../src/domain/recovery";
import {
  discoverSmartVariableMentions, prepareReviewedSmartTemplate,
  type ApprovedSpan, type MentionGroup,
} from "../../../src/domain/smartPromptVariables";

interface Props {
  body: string;
  onApply(original: string, template: string): void;
  onClose(): void;
}
interface Candidate { repository: string; aliases: string }
const POSSIBLE_REPO = /\b[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\b/g;
const SLOT = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const RESERVED = new Set(["now", "today", "date", "time", "uuid", "__proto__", "constructor", "prototype"]);

function startingRepositories(body: string): Candidate[] {
  const names = new Set<string>();
  for (const match of body.matchAll(POSSIBLE_REPO)) {
    names.add(match[0].toLowerCase());
    if (names.size === 16) break;
  }
  return [...names].map((repository) => ({ repository, aliases: "" }));
}
function spanKey(start: number, end: number): string { return start + ":" + end; }
function snippet(body: string, start: number, end: number): string {
  return body.slice(Math.max(0, start - 36), Math.min(body.length, end + 36)).replace(/\s+/g, " ");
}

/** Local, inert, source-bound review. No prompt write or global alias authority. */
export function SmartVariableReviewPanel({ body, onApply, onClose }: Props): React.JSX.Element {
  const [original] = useState(body);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const occurrenceId = useId();
  useEffect(() => { headingRef.current?.focus(); }, []);
  const [repositories, setRepositories] = useState<Candidate[]>(() => startingRepositories(body));
  const [repoInput, setRepoInput] = useState("");
  const [slots, setSlots] = useState(["subject_repo", "tool_repo"]);
  const [slotInput, setSlotInput] = useState("");
  const [groupSlots, setGroupSlots] = useState<Record<string, string>>({});
  const [approved, setApproved] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const stale = original !== body;

  const scan = useMemo(() => {
    try {
      return { groups: discoverSmartVariableMentions(original, repositories.map((item) => ({
        repository: item.repository,
        aliasHints: item.aliases.split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean),
      }))), error: "" };
    } catch (error) {
      return { groups: [] as MentionGroup[],
        error: error instanceof Error ? error.message : "Unable to scan repository mentions." };
    }
  }, [original, repositories]);

  const choices = useMemo((): ApprovedSpan[] => scan.groups.flatMap((group) =>
    group.spans.flatMap((span) => {
      const slot = approved[spanKey(span.start, span.end)];
      return slot ? [{ start: span.start, end: span.end,
        exactText: original.slice(span.start, span.end), slot }] : [];
    }),
  ), [approved, original, scan.groups]);
  const unresolved = scan.groups.reduce((sum, group) =>
    sum + group.spans.filter((span) => !approved[spanKey(span.start, span.end)]).length, 0);
  const slotCounts = slots.map((slot) => ({
    slot, count: choices.filter((span) => span.slot === slot).length,
  })).filter((entry) => entry.count > 0);

  const preview = useMemo(() => {
    if (choices.length === 0) return { template: original, error: "" };
    try {
      return { template: prepareReviewedSmartTemplate(original, sha256(original), choices).template,
        error: "" };
    } catch (error) {
      return { template: original,
        error: error instanceof Error ? error.message : "Invalid reviewed bindings." };
    }
  }, [choices, original]);

  function addRepository(): void {
    try {
      const next = [...repositories, { repository: repoInput.trim(), aliases: "" }];
      if (next.length > 24) throw new Error("At most 24 candidate repositories per review.");
      discoverSmartVariableMentions(original, next.map((entry) => ({ repository: entry.repository })));
      setRepositories(next); setRepoInput(""); setApproved({}); setGroupSlots({}); setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Invalid repository display name.");
    }
  }
  function addSlot(): void {
    const value = slotInput.trim();
    if (!SLOT.test(value) || RESERVED.has(value) || slots.includes(value) || slots.length >= 32) {
      setMessage("Choose a new unique slot name (max 32 slots; letters, numbers, dots, hyphens and underscores).");
      return;
    }
    setSlots((current) => [...current, value]); setSlotInput(""); setMessage("");
  }
  function approveGroup(group: MentionGroup, explicitSlot?: string): void {
    const slot = explicitSlot ?? groupSlots[group.spelling];
    if (stale || !slot || !slots.includes(slot)) return;
    setGroupSlots((current) => ({ ...current, [group.spelling]: slot }));
    setApproved((current) => {
      const next = { ...current };
      for (const span of group.spans) next[spanKey(span.start, span.end)] = slot;
      return next;
    });
  }

  return <section className="smart-variable-review" aria-label="Review repository mentions"
    data-feedback-private data-feedback-redact>
    <header>
      <h3 ref={headingRef} tabIndex={-1}>Review repository names</h3>
      <p>Each proposed replacement needs approval. Display labels are not verified GitHub identities.</p>
      <button type="button" className="secondary-action" onClick={onClose}>Close review</button>
    </header>
    {stale && <p role="alert">The editor changed. Close and reopen the review to rescan.</p>}
    <h4>Repository names and possible nicknames</h4>
    {repositories.map((item, index) =>
      <div className="smart-variable-review__repo" key={item.repository}>
        <strong>{item.repository}</strong>
        <label>Possible nicknames (comma-separated)
          <input aria-label={"Possible nicknames for " + item.repository}
            type="text" maxLength={512} value={item.aliases} data-feedback-private data-feedback-redact
            onChange={(event) => {
              setRepositories((current) => current.map((repo, i) =>
                i === index ? { ...repo, aliases: event.target.value } : repo));
              setApproved({}); setGroupSlots({});
            }} />
        </label>
        <button type="button" className="secondary-action" onClick={() => {
          setRepositories((current) => current.filter((_, i) => i !== index));
          setApproved({}); setGroupSlots({});
        }}>Remove name</button>
      </div>)}
    <div className="smart-variable-review__add">
      <input type="text" aria-label="Additional repository display name"
        value={repoInput} onChange={(event) => setRepoInput(event.target.value)}
        placeholder="nobodyproduction5885/app-prompt-vault" data-feedback-private data-feedback-redact />
      <button type="button" className="secondary-action" onClick={addRepository}>Add repository</button>
    </div>
    <h4>Independent variable slots</h4>
    <p>{slots.map((slot) => "{{" + slot + "}}").join(" · ")}</p>
    <div className="smart-variable-review__add">
      <input aria-label="New variable slot name" value={slotInput}
        onChange={(event) => setSlotInput(event.target.value)} data-feedback-private data-feedback-redact />
      <button type="button" className="secondary-action" onClick={addSlot}>Add slot</button>
    </div>
    {message && <p role="alert">{message}</p>}
    {scan.error && <p role="alert">{scan.error}</p>}
    {!scan.error && scan.groups.length === 0 && <p role="status">
      No matching references. Add a repository name or nickname hint.
    </p>}
    {scan.groups.map((group, index) => <div className="smart-variable-review__group"
      key={group.spelling + ":" + index}>
      <strong>{group.spelling} — {group.count} occurrence(s)</strong>
      <p>{group.reason}{group.overlapsAnotherGroup ? " · overlapping suggestions" : ""}
        {" · candidates: " + (group.candidateRepositories.join(", ") || "uncertain")}</p>
      <div className="smart-variable-review__add">
        <select aria-label={"Group slot for " + group.spelling}
          value={groupSlots[group.spelling] ?? ""}
          onChange={(event) => setGroupSlots((current) => ({ ...current,
            [group.spelling]: event.target.value }))}>
          <option value="">Choose a slot</option>
          {slots.map((slot) => <option value={slot} key={slot}>{slot}</option>)}
        </select>
        <button type="button" className="secondary-action"
          disabled={!groupSlots[group.spelling] || stale}
          onClick={() => approveGroup(group)}>Approve this spelling</button>
        {slots.slice(0, 2).map((slot) =>
          <button type="button" key={slot} className="secondary-action"
            aria-label={"Bind all " + group.spelling + " to " + slot}
            aria-pressed={group.spans.every((span) =>
              approved[spanKey(span.start, span.end)] === slot)}
            disabled={stale} onClick={() => approveGroup(group, slot)}>
            Bind all to {slot}
          </button>)}
      </div>
      <ul className="smart-variable-review__occurrences">{group.spans.map((span) => {
        const key = spanKey(span.start, span.end);
        const contextId = `${occurrenceId}-context-${index}-${span.start}-${span.end}`;
        return <li key={key}>
          <span id={contextId}>{snippet(original, span.start, span.end)} (offset {span.start})</span>
          <label>Bind this occurrence
            <select aria-label={"Bind occurrence at " + span.start} aria-describedby={contextId} disabled={stale}
              value={approved[key] ?? ""}
              onChange={(event) => setApproved((current) => ({ ...current,
                [key]: event.target.value }))}>
              <option value="">Keep original</option>
              {slots.map((slot) => <option value={slot} key={slot}>{slot}</option>)}
            </select>
          </label>
        </li>;
      })}</ul>
    </div>)}
    {preview.error && <p role="alert">{preview.error}</p>}
    <label>Reviewed full template preview
      <textarea readOnly rows={8} aria-label="Reviewed full template preview"
        value={preview.template} data-feedback-private data-feedback-redact />
    </label>
    <p role="status">{choices.length} approved occurrence(s); {unresolved} suggested
      occurrence(s) left unchanged.</p>
    {slotCounts.length > 0 && <p>Bound per slot: {slotCounts.map((entry) =>
      entry.slot + ": " + entry.count).join(" · ")}</p>}
    <button type="button" className="primary-action" disabled={
      stale || Boolean(scan.error || preview.error) || choices.length === 0
    } onClick={() => onApply(original, preview.template)}>
      Apply reviewed template to draft
    </button>
  </section>;
}
