import { describe, expect, it } from "vitest";
import { PROMPT_FRAGMENT_STARTER_CORPUS } from "./promptFragmentCorpus.js";
import { createPromptFragmentIndex, hasValidFragmentSlots, isPromptFragmentSuggestible, nextFragmentWordEnd, promptFragmentSchema, resolveFragmentSlots, unresolvedFragmentSlots } from "./promptFragments.js";

const base = PROMPT_FRAGMENT_STARTER_CORPUS[0];
const template = promptFragmentSchema.parse({ ...base, body: "Review {{repo}}. Notes: {{notes}}. Again {{repo}}.", slots: [{ name: "repo" }, { name: "notes", required: false }] });

describe("literal fragment slots", () => {
  it("suggests valid templates but never undeclared, unused or malformed slots", () => {
    expect(isPromptFragmentSuggestible(template)).toBe(true);
    for (const patch of [{ slots: [] }, { body: "{{missing}}" }, { body: "{{repo}} {{notes}} {{" }, { body: "{{repo}}" }]) {
      expect(isPromptFragmentSuggestible({ ...template, ...patch })).toBe(false);
    }
  });
  it("requires an explicit optional choice and performs one literal substitution", () => {
    expect(() => resolveFragmentSlots(template, { repo: "fixture/repo" })).toThrow(/explicitly/);
    const literal = '<script>alert("fixture")</script> $& ${value}';
    expect(resolveFragmentSlots(template, { repo: literal, notes: "" })).toBe(`Review ${literal}. Notes: . Again ${literal}.`);
  });
  it.each([{ repo: " " , notes: "" }, { repo: "{{notes}}", notes: "x" }, { repo: "x", notes: "", hidden: "x" }, { repo: "x".repeat(10_001), notes: "" }])("refuses unresolved or invalid slot values %j", (values) => {
    expect(() => resolveFragmentSlots(template, values)).toThrow();
  });
  it("reports exact editable marker offsets including incomplete delimiters", () => {
    expect(unresolvedFragmentSlots("a {{repo}} b {{")).toEqual([
      { token: "{{repo}}", name: "repo", start: 2, end: 10 },
      { token: "{{", name: "incomplete marker", start: 13, end: 15 },
    ]);
    expect(hasValidFragmentSlots({ ...base, body: "{{unknown}}" })).toBe(false);
  });
  it("handles property-like names only when explicitly provided", () => {
    const special = { ...template, body: "{{toString}}", slots: [{ name: "toString", required: true }] };
    expect(() => resolveFragmentSlots(special, {})).toThrow();
    expect(resolveFragmentSlots(special, { toString: "plain" })).toBe("plain");
  });
  it("preserves ordinary JSON closing braces in both prompts and slot values", () => {
    const json = '{"outer":{"value":"plain"}}';
    expect(unresolvedFragmentSlots(json)).toEqual([]);
    expect(resolveFragmentSlots(template, { repo: json, notes: "" })).toBe(`Review ${json}. Notes: . Again ${json}.`);
  });
  it("preserves exact spaces, newlines and Unicode at next-word boundaries", () => {
    const body = "One.  🧪test\nSecond line.";
    const end = nextFragmentWordEnd(body, 0);
    expect(body.slice(0, end)).toBe("One.  ");
    expect(body.slice(end, nextFragmentWordEnd(body, end))).toBe("🧪test\n");
  });
});

describe("bounded context filtering", () => {
  const corpus = [
    { ...base, id: "fixture/a", applicability: ["repository/owner/a", "workflow/review", "tool/cli", "task/fix", "mode/create"] },
    { ...base, id: "fixture/b", applicability: ["repository/owner/b", "workflow/author", "tool/browser", "task/feature", "mode/edit"] },
  ];
  it.each([{ repository: "owner/a" }, { workflow: "review" }, { tool: "cli" }, { task: "fix" }, { mode: "create" as const }])("narrows without changing content or lexical scores for %j", (context) => {
    const original = createPromptFragmentIndex(corpus).rank(base.triggers[0]);
    const narrowed = createPromptFragmentIndex(corpus, context).rank(base.triggers[0]);
    expect(narrowed).toEqual([original[0]]);
  });
  it("keeps missing context and unscoped candidates, ANDs dimensions and preserves ties", () => {
    expect(createPromptFragmentIndex(corpus).choose(base.triggers[0]).kind).toBe("ambiguous");
    expect(createPromptFragmentIndex(corpus, { repository: "owner/a", mode: "edit" }).rank(base.triggers[0])).toEqual([]);
    expect(createPromptFragmentIndex([base, ...corpus], { repository: "owner/unknown" }).rank(base.triggers[0]).map((match) => match.fragment.id)).toEqual([base.id]);
    expect(createPromptFragmentIndex([base], { task: "invalid text!" }).rank(base.triggers[0])).toEqual([]);
  });
  it("cannot turn nonmatching input or an unaccepted organization record into a suggestion", () => {
    for (const status of ["proposed", "observed", "deprecated"] as const) {
      const reference = { ...corpus[0], provenance: { kind: "organization-standard", repository: "Nobodyworld/org-standards", fragmentId: "fixture/ref", fragmentVersion: "1", fragmentDigest: "a".repeat(64), status } };
      expect(createPromptFragmentIndex([reference], { repository: "owner/a" }).rank(base.triggers[0])).toEqual([]);
    }
    expect(createPromptFragmentIndex(corpus, { task: "fix" }).rank("purple banana")).toEqual([]);
  });
});
