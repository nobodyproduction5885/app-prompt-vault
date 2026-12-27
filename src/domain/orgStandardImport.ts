import { z } from "zod";
import { sha256 } from "./recovery.js";
import { PROMPT_FRAGMENT_SCHEMA, promptFragmentSchema } from "./promptFragments.js";
import type { PromptFragment } from "./promptFragments.js";

/**
 * Fixed, owner-qualified manual file-transfer pilot. These identities are external
 * source pins, NOT a claim that a local store authenticates the GitHub owner.
 * A new producer revision requires a deliberately reviewed new pin.
 */
export const ORG_RULE_PILOT_PIN = Object.freeze({
  repository: "Nobodyworld/org-standards" as const,
  sourceCommit: "unavailable",
  sourceSnapshotSha256: "unavailable",
  bundleSha256: "unavailable",
  fragmentId: "NW-STANDARD-0005/ORG-GOV-001" as const,
});

export interface OrgRuleImportPin {
  repository: "Nobodyworld/org-standards";
  sourceCommit: string;
  sourceSnapshotSha256: string;
  bundleSha256: string;
  fragmentId: "NW-STANDARD-0005/ORG-GOV-001";
}

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const rule = z.object({
  // The pinned task bundle contains accepted dependency rules too; only the
  // selected projection is constrained to ORG-GOV-001 below.
  id: z.string().regex(/^ORG-[A-Z]+-[0-9]{3}$/),
  level: z.enum(["MUST", "SHOULD", "MAY"]),
  text: z.string().min(1).max(5_000),
}).strict();
const fragment = z.object({
  fragment_id: z.string(),
  hierarchy: z.tuple([z.string(), z.string(), z.string(), z.string()]),
  status: z.enum(["observed", "proposed", "accepted", "deprecated", "superseded"]),
  standard_title: z.string(),
  source_path: z.string(),
  rule_sha256: hex,
  rule,
  sources: z.array(z.string()),
  reasons: z.array(z.string()),
}).strict();
const bundle = z.object({
  schema_version: z.literal(1),
  format: z.literal("nobodyworld-standards-task-bundle-v1"),
  read_only: z.literal(true),
  accepted: z.literal(false),
  adoption_authorized: z.literal(false),
  complete_manual: z.literal(false),
  resolved: z.literal(true),
  repository_profile_verified: z.literal(false),
  query: z.object({
    schema_version: z.literal(1),
    repository: z.literal("Nobodyworld/app-prompt-vault"),
    task: z.literal("adoption"),
    platform: z.literal("windows"),
    include_proposals: z.literal(false),
  }).strict(),
  snapshot_sha256: hex,
  source_pin_verified: z.literal(true),
  query_sha256: hex,
  retrieval_map_sha256: hex,
  cache_key: hex,
  fragments: z.array(fragment).min(1).max(32),
  record_pins: z.array(z.object({
    id: z.string(),
    path: z.string(),
    status: z.string(),
    sha256: hex,
  }).strict()).min(1).max(64),
  source_records: z.array(z.unknown()).max(64),
  unresolved: z.array(z.unknown()).max(64),
  findings: z.array(z.unknown()).max(64),
  limits: z.string(),
  bundle_sha256: hex,
}).strict();

/** Mirrors org_registry.canonical: sorted JSON keys, two-space indent, final LF. */
export function canonicalOrgJson(value: unknown): string {
  function sorted(input: unknown): unknown {
    if (Array.isArray(input)) return input.map(sorted);
    if (input !== null && typeof input === "object") {
      const object = input as Record<string, unknown>;
      return Object.fromEntries(Object.keys(object).sort().map((key) => [key, sorted(object[key])]));
    }
    return input;
  }
  return JSON.stringify(sorted(value), null, 2) + "\n";
}

/**
 * Parses exact UTF-8 text supplied by an explicit file selection. No network
 * access, no JSON execution, no file mutation, and no implicit adoption.
 * The product UI uses ONLY ORG_RULE_PILOT_PIN; override supports synthetic tests.
 */
export function preparePinnedOrgRule(raw: string, pin: OrgRuleImportPin = ORG_RULE_PILOT_PIN): PromptFragment {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).byteLength > 50_000 ||
      sha256(raw) !== pin.bundleSha256) {
    throw new Error("The selected file does not match the reviewed bundle SHA-256.");
  }
  if (pin.sourceCommit === "unavailable") throw new Error("This edition has no trusted organization bundle.");
  if (!/^[0-9a-f]{40}$/.test(pin.sourceCommit) ||
      !/^[0-9a-f]{64}$/.test(pin.sourceSnapshotSha256) ||
      pin.repository !== "Nobodyworld/org-standards" ||
      pin.fragmentId !== ORG_RULE_PILOT_PIN.fragmentId) {
    throw new Error("Invalid source pin or fragment identity.");
  }
  let data: unknown;
  try { data = JSON.parse(raw); }
  catch { throw new Error("The selected bundle is not valid JSON."); }
  const checked = bundle.safeParse(data);
  if (!checked.success) throw new Error("The bundle format, acceptance flags or task query are not the expected pinned contract.");
  const value = checked.data;
  if (value.snapshot_sha256 !== pin.sourceSnapshotSha256 || value.unresolved.length ||
      value.findings.some((finding) => typeof finding === "object" && finding !== null &&
        "severity" in finding && finding.severity === "error") ||
      value.fragments.some((row) => row.status !== "accepted")) {
    throw new Error("The bundle is stale, incomplete, proposed or contains producer errors.");
  }
  const { bundle_sha256: inner, ...core } = data as Record<string, unknown>;
  if (sha256(canonicalOrgJson(core)) !== inner) {
    throw new Error("The source bundle's internal digest is inconsistent.");
  }
  const selected = value.fragments.filter((row) => row.fragment_id === pin.fragmentId);
  if (selected.length !== 1) throw new Error("The pinned accepted rule must occur exactly once.");
  const row = selected[0];
  if (row.rule.id !== "ORG-GOV-001" ||
      row.hierarchy[1] !== "NW-STANDARD-0005" || row.hierarchy[3] !== row.rule.id ||
      row.source_path !== "standards/NW-STANDARD-0005.json" ||
      sha256(canonicalOrgJson(row.rule)) !== row.rule_sha256 ||
      !value.record_pins.some((record) =>
        record.id === "NW-STANDARD-0005" &&
        record.path === row.source_path &&
        record.status === "accepted")) {
    throw new Error("The accepted rule identity, status, source or digest did not verify.");
  }
  // v0.0.1 is ONLY the immutable Prompt Vault projection revision, never an
  // invented numeric version of the canonical organization rule.
  return promptFragmentSchema.parse({
    schema: PROMPT_FRAGMENT_SCHEMA,
    id: "org-standard/NW-STANDARD-0005/ORG-GOV-001",
    version: "0.0.1",
    title: "Pinned organization rule: observations and acceptance",
    description: "Accepted external rule as read-only reference text; not an execution instruction or automatic repository adoption.",
    body: row.rule.text,
    triggers: ["org acceptance boundary"],
    aliases: [],
    applicability: [],
    slots: [],
    state: "enabled",
    provenance: {
      kind: "organization-standard-pinned",
      repository: pin.repository,
      fragmentId: pin.fragmentId,
      ruleDigest: row.rule_sha256,
      sourceCommit: pin.sourceCommit,
      sourceSnapshotSha256: pin.sourceSnapshotSha256,
      bundleSha256: pin.bundleSha256,
      status: "accepted",
    },
  });
}
