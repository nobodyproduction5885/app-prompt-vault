import React, { useState } from "react";
import { PROMPT_FRAGMENT_SCHEMA } from "../../../src/domain/promptFragments";
import type { PromptFragment, PromptFragmentProvenance } from "../../../src/domain/promptFragments";
import { ORG_RULE_PILOT_PIN } from "../../../src/domain/orgStandardImport";
import type { FragmentStore, PromptFragmentStore } from "../services/promptFragmentStore";

export function FragmentSource({ provenance }: { provenance: PromptFragmentProvenance }): React.JSX.Element {
  if (provenance.kind === "local") return <small>Local fragment</small>;
  if (provenance.kind === "organization-standard-pinned") {
    return <details><summary>Pinned accepted organization rule · source inspected locally</summary>
      <code>{provenance.repository} · {provenance.fragmentId}</code>
      <small>Local projection revision only; no numeric canonical rule version exists.</small>
      <code>Source commit: {provenance.sourceCommit}</code>
      <code>Rule SHA-256: {provenance.ruleDigest}</code>
      <code>Source snapshot SHA-256: {provenance.sourceSnapshotSha256}</code>
      <code>Bundle file SHA-256: {provenance.bundleSha256}</code>
      <small>The byte pin checks this reviewed input; hashes do not authenticate an owner or prove current GitHub freshness or organization adoption.</small>
    </details>;
  }
  return <details><summary>Pinned external reference · {provenance.status}</summary>
    <code>{provenance.repository} · {provenance.fragmentId} · v{provenance.fragmentVersion}</code>
    <code>{provenance.fragmentDigest}</code><small>Stored reference only; no live status check.</small>
  </details>;
}

interface Props {
  store: FragmentStore;
  writable: boolean;
  mutate(action: (store: PromptFragmentStore) => void): void;
}
const blank = { id: "", version: "1.0.0", title: "", description: "", body: "", triggers: "", aliases: "", applicability: "", slots: "" };
const lines = (value: string): string[] => value.split("\n").map((line) => line.trim()).filter(Boolean);

export function FragmentLibrary({ store, writable, mutate }: Props): React.JSX.Element {
  const [draft, setDraft] = useState(blank);
  const [source, setSource] = useState<{ id: string; version: string; digest: string }>();
  const [authoring, setAuthoring] = useState(false);
  const [message, setMessage] = useState("");

  async function importPinnedFile(file: File): Promise<void> {
    try {
      if (!writable) throw new Error("Fragment editor access is unavailable.");
      if (file.size > 50_000) throw new Error("This pilot accepts only the small, reviewed task-bundle JSON.");
      const raw = await file.text();
      mutate((storage) => storage.importAcceptedOrgRule(raw));
      setMessage("Pinned accepted-rule import verified. Its text is now a local, undoable suggestion; no policy or prompt was automatically adopted.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The pinned accepted-rule import was rejected.");
    }
  }

  function start(fragment?: PromptFragment, digest?: string): void {
    setSource(fragment && digest ? { id: fragment.id, version: fragment.version, digest } : undefined);
    setDraft(fragment ? {
      id: fragment.id, version: "", title: fragment.title, description: fragment.description ?? "", body: fragment.body,
      triggers: fragment.triggers.join("\n"), aliases: fragment.aliases.join("\n"), applicability: fragment.applicability.join("\n"),
      slots: fragment.slots.map((slot) => slot.name + (slot.required ? "" : "?")).join("\n"),
    } : blank);
    setAuthoring(true);
    setMessage("");
  }

  function save(): void {
    try {
      mutate((storage) => storage.author({
        schema: PROMPT_FRAGMENT_SCHEMA, id: draft.id.trim(), version: draft.version.trim(), title: draft.title,
        description: draft.description.trim() || undefined, body: draft.body, triggers: lines(draft.triggers),
        aliases: lines(draft.aliases), applicability: lines(draft.applicability),
        slots: lines(draft.slots).map((slot) => ({ name: slot.endsWith("?") ? slot.slice(0, -1) : slot, required: !slot.endsWith("?") })),
        state: "enabled", provenance: { kind: "local" },
      }, source));
      setAuthoring(false);
      setMessage("Saved an immutable local version. Other versions and their settings are unchanged.");
    } catch (error) {
      setMessage(error instanceof Error && !error.message.startsWith("[") ? error.message : "Check the ID, version, title, body, unique phrases and slot declarations. Version must be MAJOR.MINOR.PATCH.");
    }
  }

  return <details className="prompt-autocomplete__library">
    <summary>Manage fragments ({store.records.length} versions)</summary>
    <p>Versions are immutable. Enable or disable each exact version; multiple matching versions remain an explicit choice. Local profile only.</p>
    <button type="button" disabled={!writable} onClick={() => start()}>Create local fragment</button>
    <details className="prompt-autocomplete__import">
      <summary>Import one reviewed organization rule (manual pilot)</summary>
      <p>Choose the exact JSON task bundle produced by the qualified org-standards pilot. Nothing is fetched from GitHub or installed automatically. Only one accepted governance rule is projected locally.</p>
      <code>Expected bundle SHA-256: {ORG_RULE_PILOT_PIN.bundleSha256}</code>
      <code>Source: {ORG_RULE_PILOT_PIN.sourceCommit}</code>
      <label>Reviewed organization task bundle
        <input type="file" accept=".json,application/json" disabled={!writable || !store.enabled}
          onChange={(event) => {
            const input = event.currentTarget;
            const selected = input.files?.[0];
            if (!selected) return;
            void importPinnedFile(selected).finally(() => { input.value = ""; });
          }} />
      </label>
      <small>Enable local fragment autocomplete first. The selected file is checked against the fixed reviewed source pin; it is never uploaded. The derived v0.0.1 label belongs only to this Prompt Vault projection, not to the organization rule.</small>
    </details>
    {authoring && <fieldset disabled={!writable} className="prompt-autocomplete__author">
      <legend>{source ? `New version of ${source.id}` : "New local fragment"}</legend>
      {(["id", "version", "title"] as const).map((field) => <label key={field}>
        Fragment {field}<input value={draft[field]} readOnly={field === "id" && Boolean(source)} maxLength={field === "id" ? 128 : field === "version" ? 64 : 300}
          onChange={(event) => setDraft({ ...draft, [field]: event.target.value })} />
      </label>)}
      {(["description", "body", "triggers", "aliases", "applicability", "slots"] as const).map((field) => <label key={field}>
        Fragment {field}<textarea rows={field === "body" ? 5 : 2} value={draft[field]} maxLength={field === "body" ? 50_000 : 6500}
          onChange={(event) => setDraft({ ...draft, [field]: event.target.value })} />
      </label>)}
      <small>One trigger, alias, applicability tag or slot per line. Slots use {"{{name}}"} in the body; append ? to an optional slot declaration. Context tags: repository/owner/repo, workflow/class, tool/class, task/class, mode/create or mode/edit.</small>
      <div><button type="button" onClick={save}>Save fragment version</button>{" "}
        <button type="button" onClick={() => setAuthoring(false)}>Cancel authoring</button></div>
    </fieldset>}
    {message && <p role="status">{message}</p>}
    <ul>{store.records.map(({ fragment, digest }) => <li key={`${fragment.id}@${fragment.version}`}>
      <details><summary>{fragment.title} · {fragment.id} · v{fragment.version}</summary>
        <code>{digest}</code><FragmentSource provenance={fragment.provenance} />
        <p>{fragment.description}</p><pre>{fragment.body}</pre>
        <small>State: {fragment.state}. Triggers: {fragment.triggers.join(", ")}. Aliases: {fragment.aliases.join(", ") || "none"}.</small>
        <small>Applicability: {fragment.applicability.join(", ") || "unscoped"}. Slots: {fragment.slots.map((slot) => `${slot.name} (${slot.required ? "required" : "optional"})`).join(", ") || "none"}.</small>
        <label className="checkbox-field"><input type="checkbox" disabled={!writable}
          checked={!store.disabledVersions.includes(`${fragment.id}@${fragment.version}`)}
          onChange={(event) => { try { mutate((storage) => storage.setVersionEnabled(fragment.id, fragment.version, event.target.checked)); } catch { setMessage("Version setting was not saved. Reload autocomplete to check access or stale state."); } }} />
          Enable {fragment.id} v{fragment.version}</label>
        <small>Only enabled local or accepted external records with valid slots can be suggested.</small>
        {fragment.provenance.kind === "local" && <button type="button" disabled={!writable} onClick={() => start(fragment, digest)}>New version of {fragment.id} v{fragment.version}</button>}
      </details>
    </li>)}</ul>
  </details>;
}
