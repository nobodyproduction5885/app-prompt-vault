import { describe, expect, it } from "vitest";
import {
  HANDOFF_PROTOCOL,
  InMemoryHandoffRecipeRegistry,
  parseCompactHandoff,
  resolveCompactHandoff,
} from "./handoff.js";

const baseRecipe = {
  id: "repo-change",
  version: "1.0.0",
  description: "Synthetic repository-change recipe",
  projectIdentity: "app-prompt-vault",
  template: [
    "Inspect the exact current repository state.",
    "Apply mode {{param:mode}}.",
    "Preserve this literal parameter exactly: {{param:literal}}",
  ].join("\n"),
  parameters: {
    mode: {
      type: "string",
      required: true,
      choices: ["focused", "broad"],
    },
    literal: {
      type: "string",
      required: true,
    },
  },
  allowedScope: {
    commit: true,
    push: true,
    maxPublication: "private",
    transports: ["clipboard"],
  },
} as const;

function registry(): InMemoryHandoffRecipeRegistry {
  return new InMemoryHandoffRecipeRegistry([baseRecipe]);
}

describe("compact handoff parser", () => {
  it("parses the small line grammar and preserves multiline literal data", () => {
    const parsed = parseCompactHandoff(
      [
        HANDOFF_PROTOCOL,
        'recipe="repo-change"',
        'recipeVersion="1.0.0"',
        'project="app-prompt-vault"',
        'task="Line one\\nLine two — Unicode ✓"',
        'param.mode="focused"',
        'param.literal="{{param:mode}} $(whoami) ; | &"',
        "scope.commit=true",
        "scope.push=false",
        'scope.publication="none"',
        'scope.transport="clipboard"',
      ].join("\n"),
    );

    expect("ok" in parsed).toBe(false);
    if ("ok" in parsed) throw new Error("unexpected parse failure");
    expect(parsed.task).toBe("Line one\nLine two — Unicode ✓");
    expect(parsed.parameters.literal).toBe("{{param:mode}} $(whoami) ; | &");
  });

  it("rejects duplicate, unknown, and unknown-protocol fields", () => {
    const duplicate = parseCompactHandoff(
      [
        HANDOFF_PROTOCOL,
        'recipe="repo-change"',
        'recipe="other"',
      ].join("\n"),
    );
    expect("ok" in duplicate && duplicate.ok === false).toBe(true);
    if ("ok" in duplicate && duplicate.ok === false) {
      expect(duplicate.diagnostics[0]?.code).toBe("duplicate_field");
    }

    const unknown = parseCompactHandoff(
      [HANDOFF_PROTOCOL, 'surprise="value"'].join("\n"),
    );
    if ("ok" in unknown && unknown.ok === false) {
      expect(unknown.diagnostics[0]?.code).toBe("unknown_field");
    } else {
      throw new Error("expected unknown-field failure");
    }

    const protocol = parseCompactHandoff("pv-handoff/9\n");
    if ("ok" in protocol && protocol.ok === false) {
      expect(protocol.diagnostics[0]?.code).toBe("unknown_protocol");
    } else {
      throw new Error("expected protocol failure");
    }
  });
});

describe("deterministic handoff resolver", () => {
  it("produces byte-identical output and digests for identical pinned inputs", () => {
    const input = {
      protocol: HANDOFF_PROTOCOL,
      recipe: "repo-change",
      recipeVersion: "1.0.0",
      project: "app-prompt-vault",
      task: "Implement the focused change.",
      context: "Keep existing behavior.",
      exclusions: ["No publication."],
      parameters: {
        mode: "focused",
        literal: "{{param:mode}} is literal and must not be expanded again",
      },
      scope: {
        commit: true,
        push: false,
        publication: "none",
        transport: "clipboard",
      },
      expectedCommit: "abcdef0123456789abcdef0123456789abcdef01",
      evidence: ["synthetic:fixture-1"],
    } as const;

    const first = resolveCompactHandoff(input, registry());
    const second = resolveCompactHandoff(input, registry());
    expect(first).toEqual(second);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    expect(first.expandedText).toContain(
      "{{param:mode}} is literal and must not be expanded again",
    );
    expect(first.expandedText).toContain(
      "Expected commit (unverified): abcdef0123456789abcdef0123456789abcdef01",
    );
    expect(first.expandedText).toContain("- publication: none");
    expect(first.expandedDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(first.dependencies[0]?.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("fails closed on project mismatch, missing parameters, unknown versions, and scope widening", () => {
    const minimal = {
      protocol: HANDOFF_PROTOCOL,
      recipe: "repo-change",
      recipeVersion: "1.0.0",
      project: "app-prompt-vault",
      task: "Synthetic task",
      parameters: {
        mode: "focused",
        literal: "safe",
      },
    } as const;

    const wrongProject = resolveCompactHandoff(
      { ...minimal, project: "app-prompt-store" },
      registry(),
    );
    expect(wrongProject.ok).toBe(false);
    if (!wrongProject.ok) {
      expect(wrongProject.diagnostics[0]?.code).toBe("project_mismatch");
      expect("expandedText" in wrongProject).toBe(false);
    }

    const missing = resolveCompactHandoff(
      { ...minimal, parameters: { mode: "focused" } },
      registry(),
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.diagnostics[0]?.code).toBe("missing_parameter");
    }

    const unknownVersion = resolveCompactHandoff(
      { ...minimal, recipeVersion: "2.0.0" },
      registry(),
    );
    expect(unknownVersion.ok).toBe(false);
    if (!unknownVersion.ok) {
      expect(unknownVersion.diagnostics[0]?.code).toBe("unknown_recipe");
    }

    const publicScope = resolveCompactHandoff(
      {
        ...minimal,
        scope: {
          commit: true,
          push: false,
          publication: "public",
          transport: "none",
        },
      },
      registry(),
    );
    expect(publicScope.ok).toBe(false);
    if (!publicScope.ok) {
      expect(publicScope.diagnostics[0]?.code).toBe("scope_conflict");
    }
  });

  it("rejects undeclared placeholders and invalid typed parameter values", () => {
    const badRecipeRegistry = new InMemoryHandoffRecipeRegistry([
      {
        ...baseRecipe,
        id: "bad-placeholder",
        template: "Do {{unknown}}",
      },
    ]);
    const badRecipe = resolveCompactHandoff(
      {
        protocol: HANDOFF_PROTOCOL,
        recipe: "bad-placeholder",
        recipeVersion: "1.0.0",
        project: "app-prompt-vault",
        task: "Synthetic task",
        parameters: {
          mode: "focused",
          literal: "safe",
        },
      },
      badRecipeRegistry,
    );
    expect(badRecipe.ok).toBe(false);
    if (!badRecipe.ok) {
      expect(badRecipe.diagnostics[0]?.code).toBe("unresolved_placeholder");
    }

    const wrongType = resolveCompactHandoff(
      {
        protocol: HANDOFF_PROTOCOL,
        recipe: "repo-change",
        recipeVersion: "1.0.0",
        project: "app-prompt-vault",
        task: "Synthetic task",
        parameters: {
          mode: 123,
          literal: "safe",
        },
      },
      registry(),
    );
    expect(wrongType.ok).toBe(false);
    if (!wrongType.ok) {
      expect(wrongType.diagnostics[0]?.code).toBe("invalid_parameter");
    }
  });

  it("rejects conflicting duplicate recipe identities at registry construction", () => {
    expect(
      () => new InMemoryHandoffRecipeRegistry([baseRecipe, baseRecipe]),
    ).toThrow(/Duplicate handoff recipe identity/);
  });
});
