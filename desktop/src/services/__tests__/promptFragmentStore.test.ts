// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPromptFragmentIndex, promptFragmentDigest } from "../../../../src/domain/promptFragments";
import { PROMPT_FRAGMENT_STARTER_CORPUS } from "../../../../src/domain/promptFragmentCorpus";
import { FRAGMENT_STORAGE_KEY, PromptFragmentStore, suggestibleStoredFragments } from "../promptFragmentStore";
import { sha256 } from "../../../../src/domain/recovery";
import { makeSyntheticOrgRuleBundle } from "../../../../src/domain/__fixtures__/orgRuleBundle";

const first = PROMPT_FRAGMENT_STARTER_CORPUS[0];
const session = "d0faaf7c-15ed-4dab-8d67-7060955dac69";
function enabledStore(): PromptFragmentStore {
  const store = new PromptFragmentStore(localStorage);
  store.setEnabled(true);
  return store;
}
function match(): ReturnType<ReturnType<typeof createPromptFragmentIndex>["rank"]>[number] {
  return createPromptFragmentIndex([first]).rank(first.triggers[0])[0];
}

describe("app-local autocomplete persistence", () => {
  beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

  it("starts opt-out without writes and seeds only on explicit first opt-in", () => {
    const store = new PromptFragmentStore(localStorage);
    expect(store.read()).toMatchObject({ enabled: false, records: [], receipts: [] });
    expect(localStorage.length).toBe(0);
    expect(store.setEnabled(true).records).toHaveLength(6);
    expect(new PromptFragmentStore(localStorage).read().enabled).toBe(true);
  });

  it("preserves ordinary prompt keys and does not auto-refresh an existing corpus", () => {
    localStorage.setItem("ordinary-prompts", "untouched");
    const store = new PromptFragmentStore(localStorage);
    store.install([first]);
    expect(store.setEnabled(true).records).toHaveLength(1);
    expect(localStorage.getItem("ordinary-prompts")).toBe("untouched");
  });

  it("keeps versions immutable and installs a batch atomically", () => {
    const store = enabledStore();
    const before = localStorage.getItem(FRAGMENT_STORAGE_KEY);
    expect(() => store.install([{ ...first, version: "1.0.1" }, { ...first, body: "Changed body" }])).toThrow(/immutable/);
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(before);
    expect(store.install([first, { ...first, version: "1.0.1" }]).records).toHaveLength(7);
  });

  it("persists explicit per-version disable without changing the original digest", () => {
    const store = enabledStore();
    const disabled = store.setVersionEnabled(first.id, first.version, false);
    expect(suggestibleStoredFragments(disabled).some((entry) => entry.id === first.id)).toBe(false);
    expect(disabled.records[0].digest).toBe(promptFragmentDigest(first));
    expect(suggestibleStoredFragments(store.setVersionEnabled(first.id, first.version, true))).toHaveLength(6);
    expect(() => store.setVersionEnabled("absent", "1.0.0", true)).toThrow();
  });

  it("retains exact version/digest receipts across reload, undo, redo and prompt linking", () => {
    const store = enabledStore();
    const receipt = store.accept(match(), session);
    expect(receipt).toMatchObject({ fragmentId: first.id, version: first.version, digest: promptFragmentDigest(first), status: "accepted" });
    expect(JSON.stringify(receipt)).not.toContain(first.body);
    store.setReceiptStatus(receipt.id, "undone");
    store.linkSession(session, "prompt-1", "version-1");
    expect(store.read().receipts[0].promptId).toBeUndefined();
    store.setReceiptStatus(receipt.id, "accepted");
    store.linkSession(session, "prompt-1", "version-1");
    store.linkSession(session, "prompt-2", "version-2");
    expect(new PromptFragmentStore(localStorage).read().receipts[0]).toMatchObject({ promptId: "prompt-1", promptVersionId: "version-1" });
  });

  it("rechecks enabled state and integrity at acceptance time", () => {
    const store = enabledStore();
    store.setVersionEnabled(first.id, first.version, false);
    expect(() => store.accept(match(), session)).toThrow(/no longer available/);
    store.setVersionEnabled(first.id, first.version, true);
    expect(() => store.accept({ ...match(), digest: "0".repeat(64) }, session)).toThrow();
    expect(() => store.accept({ ...match(), fragment: { ...first, body: "Tampered" } }, session)).toThrow();
    store.setEnabled(false);
    expect(() => store.accept(match(), session)).toThrow();
    expect(store.read().receipts).toHaveLength(0);
  });

  it.each(["{broken", JSON.stringify({ schema: "prompt-vault-autocomplete/2" })])("preserves unreadable/unknown storage without reseeding (%s)", (raw) => {
    localStorage.setItem(FRAGMENT_STORAGE_KEY, raw);
    expect(() => new PromptFragmentStore(localStorage).read()).toThrow();
    expect(() => new PromptFragmentStore(localStorage).setEnabled(true)).toThrow();
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(raw);
  });

  it("rejects tampered digests, duplicate versions and orphaned receipts on load", () => {
    const store = enabledStore();
    store.accept(match(), session);
    const valid = store.read();
    for (const corrupt of [
      { ...valid, records: [{ ...valid.records[0], digest: "0".repeat(64) }] },
      { ...valid, records: [...valid.records, valid.records[0]] },
      { ...valid, receipts: [{ ...valid.receipts[0], fragmentId: "missing" }] },
      { ...valid, disabledVersions: ["missing@1.0.0"] },
    ]) {
      localStorage.setItem(FRAGMENT_STORAGE_KEY, JSON.stringify(corrupt));
      expect(() => store.read()).toThrow();
    }
  });

  it("fails closed on quota/availability errors, without losing prior data", () => {
    const store = enabledStore();
    const previous = localStorage.getItem(FRAGMENT_STORAGE_KEY);
    const failing = new PromptFragmentStore({ getItem: (key) => localStorage.getItem(key), setItem: () => { throw new Error("Quota"); } });
    expect(() => failing.accept(match(), session)).toThrow("Quota");
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(previous);
    expect(store.read().receipts).toHaveLength(0);
  });

  it("stores proposed references as non-suggestible data and rejects acceptance", () => {
    const store = enabledStore();
    const proposed = { ...first, id: "reference/proposed", provenance: {
      kind: "organization-standard", repository: "Nobodyworld/org-standards", fragmentId: "NW-FRAGMENT-0001",
      fragmentVersion: "1", fragmentDigest: "a".repeat(64), status: "proposed",
    } };
    const records = store.install([proposed]);
    expect(createPromptFragmentIndex(suggestibleStoredFragments(records)).rank(first.triggers[0]).every((entry) => entry.fragment.id !== proposed.id)).toBe(true);
    expect(() => store.accept({ ...match(), fragment: records.records.at(-1)!.fragment, digest: records.records.at(-1)!.digest }, session)).toThrow();
  });

  it("preserves the exact external reference in the immutable stored snapshot", () => {
    const store = enabledStore();
    const reference = { ...first, id: "reference/accepted", provenance: {
      kind: "organization-standard", repository: "Nobodyworld/org-standards", fragmentId: "NW-FRAGMENT-0001",
      fragmentVersion: "1", fragmentDigest: "a".repeat(64), status: "accepted",
    } };
    store.install([reference]);
    store.accept(createPromptFragmentIndex([reference]).rank(first.triggers[0])[0], session);
    expect(new PromptFragmentStore(localStorage).read().records.at(-1)?.fragment.provenance).toEqual(reference.provenance);
  });

  it("authors local versions without changing historical snapshots or version settings", () => {
    const store = enabledStore();
    const before = store.read().records;
    store.setVersionEnabled(first.id, first.version, false);
    const source = { id: first.id, version: first.version, digest: promptFragmentDigest(first) };
    store.author({ ...first, version: "1.0.1", body: "A new immutable body." }, source);
    expect(store.read().records.slice(0, before.length)).toEqual(before);
    expect(store.read().disabledVersions).toEqual([`${first.id}@${first.version}`]);
    expect(() => store.author({ ...first, body: "Overwrite" }, source)).toThrow(/already exists/);
    expect(() => store.author({ ...first, version: "1.0.2" })).toThrow(/already exists/);
    expect(() => store.author({ ...first, version: "1.0.2" }, { ...source, digest: "0".repeat(64) })).toThrow(/exact local/);
  });

  it("persists partial ranges as partial events, including a final remainder and undo/redo", () => {
    const store = enabledStore();
    const a = store.accept(match(), session, undefined, { kind: "partial", start: 0, end: 8 });
    const b = store.accept(match(), session, undefined, { kind: "partial", start: 8, end: first.body.length });
    expect(a.acceptance).toEqual({ kind: "partial", start: 0, end: 8, textDigest: sha256(first.body.slice(0, 8)) });
    expect(b.acceptance?.kind).toBe("partial");
    store.transitionReceipts(session, [b.id], []);
    expect(store.read().receipts.map((receipt) => receipt.status)).toEqual(["accepted", "undone"]);
    store.transitionReceipts(session, [], [b.id]);
    expect(store.read().receipts.every((receipt) => receipt.acceptance?.kind === "partial")).toBe(true);
    expect(() => store.accept(match(), session, undefined, { kind: "partial", start: 3, end: 2 })).toThrow();
    expect(() => store.accept(match(), session, undefined, { kind: "partial", start: 0, end: first.body.length + 1 })).toThrow();
  });

  it("retains legacy full receipts and rejects corrupt range receipts", () => {
    const store = enabledStore();
    store.accept(match(), session);
    const snapshot = store.read();
    delete snapshot.receipts[0].acceptance;
    delete snapshot.revision;
    localStorage.setItem(FRAGMENT_STORAGE_KEY, JSON.stringify(snapshot));
    expect(store.read().receipts[0].acceptance).toBeUndefined();
    snapshot.receipts[0].acceptance = { kind: "partial", start: 0, end: 1, textDigest: "0".repeat(64) };
    localStorage.setItem(FRAGMENT_STORAGE_KEY, JSON.stringify(snapshot));
    expect(() => store.read()).toThrow(/partial/);
  });

  it("records resolved template provenance without retaining values and refuses full/partial template receipts", () => {
    const store = enabledStore();
    const template = { ...first, id: "local/template", body: "Review {{repo}}.", slots: [{ name: "repo", required: true }] };
    store.install([template]);
    const selected = createPromptFragmentIndex([template]).rank(first.triggers[0])[0];
    expect(() => store.accept(selected, session)).toThrow(/template/);
    expect(() => store.accept(selected, session, undefined, { kind: "partial", start: 0, end: 3 })).toThrow(/partial/);
    const receipt = store.accept(selected, session, undefined, { kind: "resolved-slots", values: { repo: "synthetic/value" } });
    expect(receipt.acceptance).toEqual({ kind: "resolved-slots", textDigest: sha256("Review synthetic/value."), textLength: 23, slotNames: ["repo"] });
    expect(JSON.stringify(receipt)).not.toContain("synthetic/value");
  });

  it("refuses stale snapshots and applies receipt transitions atomically", () => {
    const store = enabledStore();
    const stale = new PromptFragmentStore(localStorage, store.read());
    const receipt = store.accept(match(), session);
    const before = localStorage.getItem(FRAGMENT_STORAGE_KEY);
    expect(() => stale.install([{ ...first, version: "1.0.1" }])).toThrow(/state changed/);
    expect(() => store.transitionReceipts(session, [receipt.id, "missing"], [])).toThrow(/history changed/);
    expect(() => store.transitionReceipts(crypto.randomUUID(), [receipt.id], [])).toThrow();
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(before);
  });

  it("never turns an external reference family into local authored versions", () => {
    const store = enabledStore();
    const external = { ...first, id: "reference/fixture", provenance: {
      kind: "organization-standard", repository: "Nobodyworld/org-standards", fragmentId: "fixture/pin",
      fragmentVersion: "1", fragmentDigest: "a".repeat(64), status: "accepted",
    } };
    store.install([external]);
    const source = { id: external.id, version: external.version, digest: promptFragmentDigest(external) };
    expect(() => store.author({ ...external, version: "1.0.1" }, source)).toThrow(/local fragments/);
    expect(() => store.author({ ...external, version: "1.0.1", provenance: { kind: "local" } }, source)).toThrow(/exact local/);
    expect(store.read().records.at(-1)?.fragment.provenance).toEqual(external.provenance);
  });
});

describe("exact-file accepted organization rule projection", () => {
  beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

  it("installs once only through the pinned import path and reuses existing local editor acceptance/undo", () => {
    const fixture = makeSyntheticOrgRuleBundle();
    const store = new PromptFragmentStore(localStorage, undefined, fixture.pin);
    const before = store.read();
    expect(() => store.importAcceptedOrgRule(fixture.raw)).toThrow(/Enable local/);
    expect(store.read()).toEqual(before);
    store.setEnabled(true);
    const unchangedLocal = store.read().records.map((record) => record.digest);
    const result = store.importAcceptedOrgRule(fixture.raw);
    expect(result.records).toHaveLength(7);
    expect(result.records.slice(0, 6).map((record) => record.digest)).toEqual(unchangedLocal);
    const imported = result.records.at(-1)!;
    expect(imported.fragment.provenance.kind).toBe("organization-standard-pinned");
    expect(imported.fragment.body).toBe(fixture.data.fragments[0].rule.text);
    const persisted = localStorage.getItem(FRAGMENT_STORAGE_KEY);
    expect(store.importAcceptedOrgRule(fixture.raw)).toEqual(result);
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(persisted);
    const match = createPromptFragmentIndex(suggestibleStoredFragments(store.read())).rank("org acceptance boundary")[0];
    expect(match.fragment.id).toBe(imported.fragment.id);
    const receipt = store.accept(match, session);
    expect(receipt.status).toBe("accepted");
    store.transitionReceipts(session, [receipt.id], []);
    expect(store.read().receipts.at(-1)?.status).toBe("undone");
    store.transitionReceipts(session, [], [receipt.id]);
    expect(store.read().receipts.at(-1)?.status).toBe("accepted");
  });

  it("rejects tampered/proposed bytes before any storage write, conflicting snapshots and generic direct installs", () => {
    const fixture = makeSyntheticOrgRuleBundle();
    const store = new PromptFragmentStore(localStorage, undefined, fixture.pin);
    store.setEnabled(true);
    const initial = localStorage.getItem(FRAGMENT_STORAGE_KEY);
    expect(() => store.importAcceptedOrgRule(fixture.raw + " ")).toThrow(/SHA/);
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(initial);
    const bad = makeSyntheticOrgRuleBundle((data) => { data.fragments[0].status = "proposed"; });
    expect(() => new PromptFragmentStore(localStorage, undefined, bad.pin).importAcceptedOrgRule(bad.raw)).toThrow(/proposed/);
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(initial);
    const imported = store.importAcceptedOrgRule(fixture.raw);
    const canonical = imported.records.at(-1)!.fragment;
    expect(() => store.install([canonical])).toThrow(/reviewed exact-byte bundle/);
    const fake = { ...canonical, body: "Spoofed policy text." };
    expect(() => store.install([fake])).toThrow(/reviewed exact-byte bundle/);
    const alternate = makeSyntheticOrgRuleBundle((data) => {
      data.fragments[0].rule.text = "Changed policy";
      data.fragments[0].rule_sha256 = sha256(JSON.stringify(data.fragments[0].rule));
    });
    const after = localStorage.getItem(FRAGMENT_STORAGE_KEY);
    expect(() => new PromptFragmentStore(localStorage, undefined, alternate.pin).importAcceptedOrgRule(alternate.raw)).toThrow();
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(after);
  });

  it("respects disabled versions and stale expected-state preflight", () => {
    const fixture = makeSyntheticOrgRuleBundle();
    const store = new PromptFragmentStore(localStorage, undefined, fixture.pin);
    store.setEnabled(true);
    const before = store.read();
    store.setEnabled(false);
    store.setEnabled(true);
    const stale = new PromptFragmentStore(localStorage, before, fixture.pin);
    const beforeAttempt = localStorage.getItem(FRAGMENT_STORAGE_KEY);
    expect(() => stale.importAcceptedOrgRule(fixture.raw)).toThrow(/changed/);
    expect(localStorage.getItem(FRAGMENT_STORAGE_KEY)).toBe(beforeAttempt);
    const imported = store.importAcceptedOrgRule(fixture.raw);
    const fragment = imported.records.at(-1)!.fragment;
    store.setVersionEnabled(fragment.id, fragment.version, false);
    const decision = createPromptFragmentIndex(suggestibleStoredFragments(store.read())).rank("org acceptance boundary");
    expect(decision).toHaveLength(0);
  });
});
