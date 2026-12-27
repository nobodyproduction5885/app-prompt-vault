import { describe, expect, it } from "vitest";
import {
  PROMPT_FRAGMENT_SCHEMA,
  choosePromptFragmentSuggestion,
  createPromptFragmentIndex,
  isPromptFragmentSuggestible,
  normalizeFragmentText,
  promptFragmentDigest,
  promptFragmentSchema,
  rankPromptFragments,
} from "./promptFragments.js";

function fragment(
  patch: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    schema: PROMPT_FRAGMENT_SCHEMA,
    id: "local/github-connector-review",
    version: "1.0.0",
    title: "GitHub connector review handoff",
    description: "Review connector work before asking for local follow-up.",
    body:
      "Review the local agent response, complete all connector-safe work first, then return only the remaining local work.",
    triggers: ["connector review", "github followup"],
    aliases: ["review github work"],
    applicability: ["repo-work", "github", "handoff"],
    slots: [],
    state: "enabled",
    provenance: { kind: "local" },
    ...patch,
  };
}

describe("prompt fragment contract", () => {
  it("parses a bounded local fragment and returns a deterministic digest", () => {
    const parsed = promptFragmentSchema.parse(fragment());
    expect(parsed.schema).toBe(PROMPT_FRAGMENT_SCHEMA);
    expect(promptFragmentDigest(parsed)).toMatch(/^[0-9a-f]{64}$/);
    expect(promptFragmentDigest(parsed)).toBe(promptFragmentDigest(fragment()));
  });

  it("normalizes Unicode, punctuation, whitespace and case for matching", () => {
    expect(normalizeFragmentText("  GitHub—Connector\tREVIEW!! ")).toBe(
      "github connector review",
    );
  });

  it("fails closed on unknown fields, invalid identities and duplicate slot names", () => {
    expect(promptFragmentSchema.safeParse({ ...fragment(), command: "run" }).success)
      .toBe(false);
    expect(promptFragmentSchema.safeParse(fragment({ id: "../escape" })).success)
      .toBe(false);
    expect(
      promptFragmentSchema.safeParse(
        fragment({
          slots: [
            { name: "repo", required: true },
            { name: "Repo", required: false },
          ],
        }),
      ).success,
    ).toBe(false);
  });

  it("keeps proposed organization standards ineligible for suggestions", () => {
    const base = fragment({
      provenance: {
        kind: "organization-standard",
        repository: "Nobodyworld/org-standards",
        fragmentId: "NW-FRAGMENT-0001",
        fragmentVersion: "1",
        fragmentDigest: "a".repeat(64),
        status: "proposed",
      },
    });
    expect(isPromptFragmentSuggestible(base)).toBe(false);
    expect(
      isPromptFragmentSuggestible({
        ...base,
        provenance: {
          ...(base.provenance as Record<string, unknown>),
          status: "accepted",
        },
      }),
    ).toBe(true);
  });

  it("never suggests disabled or deprecated local fragments", () => {
    expect(isPromptFragmentSuggestible(fragment({ state: "disabled" }))).toBe(false);
    expect(isPromptFragmentSuggestible(fragment({ state: "deprecated" }))).toBe(false);
  });

  it.each(["local/../escape", "local//empty", "local/trailing/", "local/./dot"])("rejects noncanonical identity %s", (id) => {
    expect(promptFragmentSchema.safeParse(fragment({ id })).success).toBe(false);
  });

  it.each([{ body: " \n\t" }, { triggers: ["!!!"] }, { triggers: ["Review", "review!"] }, { aliases: ["CONNECTOR-review"] }, { version: "01.0.0" }])("rejects unusable/duplicate schema values %j", (patch) => {
    expect(promptFragmentSchema.safeParse(fragment(patch)).success).toBe(false);
  });

  it.each(["main", "latest", "follow-main", " 1 "])("rejects floating/noncanonical external version %s", (fragmentVersion) => {
    expect(promptFragmentSchema.safeParse(fragment({ provenance: {
      kind: "organization-standard", repository: "Nobodyworld/org-standards",
      fragmentId: "NW-FRAGMENT-0001", fragmentVersion, fragmentDigest: "a".repeat(64), status: "accepted",
    } })).success).toBe(false);
  });

  it("does not suggest unresolved declared slots", () => {
    expect(isPromptFragmentSuggestible(fragment({ slots: [{ name: "repo" }] }))).toBe(false);
  });

  it("hashes normalized schema defaults and provenance, preserving exact body bytes", () => {
    const value = fragment();
    const reversed = Object.fromEntries(Object.entries(value).reverse());
    expect(promptFragmentDigest(value)).toBe(promptFragmentDigest(reversed));
    expect(promptFragmentDigest(value)).not.toBe(promptFragmentDigest(fragment({ body: `${String(value.body)} ` })));
    expect(promptFragmentDigest(value)).not.toBe(promptFragmentDigest(fragment({ version: "1.0.1" })));
    expect(promptFragmentDigest(fragment({ aliases: undefined }))).toBe(promptFragmentDigest(fragment({ aliases: [] })));
  });
});

describe("deterministic prompt fragment matching", () => {
  const corpus = [
    fragment(),
    fragment({
      id: "local/codex-handoff",
      title: "Codex local handoff",
      body: "Continue locally from the exact branch and SHA, run required gates, push, and do not merge.",
      triggers: ["codex handoff", "local codex"],
      aliases: ["agent handoff"],
      applicability: ["repo-work", "codex", "handoff"],
    }),
    fragment({
      id: "local/read-only-review",
      title: "Read-only repository review",
      body: "Inspect only. Do not mutate repository state, branches, settings, issues, or pull requests.",
      triggers: ["read only", "inspect only"],
      aliases: ["readonly review"],
      applicability: ["repo-work", "review"],
    }),
  ];

  it("prioritizes exact triggers over prefix and lexical matches", () => {
    const ranked = rankPromptFragments("connector review", corpus);
    expect(ranked[0]).toMatchObject({
      fragment: { id: "local/github-connector-review" },
      reason: "exact-trigger",
    });
  });

  it("supports compact token-prefix lookup without an LLM or network input", () => {
    const ranked = rankPromptFragments("cod han", corpus);
    expect(ranked[0]).toMatchObject({
      fragment: { id: "local/codex-handoff" },
      reason: "token-prefix",
    });
  });

  it("returns stable ordering for identical inputs", () => {
    expect(rankPromptFragments("repo review", corpus)).toEqual(
      rankPromptFragments("repo review", corpus),
    );
  });

  it("surfaces equal-score ambiguity instead of silently choosing", () => {
    const decision = choosePromptFragmentSuggestion("same", [
      fragment({
        id: "local/a",
        title: "A",
        triggers: ["same prefix a"],
        aliases: [],
        applicability: [],
      }),
      fragment({
        id: "local/b",
        title: "B",
        triggers: ["same prefix b"],
        aliases: [],
        applicability: [],
      }),
    ]);
    expect(decision.kind).toBe("ambiguous");
    if (decision.kind === "ambiguous") {
      expect(decision.candidates.map(({ fragment: value }) => value.id)).toEqual([
        "local/a",
        "local/b",
      ]);
    }
  });

  it("does not let a one-result display limit hide ambiguity", () => {
    expect(choosePromptFragmentSuggestion("connector review", [fragment(), fragment({ id: "local/other" })], 1).kind).toBe("ambiguous");
  });

  it("deduplicates identical versions and excludes conflicting versions independent of order", () => {
    expect(choosePromptFragmentSuggestion("connector review", [fragment(), fragment()]).kind).toBe("suggestion");
    const conflict = fragment({ body: "Different expansion." });
    expect(rankPromptFragments("connector review", [fragment(), conflict])).toEqual([]);
    expect(rankPromptFragments("connector review", [conflict, fragment()])).toEqual([]);
    expect(rankPromptFragments("connector review", [fragment(), fragment({ state: "disabled" })])).toEqual([]);
  });

  it("retains version ambiguity instead of following the latest version", () => {
    expect(choosePromptFragmentSuggestion("connector review", [fragment(), fragment({ version: "2.0.0" })]).kind).toBe("ambiguous");
  });

  it("ranks exact aliases above longer prefixes", () => {
    expect(rankPromptFragments("review github work", [fragment(), fragment({ id: "local/long", aliases: [], triggers: ["review github work later"] })])[0].reason).toBe("exact-alias");
  });

  it("requires a word boundary for query-prefix matching", () => {
    expect(rankPromptFragments("connector reviewing", [fragment()])[0]?.reason).not.toBe("query-prefix");
    expect(rankPromptFragments("connector review please", [fragment()])[0]?.reason).toBe("query-prefix");
  });

  it("does not inflate lexical scores with repeated words", () => {
    expect(rankPromptFragments("repo review review review", corpus)).toEqual(rankPromptFragments("repo review", corpus));
    expect(rankPromptFragments("review unrelated banana request", corpus)).toEqual([]);
  });

  it.each([NaN, Infinity, -Infinity, 0, -1])("fails closed for unusable result limit %s", (limit) => {
    expect(rankPromptFragments("review", corpus, limit)).toEqual([]);
    expect(choosePromptFragmentSuggestion("review", corpus, limit).kind).toBe("none");
  });

  it("bounds query size and handles empty/non-word queries", () => {
    for (const query of ["", "!!!", "review ".repeat(100)]) expect(rankPromptFragments(query, corpus)).toEqual([]);
  });

  it("uses order-independent code-point sorting and a reusable parsed index", () => {
    const values = [fragment({ id: "local/z" }), fragment({ id: "local/A" }), fragment({ id: "local/a" })];
    const index = createPromptFragmentIndex(values);
    expect(index.rank("connector review").map((item) => item.fragment.id)).toEqual(["local/A", "local/a", "local/z"]);
    expect(index.choose("connector review")).toEqual(createPromptFragmentIndex([...values].reverse()).choose("connector review"));
    values[0].body = "Changed after indexing.";
    expect(index.rank("connector review")[2].fragment.body).not.toBe(values[0].body);
  });

  it("bounds results and excludes invalid/non-suggestible candidates", () => {
    const ranked = rankPromptFragments(
      "review",
      [
        ...corpus,
        fragment({ id: "local/off", state: "disabled" }),
        { invalid: true },
      ],
      2,
    );
    expect(ranked).toHaveLength(2);
    expect(ranked.some(({ fragment: value }) => value.id === "local/off")).toBe(false);
  });

  it("proves a compact keyword can expand to ordinary editable text", () => {
    const decision = choosePromptFragmentSuggestion("connector rev", corpus);
    expect(decision.kind).toBe("suggestion");
    if (decision.kind === "suggestion") {
      expect(decision.suggestion.fragment.body).toContain(
        "complete all connector-safe work first",
      );
      expect(decision.suggestion.digest).toBe(
        promptFragmentDigest(decision.suggestion.fragment),
      );
    }
  });
});
