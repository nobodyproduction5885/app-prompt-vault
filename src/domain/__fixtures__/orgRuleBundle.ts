import { sha256 } from "../recovery.js";
import { canonicalOrgJson, ORG_RULE_PILOT_PIN } from "../orgStandardImport.js";
import type { OrgRuleImportPin } from "../orgStandardImport.js";

interface SyntheticRow {
  fragment_id: string;
  hierarchy: [string, string, string, string];
  status: string;
  standard_title: string;
  source_path: string;
  rule_sha256: string;
  rule: { id: string; level: string; text: string };
  sources: string[];
  reasons: string[];
}
export interface SyntheticBundle {
  [key: string]: unknown;
  schema_version: number;
  format: string;
  read_only: boolean;
  accepted: boolean;
  adoption_authorized: boolean;
  complete_manual: boolean;
  resolved: boolean;
  repository_profile_verified: boolean;
  query: { schema_version: number; repository: string; task: string; platform: string; include_proposals: boolean };
  snapshot_sha256: string;
  source_pin_verified: boolean;
  query_sha256: string;
  retrieval_map_sha256: string;
  cache_key: string;
  fragments: SyntheticRow[];
  record_pins: { id: string; path: string; status: string; sha256: string }[];
  source_records: unknown[];
  unresolved: unknown[];
  findings: { severity: string; code: string }[];
  limits: string;
}

/** Synthetic-only source. Not the owner-qualified bundle and not production trust data. */
export function makeSyntheticOrgRuleBundle(
  change?: (data: SyntheticBundle) => void,
  recomputeInner = true,
): { raw: string; pin: OrgRuleImportPin; data: SyntheticBundle & { bundle_sha256: string } } {
  const rule = {
    id: "ORG-GOV-001", level: "MUST",
    text: "Keep observations, proposals, and accepted records distinct. Unknown/unset is not false; a built artifact is not accepted policy.",
  };
  const core: SyntheticBundle = {
    schema_version: 1, format: "nobodyworld-standards-task-bundle-v1",
    read_only: true, accepted: false, adoption_authorized: false,
    complete_manual: false, resolved: true, repository_profile_verified: false,
    query: { schema_version: 1, repository: "Nobodyworld/app-prompt-vault",
      task: "adoption", platform: "windows", include_proposals: false },
    snapshot_sha256: "b".repeat(64), source_pin_verified: true,
    query_sha256: "c".repeat(64), retrieval_map_sha256: "d".repeat(64),
    cache_key: "e".repeat(64),
    fragments: [{
      fragment_id: "NW-STANDARD-0005/ORG-GOV-001",
      hierarchy: ["governance", "NW-STANDARD-0005", "records-authority", "ORG-GOV-001"],
      status: "accepted", standard_title: "Records and authority",
      source_path: "standards/NW-STANDARD-0005.json",
      rule_sha256: sha256(canonicalOrgJson(rule)),
      rule, sources: ["NW-SOURCE-0001"], reasons: ["dependency:adoption"],
    }],
    record_pins: [{ id: "NW-STANDARD-0005",
      path: "standards/NW-STANDARD-0005.json", status: "accepted", sha256: "f".repeat(64) }],
    source_records: [], unresolved: [], findings: [], limits: "Synthetic test input, not authenticated provenance.",
  };
  const originalInner = sha256(canonicalOrgJson(core));
  change?.(core);
  const inner = recomputeInner ? sha256(canonicalOrgJson(core)) : originalInner;
  const data = { ...core, bundle_sha256: inner };
  const raw = canonicalOrgJson(data);
  return {
    data, raw,
    pin: { ...ORG_RULE_PILOT_PIN, sourceCommit: "a".repeat(40),
      sourceSnapshotSha256: "b".repeat(64), bundleSha256: sha256(raw) },
  };
}
