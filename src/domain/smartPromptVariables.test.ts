import { describe, expect, it } from "vitest";
import { sha256 } from "./recovery.js";
import { renderTemplate } from "./templating.js";
import {
  discoverSmartVariableMentions,
  prepareReviewedSmartTemplate,
} from "./smartPromptVariables.js";
import type { ApprovedSpan } from "./smartPromptVariables.js";

const subject = "Nobodyworld/dev-dependency-governor";
const tool = "Nobodyworld/demo-command-tools";
const otherTool = "Nobodyworld/demo-workflow";

function spans(source: string, exactText: string, slot: string): ApprovedSpan[] {
  const result: ApprovedSpan[] = [];
  let offset = 0, index = -1;
  while ((index = source.indexOf(exactText, offset)) !== -1) {
    result.push({ start: index, end: index + exactText.length, exactText, slot });
    offset = index + exactText.length;
  }
  return result;
}

describe("Smart Prompt Variables domain #120", () => {
  it("groups observed spellings separately and never treats a nickname as verified identity", () => {
    const source = [
      "Compare dev-dependency-governor to demo-command-tools.",
      "Will dev-dependencygovernor replace the governor?",
      "Can demo-command-tools help dev-dependency-governor?",
    ].join("\n");
    const groups = discoverSmartVariableMentions(source, [
      { repository: subject, aliasHints: ["the governor"] },
      { repository: tool },
    ]);
    const bySpelling = Object.fromEntries(groups.map((g) => [g.spelling, g]));
    expect(bySpelling["dev-dependency-governor"]).toMatchObject({
      count: 2, candidateRepositories: [subject], reason: "short-name",
    });
    expect(bySpelling["demo-command-tools"]).toMatchObject({
      count: 2, candidateRepositories: [tool], reason: "short-name",
    });
    expect(bySpelling["dev-dependencygovernor"]).toMatchObject({
      count: 1, candidateRepositories: [subject], reason: "hyphen-variant",
    });
    expect(bySpelling["the governor"]).toMatchObject({
      count: 1, candidateRepositories: [subject], reason: "alias-hint",
    });
    for (const group of groups) {
      for (const span of group.spans) {
        expect(source.slice(span.start, span.end)).toBe(group.spelling);
      }
    }
    // Sentence punctuation is excluded from the repository's exact spelling.
    const sentence = "Compare Nobodyworld/demo-command-tools. Then demo-command-tools.";
    const ending = discoverSmartVariableMentions(sentence, [{ repository: tool }]);
    expect(ending).toEqual(expect.arrayContaining([
      expect.objectContaining({
        spelling: "Nobodyworld/demo-command-tools", count: 1, reason: "full-name",
      }),
      expect.objectContaining({
        spelling: "demo-command-tools", count: 1, reason: "short-name",
      }),
    ]));
    expect(ending.flatMap((group) => group.spans.map((span) =>
      sentence.slice(span.start, span.end)))).not.toContain("demo-command-tools.");
  });

  it("keeps independent subject_repo and tool_repo bindings stable under repeated swaps", () => {
    const source = [
      "Compare dev-dependency-governor with demo-command-tools.",
      "The governor mentioned dev-dependencygovernor and demo-command-tools.",
    ].join("\n");
    const approved = [
      ...spans(source, "dev-dependency-governor", "subject_repo"),
      ...spans(source, "dev-dependencygovernor", "subject_repo"),
      ...spans(source, "The governor", "subject_repo"),
      ...spans(source, "demo-command-tools", "tool_repo"),
    ];
    const sourceDigest = sha256(source);
    const prepared = prepareReviewedSmartTemplate(source, sourceDigest, approved);
    expect(prepared.schema).toBe("prompt-vault-reviewed-template/1");
    expect(prepared.sourceSha256).toBe(sourceDigest);
    expect(prepared.counts).toEqual([
      { slot: "subject_repo", count: 3 }, { slot: "tool_repo", count: 2 },
    ]);
    expect(prepared.template).toBe([
      "Compare {{subject_repo}} with {{tool_repo}}.",
      "{{subject_repo}} mentioned {{subject_repo}} and {{tool_repo}}.",
    ].join("\n"));

    const changedTool = renderTemplate(prepared.template, {
      subject_repo: subject, tool_repo: otherTool,
    });
    expect(changedTool.missingVariables).toEqual([]);
    expect(changedTool.rendered).toContain(subject);
    expect(changedTool.rendered).toContain(otherTool);
    expect(changedTool.rendered).not.toContain(tool);
    expect(changedTool.rendered.split(subject)).toHaveLength(4);
    expect(changedTool.rendered.split(otherTool)).toHaveLength(3);
    const changedSubject = renderTemplate(prepared.template, {
      subject_repo: "Nobodyworld/dev-error-scoreboard", tool_repo: tool,
    });
    expect(changedSubject.rendered).not.toContain(subject);
    expect(changedSubject.rendered).toContain(tool);
    expect(changedSubject.rendered.split(tool)).toHaveLength(3);
    expect(renderTemplate(prepared.template, {
      subject_repo: subject, tool_repo: otherTool,
    }).rendered).toBe(changedTool.rendered);

    // A missing independent slot must block the future UI Copy filled flow.
    expect(renderTemplate(prepared.template, { subject_repo: subject }).missingVariables)
      .toEqual(["tool_repo"]);
  });

  it("does not propose references inside code spans, fenced code, URLs, or Unicode subwords", () => {
    const tick = String.fromCharCode(96);
    const text = [
      "demo-command-tools is a named repo.",
      tick + "demo-command-tools" + tick,
      tick.repeat(3) + "text\n" + tool + "\n" + tick.repeat(3),
      "https://github.com/" + tool,
      "édemo-command-tools should not match as a subword.",
    ].join("\n");
    const list = discoverSmartVariableMentions(text, [{ repository: tool }]);
    expect(list).toHaveLength(1);
    expect(list[0].spelling).toBe("demo-command-tools");
    expect(list[0].count).toBe(1);
  });

  it.each(["\u{10400}", "\u{1d7d8}"])("rejects supplementary Unicode subwords adjacent to %s", (character) => {
    const repo = "demo-command-tools";
    for (const source of [character + repo, repo + character]) {
      expect(discoverSmartVariableMentions(source, [{ repository: tool }])).toEqual([]);
      expect(() => prepareReviewedSmartTemplate(source, sha256(source),
        spans(source, repo, "tool_repo"))).toThrow(/split words/);
    }
  });

  it("allows complete emoji boundaries but never splits a surrogate pair", () => {
    const emoji = "\u{1f600}";
    const repo = "demo-command-tools";
    const source = emoji + repo + emoji;
    const groups = discoverSmartVariableMentions(source, [{ repository: tool }]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ spelling: repo, count: 1,
      spans: [{ start: emoji.length, end: emoji.length + repo.length }] });
    expect(prepareReviewedSmartTemplate(source, sha256(source),
      spans(source, repo, "tool_repo")).template).toBe(emoji + "{{tool_repo}}" + emoji);
    for (const [start, end] of [[0, 1], [1, 2]]) {
      expect(() => prepareReviewedSmartTemplate(emoji, sha256(emoji), [{
        start, end, exactText: emoji.slice(start, end), slot: "tool_repo",
      }])).toThrow(/split words/);
    }
  });

  it("shows same-basename, nickname and overlap ambiguity without choosing a repo", () => {
    const text = "tool-kit and the governor were mentioned.";
    const groups = discoverSmartVariableMentions(text, [
      { repository: "Nobodyworld/tool-kit", aliasHints: ["the governor"] },
      { repository: "AnotherOwner/tool-kit", aliasHints: ["governor"] },
    ]);
    const bySpelling = Object.fromEntries(groups.map((g) => [g.spelling, g]));
    expect(bySpelling["tool-kit"].reason).toBe("ambiguous");
    expect(bySpelling["tool-kit"].candidateRepositories).toEqual([
      "AnotherOwner/tool-kit", "Nobodyworld/tool-kit",
    ]);
    expect(bySpelling["the governor"].reason).toBe("ambiguous");
    expect(bySpelling["governor"].overlapsAnotherGroup).toBe(true);
    expect(bySpelling["governor"].reason).toBe("ambiguous");
  });

  it("rejects stale, overlapping, mid-token, colliding or reserved source bindings", () => {
    const source = "Review demo-command-tools, then dev-dependency-governor.";
    const exact = spans(source, "demo-command-tools", "tool_repo")[0];
    const signed = sha256(source);
    expect(() => prepareReviewedSmartTemplate(source, sha256("changed"), [exact]))
      .toThrow(/source changed/);
    expect(() => prepareReviewedSmartTemplate(source, signed, [exact, exact]))
      .toThrow(/overlap/);
    expect(() => prepareReviewedSmartTemplate(source, signed, [{
      ...exact, exactText: "spoofed",
    }])).toThrow(/stale/);
    expect(() => prepareReviewedSmartTemplate(source, signed, [{
      start: exact.start + 4, end: exact.end,
      exactText: source.slice(exact.start + 4, exact.end), slot: "tool_repo",
    }])).toThrow(/split words/);
    expect(() => prepareReviewedSmartTemplate(source, signed, [{
      ...exact, slot: "today",
    }])).toThrow(/reserved/);
    expect(() => prepareReviewedSmartTemplate(source, signed, [{
      ...exact, slot: "bad slot",
    }])).toThrow(/slot/);
    for (const marker of ["{{tool_repo}}", "{{ tool_repo }}"]) {
      const already = marker + " and demo-command-tools";
      expect(() => prepareReviewedSmartTemplate(already, sha256(already),
        spans(already, "demo-command-tools", "tool_repo"))).toThrow(/collides/);
    }
    expect(source).toContain("demo-command-tools");
  });

  it.each(["{{existing}}", "{{ existing }}"])("preserves existing placeholder %s against overlapping bindings", (marker) => {
    const source = marker + " and demo-command-tools";
    for (const exactText of ["existing", marker]) {
      expect(() => prepareReviewedSmartTemplate(source, sha256(source),
        spans(source, exactText, "new_slot"))).toThrow(/overlap an existing template slot/);
    }
    const prepared = prepareReviewedSmartTemplate(source, sha256(source),
      spans(source, "demo-command-tools", "tool_repo"));
    expect(prepared.template).toBe(marker + " and {{tool_repo}}");
    expect(prepared.counts).toEqual([{ slot: "tool_repo", count: 1 }]);
  });

  it("limits untrusted catalogs and prompt size without relying on a network or a model", () => {
    expect(() => discoverSmartVariableMentions("x".repeat(50_001), []))
      .toThrow(/limit/);
    expect(() => discoverSmartVariableMentions("anything", [{
      repository: "not a canonical identity",
    }])).toThrow(/Invalid/);
    expect(() => discoverSmartVariableMentions("anything", [
      { repository: subject }, { repository: subject },
    ])).toThrow(/Duplicate/);
    expect(() => discoverSmartVariableMentions("anything", [{
      repository: subject, aliasHints: [""],
    }])).toThrow(/alias/);
    expect(() => prepareReviewedSmartTemplate("text", sha256("text"), []))
      .toThrow(/Choose at least one/);
  });
});
