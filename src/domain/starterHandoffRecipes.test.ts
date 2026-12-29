import { describe, expect, it } from "vitest";
import {
  HANDOFF_PROTOCOL,
  InMemoryHandoffRecipeRegistry,
  MAX_COMPACT_HANDOFF_CHARS,
  parseCompactHandoff,
  resolveCompactHandoff,
} from "./handoff.js";
import { STARTER_HANDOFF_RECIPES } from "./starterHandoffRecipes.js";

const registry = new InMemoryHandoffRecipeRegistry(STARTER_HANDOFF_RECIPES);

function words(value: string): number {
  const trimmed = value.trim();
  return trimmed ? trimmed.split(/\s+/u).length : 0;
}

const inspectionCompact = [
  HANDOFF_PROTOCOL,
  'recipe="repo-inspect"',
  'recipeVersion="1.0.0"',
  'project="synthetic-repo"',
  'task="Inspect synthetic dependency boundaries."',
  'param.focus="Dependency declarations and runtime entrypoints."',
  "scope.commit=false",
  "scope.push=false",
  'scope.publication="none"',
  'scope.transport="clipboard"',
].join("\n");

const inspectionExpected = `# Resolved Prompt Vault Handoff

Protocol: pv-handoff/1
Recipe: repo-inspect@1.0.0
Project: synthetic-repo

## Recipe instructions
Inspect the exact current target repository before drawing conclusions.
Read current repository-local guidance from the actual target rather than relying on a cached copy.
Focus: Dependency declarations and runtime entrypoints.
Do not modify files, repository settings, issues, pull requests, branches, or refs.
Report observed state separately from inference and identify anything that could not be verified.

## Task
Inspect synthetic dependency boundaries.

## Authorized scope
- commit: disabled
- push: disabled
- publication: none
- transport: clipboard
- delivery/copy is not execution authority
- expected commit values are expectations and must be verified by the executor
`;

const boundedChangeCompact = [
  HANDOFF_PROTOCOL,
  'recipe="bounded-change"',
  'recipeVersion="1.0.0"',
  'project="synthetic-repo"',
  'task="Implement the synthetic parser guard."',
  'context="A focused parser regression is already reproduced."',
  'exclusions=["Do not edit unrelated UI."]',
  'param.changeBoundary="Only the parser guard and its focused tests."',
  'param.validationEmphasis="Parser unit tests and typecheck."',
  "scope.commit=true",
  "scope.push=false",
  'scope.publication="private"',
  'scope.transport="clipboard"',
  'expectedCommit="abcdef1234567"',
].join("\n");

const boundedChangeExpected = `# Resolved Prompt Vault Handoff

Protocol: pv-handoff/1
Recipe: bounded-change@1.0.0
Project: synthetic-repo
Expected commit (unverified): abcdef1234567

## Recipe instructions
Work only inside this explicit change boundary: Only the parser guard and its focused tests.
Read current target-repository guidance before editing.
When this task materially authors or revises PowerShell, first resolve and verify the current PowerShell guidance commit approved by the target project.
Read CHAT-HANDOFF.md and COMMANDS.md from that exact guidance commit before writing substantial PowerShell. If the project does not specify a toolkit, follow its local instructions.
Do not embed a cached toolkit manual, invent toolkit commands, or treat a same-named local module as verified guidance.
Use focused tests while iterating; batch broader validation when the change boundary is coherent or risk warrants it.
Validation emphasis: Parser unit tests and typecheck.
Do not broaden the task, publish externally, or claim unperformed validation.

## Task
Implement the synthetic parser guard.

## Context
A focused parser regression is already reproduced.

## Exclusions
- Do not edit unrelated UI.

## Authorized scope
- commit: allowed
- push: disabled
- publication: private
- transport: clipboard
- delivery/copy is not execution authority
- expected commit values are expectations and must be verified by the executor
`;

const verifyCompact = [
  HANDOFF_PROTOCOL,
  'recipe="local-verify"',
  'recipeVersion="1.0.0"',
  'project="synthetic-repo"',
  'task="Verify the synthetic candidate locally."',
  'param.checks="Repository audit, focused unit tests, and a browser smoke check."',
  "scope.commit=false",
  "scope.push=false",
  'scope.publication="none"',
  'scope.transport="clipboard"',
].join("\n");

const verifyExpected = `# Resolved Prompt Vault Handoff

Protocol: pv-handoff/1
Recipe: local-verify@1.0.0
Project: synthetic-repo

## Recipe instructions
Verify the exact current target and identify the code/artifact under test before reporting results.
When this task materially authors or revises PowerShell, first resolve and verify the current PowerShell guidance commit approved by the target project.
Read CHAT-HANDOFF.md and COMMANDS.md from that exact guidance commit before writing substantial PowerShell. If the project does not specify a toolkit, follow its local instructions.
Do not embed a cached toolkit manual, invent toolkit commands, or treat a same-named local module as verified guidance.
Run only the checks needed for this verification boundary: Repository audit, focused unit tests, and a browser smoke check.
Build/test tools may create ordinary ignored or disposable generated artifacts; that is permitted when required by the checks.
Do not mutate user data, publish, install globally, or commit generated artifacts unless the task separately authorizes it.
Distinguish PASS, FAIL, BLOCKED, and NOT RUN. Do not convert unavailable tooling into a pass.

## Task
Verify the synthetic candidate locally.

## Authorized scope
- commit: disabled
- push: disabled
- publication: none
- transport: clipboard
- delivery/copy is not execution authority
- expected commit values are expectations and must be verified by the executor
`;

const reportCompact = [
  HANDOFF_PROTOCOL,
  'recipe="evidence-report"',
  'recipeVersion="1.0.0"',
  'project="synthetic-repo"',
  'task="Summarize the synthetic verification result."',
  'param.target="candidate-sha-synthetic"',
  'evidence=["synthetic:unit-pass","synthetic:native-not-run"]',
  "scope.commit=false",
  "scope.push=false",
  'scope.publication="none"',
  'scope.transport="clipboard"',
].join("\n");

const reportExpected = `# Resolved Prompt Vault Handoff

Protocol: pv-handoff/1
Recipe: evidence-report@1.0.0
Project: synthetic-repo

## Recipe instructions
Report only evidence actually observed for the exact target: candidate-sha-synthetic
Separate pure/unit, browser, native, and external-client observations where applicable.
Use PASS, FAIL, BLOCKED, and NOT RUN precisely; do not imply fixture tests are live-client results.
Omit prompt bodies, credentials, runtime arguments, absolute machine paths, usernames, SIDs, host identifiers, and raw logs.
Include the tested commit/artifact identity when known and state any verification that remains unperformed.

## Task
Summarize the synthetic verification result.

## Authorized scope
- commit: disabled
- push: disabled
- publication: none
- transport: clipboard
- delivery/copy is not execution authority
- expected commit values are expectations and must be verified by the executor

## Evidence references
- synthetic:unit-pass
- synthetic:native-not-run
`;

const fixtures = [
  ["inspection", inspectionCompact, inspectionExpected],
  ["bounded change", boundedChangeCompact, boundedChangeExpected],
  ["local verification", verifyCompact, verifyExpected],
  ["evidence report", reportCompact, reportExpected],
] as const;

describe("starter handoff recipes", () => {
  it.each(fixtures)(
    "preserves the approved %s expansion exactly",
    (_name, compact, expected) => {
      const result = resolveCompactHandoff(compact, registry);
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.expandedText).toBe(expected);
      expect(result.handoff.project).toBe("synthetic-repo");
      expect(result.expandedText).toContain("## Authorized scope");
      expect(result.expandedText.length).toBeGreaterThan(compact.length);
      expect(words(result.expandedText)).toBeGreaterThan(words(compact));
    },
  );

  it("keeps the PowerShell live-guidance requirement in applicable starter recipes", () => {
    for (const id of ["bounded-change", "local-verify"]) {
      const recipe = STARTER_HANDOFF_RECIPES.find(
        (candidate) => candidate.id === id,
      );
      expect(recipe?.template).toContain(
        "resolve and verify the current PowerShell guidance commit approved by the target project",
      );
      expect(recipe?.template).toContain("CHAT-HANDOFF.md");
      expect(recipe?.template).toContain("COMMANDS.md");
      expect(recipe?.template).not.toMatch(/[0-9a-f]{40}/);
    }
  });

  it("fails closed for invented fields, malformed values, missing task, scope widening, and oversized input", () => {
    const invented = parseCompactHandoff(
      `${inspectionCompact}\ninventedKeyword="nope"`,
    );
    expect("ok" in invented && invented.ok === false).toBe(true);

    const malformed = parseCompactHandoff(
      `${HANDOFF_PROTOCOL}\nrecipe="repo-inspect"\ntask={bad}`,
    );
    if ("ok" in malformed && malformed.ok === false) {
      expect(malformed.diagnostics[0]?.code).toBe("invalid_syntax");
    } else {
      throw new Error("expected malformed input failure");
    }

    const missingTask = resolveCompactHandoff(
      {
        protocol: HANDOFF_PROTOCOL,
        recipe: "repo-inspect",
        recipeVersion: "1.0.0",
        project: "synthetic-repo",
        parameters: { focus: "synthetic" },
      },
      registry,
    );
    expect(missingTask.ok).toBe(false);

    const widened = resolveCompactHandoff(
      {
        protocol: HANDOFF_PROTOCOL,
        recipe: "repo-inspect",
        recipeVersion: "1.0.0",
        project: "synthetic-repo",
        task: "Synthetic",
        parameters: { focus: "synthetic" },
        scope: {
          commit: true,
          push: false,
          publication: "none",
          transport: "clipboard",
        },
      },
      registry,
    );
    if (!widened.ok) {
      expect(widened.diagnostics[0]?.code).toBe("scope_conflict");
      expect("expandedText" in widened).toBe(false);
    } else {
      throw new Error("expected scope conflict");
    }

    const oversized = parseCompactHandoff(
      `${HANDOFF_PROTOCOL}\ntask=${JSON.stringify("x".repeat(MAX_COMPACT_HANDOFF_CHARS))}`,
    );
    if ("ok" in oversized && oversized.ok === false) {
      expect(oversized.diagnostics[0]?.code).toBe("input_too_large");
    } else {
      throw new Error("expected oversized input failure");
    }
  });

  it("does not treat recursive or delimiter-like parameter text as instructions", () => {
    const result = resolveCompactHandoff(
      {
        protocol: HANDOFF_PROTOCOL,
        recipe: "repo-inspect",
        recipeVersion: "1.0.0",
        project: "synthetic-repo",
        task: "Synthetic",
        parameters: {
          focus: "{{param:focus}} ; | & $(whoami) <xml> \"quoted\"",
        },
        scope: {
          commit: false,
          push: false,
          publication: "none",
          transport: "clipboard",
        },
      },
      registry,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.expandedText).toContain(
        'Focus: {{param:focus}} ; | & $(whoami) <xml> "quoted"',
      );
    }
  });
});
