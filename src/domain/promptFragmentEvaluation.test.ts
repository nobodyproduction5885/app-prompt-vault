import { describe, expect, it } from "vitest";
import { createPromptFragmentIndex } from "./promptFragments.js";
import { evaluateFragmentContext, evaluatePromptFragments, PROMPT_FRAGMENT_EVALUATION, PROMPT_FRAGMENT_EVALUATION_CORPUS } from "./promptFragmentEvaluation.js";

describe("replayable autocomplete evaluation", () => {
  it.each(PROMPT_FRAGMENT_EVALUATION)("$query -> $kind", (entry) => {
    const decision = createPromptFragmentIndex(PROMPT_FRAGMENT_EVALUATION_CORPUS).choose(entry.query, 3);
    expect(decision.kind).toBe(entry.kind);
    if (entry.kind === "suggestion") expect(entry.expected).toContain(decision.candidates[0].fragment.id);
    if (entry.kind === "ambiguous") expect(decision.candidates.map((match) => match.fragment.id)).toEqual(entry.expected);
  });
  it("replays with identical outcomes and measurable savings", () => {
    const baseline = evaluatePromptFragments();
    expect(evaluatePromptFragments()).toEqual(baseline);
    expect(baseline.charactersSaved).toBeGreaterThan(0);
    expect(baseline.estimatedKeystrokesSaved).toBe(baseline.charactersSaved - baseline.usefulCases);
  });
  it("measures context narrowing against an unchanged no-context baseline", () => {
    const result = evaluateFragmentContext();
    expect(result).toMatchObject({ cases: 12, correct: 12, baselineCorrect: 2, changedBodies: 0 });
    expect(evaluateFragmentContext()).toEqual(result);
    const original = evaluatePromptFragments();
    for (const mode of ["create", "edit"] as const) {
      for (const entry of PROMPT_FRAGMENT_EVALUATION) {
        expect(createPromptFragmentIndex(PROMPT_FRAGMENT_EVALUATION_CORPUS, { repository: "fixture/a", workflow: "review", tool: "cli", task: "fix", mode }).choose(entry.query, 3))
          .toEqual(createPromptFragmentIndex(PROMPT_FRAGMENT_EVALUATION_CORPUS).choose(entry.query, 3));
      }
    }
    expect(evaluatePromptFragments()).toEqual(original);
  });
});
