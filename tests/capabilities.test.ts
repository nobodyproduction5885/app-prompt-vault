import { describe, expect, it, vi } from "vitest";
import {
  CAPABILITY_DESCRIPTOR_SCHEMA,
  CAPABILITY_MANIFEST_SCHEMA,
  capabilityDescriptorSchema,
  capabilityManifestSchema,
  getCapabilityManifest,
} from "../src/domain/capabilities.js";
import { PROMPT_VAULT_ACTION_PROTOCOL } from "../src/domain/actions.js";
import { CAPTURE_PROTOCOL_VERSION, PROMPT_VAULT_CAPTURE_ACTIONS } from "../src/domain/captureIntake.js";
import { HANDOFF_PROTOCOL } from "../src/domain/handoff.js";
import { HANDOFF_CATALOG_SCHEMA } from "../src/domain/handoffCatalog.js";
import { HANDOFF_RESOLVER_MCP_PROFILE } from "../src/domain/handoffResolver.js";
import { APPLICATION_VERSION } from "../src/version.js";

// The standalone domain consumer must not load a database or start an adapter.
vi.mock("better-sqlite3", () => { throw new Error("Discovery loaded SQLite"); });
vi.mock("@modelcontextprotocol/sdk/server/index.js", () => {
  throw new Error("Discovery loaded an MCP server");
});

const expectedIds = [
  "prompt-vault/v1/action.catalog",
  "prompt-vault/v1/capture.review",
  "prompt-vault/v1/compiler.review",
  "prompt-vault/v1/handoff.catalog",
  "prompt-vault/v1/handoff.mcp-readonly",
  "prompt-vault/v1/handoff.resolve",
];

describe("source capability manifest", () => {
  it("round-trips through the public validator with only Prompt Vault installed", () => {
    const manifest = getCapabilityManifest();
    expect(capabilityManifestSchema.parse(JSON.parse(JSON.stringify(manifest)))).toEqual(manifest);
    expect(manifest.schema).toBe(CAPABILITY_MANIFEST_SCHEMA);
    expect(manifest.application).toEqual({ id: "prompt-vault", version: APPLICATION_VERSION });
    expect(manifest.capabilities.map(({ id }) => id)).toEqual(expectedIds);
  });

  it("returns identical bytes in stable order and isolates caller mutations", () => {
    const first = getCapabilityManifest();
    const bytes = JSON.stringify(first);
    expect(JSON.stringify(getCapabilityManifest())).toBe(bytes);
    first.capabilities.reverse();
    first.capabilities[0].interfaces.length = 0;
    first.application.version = "99.0.0";
    expect(JSON.stringify(getCapabilityManifest())).toBe(bytes);
  });

  it("binds each existing contract and describes intake rather than automatic mutation", () => {
    const descriptors = getCapabilityManifest().capabilities;
    for (const [suffix, identity] of [
      ["action.catalog", PROMPT_VAULT_ACTION_PROTOCOL],
      ["handoff.catalog", HANDOFF_CATALOG_SCHEMA],
      ["handoff.resolve", HANDOFF_PROTOCOL],
      ["handoff.mcp-readonly", HANDOFF_RESOLVER_MCP_PROFILE],
    ]) {
      const descriptor = descriptors.find(({ id }) => id === `prompt-vault/v1/${suffix}`)!;
      expect(`${descriptor.contractFamily}/${descriptor.contractVersion}`).toBe(identity);
      expect(descriptor.mutability).toBe("read-only");
    }
    const intake = descriptors.filter(({ direction }) => direction === "input");
    expect(intake.map(({ contractFamily }) => contractFamily)).toEqual(PROMPT_VAULT_CAPTURE_ACTIONS);
    for (const descriptor of intake) {
      expect(descriptor).toMatchObject({
        contractVersion: String(CAPTURE_PROTOCOL_VERSION),
        mutability: "candidate-intake",
        authorization: "consumer-credential-and-user-review",
        idempotency: "delivery-id-and-payload-fingerprint",
      });
    }
    const handoffs = descriptors.filter(({ id }) => id.includes("/handoff."));
    expect(handoffs.every(({ interfaces }) => !interfaces.includes("cli"))).toBe(true);
  });

  it("contains only bounded source metadata with no excluded capability or private inventory", () => {
    const manifest = getCapabilityManifest();
    const output = JSON.stringify(manifest);
    expect(output).not.toMatch(/data[-. ]?infusion|plugin|filesystem|composition|component/i);
    expect(output).not.toMatch(/"(?:body|content|prompts|recipes|bindings|dbPath|path|token|credential|url|metadata)"\s*:/i);
    expect(output).not.toMatch(/[A-Z]:[\\/]|\\\\|\/(?:home|Users|tmp)\/|\.sqlite|\.db\b/);
    for (const descriptor of manifest.capabilities) {
      expect(descriptor.schema).toBe(CAPABILITY_DESCRIPTOR_SCHEMA);
      expect(descriptor.availability).toBe("available");
      expect(Object.keys(descriptor).sort()).toEqual([
        "schema", "id", "contractFamily", "contractVersion", "direction", "mutability",
        "interfaces", "owner", "authorization", "idempotency", "privacy", "availability",
      ].sort());
    }
  });

  it.each([
    ["schema", "prompt-vault-capability-descriptor/2"],
    ["id", "prompt-vault/v2/action.catalog"],
    ["contractFamily", "unknown-contract"],
    ["contractVersion", "2"],
    ["contractVersion", 1],
    ["direction", "target"],
    ["mutability", "arbitrary-write"],
    ["interfaces", ["http"]],
    ["interfaces", ["cli", "cli"]],
    ["owner", "external-owner"],
    ["authorization", "unrestricted"],
    ["idempotency", "exactly-once"],
    ["privacy", { arbitrary: "synthetic-private-marker" }],
    ["availability", "disabled"],
    ["metadata", { arbitrary: "synthetic-private-marker" }],
  ])("rejects an unknown or mismatched descriptor %s", (key, value) => {
    const descriptor = getCapabilityManifest().capabilities[0];
    expect(capabilityDescriptorSchema.safeParse({ ...descriptor, [key]: value }).success).toBe(false);
  });

  it("rejects altered bindings and semantics for every known capability", () => {
    for (const descriptor of getCapabilityManifest().capabilities) {
      for (const patch of [
        { contractVersion: "99" },
        { contractFamily: "unknown" },
        { mutability: descriptor.mutability === "read-only" ? "candidate-intake" : "read-only" },
        { authorization: descriptor.authorization === "discovery-only" ? "explicit-readonly-profile" : "discovery-only" },
        { interfaces: ["local-action"] },
      ]) {
        expect(capabilityDescriptorSchema.safeParse({ ...descriptor, ...patch }).success).toBe(false);
      }
    }
  });

  it("rejects missing fields, unknown wrappers and nested fields, duplicates and unsorted IDs", () => {
    const manifest = getCapabilityManifest();
    for (const key of Object.keys(manifest.capabilities[0])) {
      const incomplete: Record<string, unknown> = { ...manifest.capabilities[0] };
      delete incomplete[key];
      expect(capabilityDescriptorSchema.safeParse(incomplete).success).toBe(false);
    }
    for (const candidate of [
      { ...manifest, schema: "prompt-vault-capability-manifest/2" },
      { ...manifest, schema: "unknown/1" },
      { ...manifest, extra: "synthetic-private-marker" },
      { ...manifest, application: { ...manifest.application, path: "synthetic-private-marker" } },
      { ...manifest, capabilities: [...manifest.capabilities].reverse() },
      { ...manifest, capabilities: Array(6).fill(manifest.capabilities[0]) },
      { ...manifest, capabilities: manifest.capabilities.slice(1) },
      { ...manifest, capabilities: [...manifest.capabilities, manifest.capabilities[0]] },
    ]) {
      expect(capabilityManifestSchema.safeParse(candidate).success).toBe(false);
    }
  });
});
