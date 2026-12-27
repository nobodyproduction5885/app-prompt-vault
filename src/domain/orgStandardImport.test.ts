import { describe, expect, it } from "vitest";
import { canonicalOrgJson, preparePinnedOrgRule, ORG_RULE_PILOT_PIN } from "./orgStandardImport.js";
import { makeSyntheticOrgRuleBundle } from "./__fixtures__/orgRuleBundle.js";
import type { SyntheticBundle } from "./__fixtures__/orgRuleBundle.js";
import { promptFragmentDigest, promptFragmentSchema } from "./promptFragments.js";
import { sha256 } from "./recovery.js";

describe("exact source-pinned accepted organization rule import", () => {
  it("accepts the full producer-shaped eight-rule accepted-only task bundle but projects exactly one rule", () => {
    const siblingRules = [
      ["NW-STANDARD-0006", "ORG-INT-001", "MUST"],
      ["NW-STANDARD-0006", "ORG-INT-002", "MUST"],
      ["NW-STANDARD-0006", "ORG-INT-003", "MUST"],
      ["NW-STANDARD-0006", "ORG-INT-004", "MUST"],
      ["NW-STANDARD-0006", "ORG-INT-005", "SHOULD"],
      ["NW-STANDARD-0005", "ORG-GOV-007", "MUST"],
      ["NW-STANDARD-0005", "ORG-GOV-008", "MUST"],
    ] as const;
    const fixture = makeSyntheticOrgRuleBundle((data) => {
      for (const [standardId, ruleId, level] of siblingRules) {
        const rule = { id: ruleId, level, text: `Synthetic, nonauthoritative rule ${ruleId}` };
        data.fragments.push({
          fragment_id: `${standardId}/${ruleId}`,
          hierarchy: [
            standardId === "NW-STANDARD-0006" ? "interoperability" : "governance",
            standardId, "accepted-dependency", ruleId,
          ],
          status: "accepted", standard_title: "Synthetic dependency",
          source_path: `standards/${standardId}.json`,
          rule_sha256: sha256(canonicalOrgJson(rule)),
          rule, sources: ["NW-SOURCE-0001"], reasons: ["dependency:adoption"],
        });
      }
      data.record_pins.push({
        id: "NW-STANDARD-0006", path: "standards/NW-STANDARD-0006.json",
        status: "accepted", sha256: "f".repeat(64),
      });
    });
    expect(fixture.data.fragments).toHaveLength(8);
    const projected = preparePinnedOrgRule(fixture.raw, fixture.pin);
    expect(projected.id).toBe("org-standard/NW-STANDARD-0005/ORG-GOV-001");
    expect(projected.body).toBe(fixture.data.fragments[0].rule.text);
    expect(projected.provenance).toMatchObject({
      kind: "organization-standard-pinned", fragmentId: ORG_RULE_PILOT_PIN.fragmentId,
      bundleSha256: sha256(fixture.raw),
    });
  });

  it("requires independently pinned file bytes and exact accepted source identity", () => {
    const fixture = makeSyntheticOrgRuleBundle();
    const fragment = preparePinnedOrgRule(fixture.raw, fixture.pin);
    expect(fragment).toMatchObject({
      id: "org-standard/NW-STANDARD-0005/ORG-GOV-001",
      version: "0.0.1", state: "enabled", provenance: {
        kind: "organization-standard-pinned", status: "accepted",
        sourceCommit: "a".repeat(40), sourceSnapshotSha256: "b".repeat(64),
        bundleSha256: sha256(fixture.raw), fragmentId: ORG_RULE_PILOT_PIN.fragmentId,
        ruleDigest: fixture.data.fragments[0].rule_sha256,
      },
    });
    expect(fragment.body).toBe(fixture.data.fragments[0].rule.text);
    expect(promptFragmentSchema.parse(fragment)).toEqual(fragment);
    expect(promptFragmentDigest(fragment)).toMatch(/^[0-9a-f]{64}$/);
    expect(() => preparePinnedOrgRule(fixture.raw)).toThrow(/reviewed bundle SHA/);
    expect(() => preparePinnedOrgRule(fixture.raw + " ", fixture.pin)).toThrow(/SHA/);
    expect(() => preparePinnedOrgRule(fixture.raw, {
      ...fixture.pin, sourceSnapshotSha256: "0".repeat(64),
    })).toThrow(/stale/);
  });

  it("rejects proposed, unpinned, incomplete and wrong-scope records even with a refreshed outer digest", () => {
    const changes: Array<(data: SyntheticBundle) => void> = [
      (data) => { data.fragments[0].status = "proposed"; },
      (data) => { data.query.include_proposals = true; },
      (data) => { data.source_pin_verified = false; },
      (data) => { data.record_pins[0].status = "proposed"; },
      (data) => { data.fragments[0].fragment_id = "NW-STANDARD-0005/ORG-GOV-002"; },
      (data) => { data.fragments.push({ ...data.fragments[0] }); },
      (data) => { data.unresolved.push({ target: "task:adoption" }); },
      (data) => { data.findings.push({ severity: "error", code: "INVALID" }); },
      (data) => { data.fragments[0].rule.text = "Modified rule wording"; },
      (data) => { data.fragments[0].rule_sha256 = "0".repeat(64); },
      (data) => {
        // The selected rule ID remains exact even though siblings may use other IDs.
        data.fragments[0].rule.id = "ORG-GOV-002";
        data.fragments[0].hierarchy[3] = "ORG-GOV-002";
        data.fragments[0].rule_sha256 = sha256(canonicalOrgJson(data.fragments[0].rule));
      },
      (data) => { data.adoption_authorized = true; },
    ];
    for (const mutate of changes) {
      const fixture = makeSyntheticOrgRuleBundle(mutate);
      expect(() => preparePinnedOrgRule(fixture.raw, fixture.pin)).toThrow();
    }
  });

  it("catches mismatched internal bundle digests even when the outer file is re-pinned", () => {
    const fixture = makeSyntheticOrgRuleBundle((data) => {
      data.fragments[0].standard_title = "Other title";
    }, false);
    expect(() => preparePinnedOrgRule(fixture.raw, fixture.pin)).toThrow(/internal digest/);
  });

  it("rejects floating source versions and invalid source files", () => {
    const fixture = makeSyntheticOrgRuleBundle();
    expect(() => preparePinnedOrgRule(fixture.raw, { ...fixture.pin, sourceCommit: "main" })).toThrow(/source pin/);
    expect(() => preparePinnedOrgRule("", { ...fixture.pin, bundleSha256: sha256("") })).toThrow(/JSON/);
    expect(() => preparePinnedOrgRule("x".repeat(50_001), fixture.pin)).toThrow(/SHA/);
    expect(promptFragmentSchema.safeParse({
      ...preparePinnedOrgRule(fixture.raw, fixture.pin),
      provenance: { ...preparePinnedOrgRule(fixture.raw, fixture.pin).provenance, fragmentVersion: "1" },
    }).success).toBe(false);
  });
});
