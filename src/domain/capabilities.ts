import { z } from "zod";
import { APPLICATION_VERSION } from "../version.js";
import { PROMPT_VAULT_ACTION_PROTOCOL } from "./actions.js";
import {
  CAPTURE_PROTOCOL_VERSION,
  PROMPT_VAULT_CAPTURE_ACTIONS,
} from "./captureIntake.js";
import { HANDOFF_PROTOCOL } from "./handoff.js";
import { HANDOFF_CATALOG_SCHEMA } from "./handoffCatalog.js";
import { HANDOFF_RESOLVER_MCP_PROFILE } from "./handoffResolver.js";

export const CAPABILITY_DESCRIPTOR_SCHEMA = "prompt-vault-capability-descriptor/1";
export const CAPABILITY_MANIFEST_SCHEMA = "prompt-vault-capability-manifest/1";

const capabilityIds = [
  "prompt-vault/v1/handoff.catalog",
  "prompt-vault/v1/handoff.resolve",
  "prompt-vault/v1/handoff.mcp-readonly",
  "prompt-vault/v1/action.catalog",
  "prompt-vault/v1/capture.review",
  "prompt-vault/v1/compiler.review",
] as const;

const descriptorShape = z.object({
  schema: z.literal(CAPABILITY_DESCRIPTOR_SCHEMA),
  id: z.enum(capabilityIds),
  // These strings are bound to the existing contract authorities below.
  contractFamily: z.string().min(1).max(96),
  contractVersion: z.string().min(1).max(16),
  direction: z.enum(["input", "output", "resolver", "action"]),
  mutability: z.enum(["read-only", "candidate-intake", "session-mutation"]),
  interfaces: z.array(z.enum([
    "cli", "mcp-stdio", "local-action", "broker-consumer", "in-process",
  ])).min(1).max(5),
  owner: z.enum([
    "handoff-catalog", "handoff-resolution", "external-actions", "capture-intake",
  ]),
  authorization: z.enum([
    "discovery-only", "caller-controlled-recipe-store",
    "explicit-readonly-profile", "consumer-credential-and-user-review",
  ]),
  idempotency: z.enum([
    "repeatable-read", "deterministic-for-exact-recipes",
    "delivery-id-and-payload-fingerprint",
  ]),
  privacy: z.enum([
    "static-metadata", "recipe-metadata", "expanded-handoff",
    "capture-content-and-provenance",
  ]),
  availability: z.literal("available"),
}).strict();

type CapabilityMetadata = Omit<z.infer<typeof descriptorShape>, "schema" | "id">;

function contractIdentity(
  identity: string,
): Pick<CapabilityMetadata, "contractFamily" | "contractVersion"> {
  const separator = identity.lastIndexOf("/");
  return {
    contractFamily: identity.slice(0, separator),
    contractVersion: identity.slice(separator + 1),
  };
}

// Source metadata only: no vault, environment, transport startup or runtime probes.
const capabilities: Record<(typeof capabilityIds)[number], CapabilityMetadata> = {
  "prompt-vault/v1/handoff.catalog": {
    ...contractIdentity(HANDOFF_CATALOG_SCHEMA),
    direction: "output",
    mutability: "read-only",
    interfaces: ["mcp-stdio", "in-process"],
    owner: "handoff-catalog",
    authorization: "caller-controlled-recipe-store",
    idempotency: "repeatable-read",
    privacy: "recipe-metadata",
    availability: "available",
  },
  "prompt-vault/v1/handoff.resolve": {
    ...contractIdentity(HANDOFF_PROTOCOL),
    direction: "resolver",
    mutability: "read-only",
    interfaces: ["mcp-stdio", "in-process"],
    owner: "handoff-resolution",
    authorization: "caller-controlled-recipe-store",
    idempotency: "deterministic-for-exact-recipes",
    privacy: "expanded-handoff",
    availability: "available",
  },
  "prompt-vault/v1/handoff.mcp-readonly": {
    ...contractIdentity(HANDOFF_RESOLVER_MCP_PROFILE),
    direction: "resolver",
    mutability: "read-only",
    interfaces: ["mcp-stdio"],
    owner: "handoff-resolution",
    authorization: "explicit-readonly-profile",
    idempotency: "deterministic-for-exact-recipes",
    privacy: "expanded-handoff",
    availability: "available",
  },
  "prompt-vault/v1/action.catalog": {
    ...contractIdentity(PROMPT_VAULT_ACTION_PROTOCOL),
    direction: "output",
    mutability: "read-only",
    interfaces: ["cli", "in-process"],
    owner: "external-actions",
    authorization: "discovery-only",
    idempotency: "repeatable-read",
    privacy: "static-metadata",
    availability: "available",
  },
  "prompt-vault/v1/capture.review": {
    contractFamily: PROMPT_VAULT_CAPTURE_ACTIONS[0],
    contractVersion: String(CAPTURE_PROTOCOL_VERSION),
    direction: "input",
    mutability: "candidate-intake",
    interfaces: ["cli", "broker-consumer", "in-process"],
    owner: "capture-intake",
    authorization: "consumer-credential-and-user-review",
    idempotency: "delivery-id-and-payload-fingerprint",
    privacy: "capture-content-and-provenance",
    availability: "available",
  },
  "prompt-vault/v1/compiler.review": {
    contractFamily: PROMPT_VAULT_CAPTURE_ACTIONS[1],
    contractVersion: String(CAPTURE_PROTOCOL_VERSION),
    direction: "input",
    mutability: "candidate-intake",
    interfaces: ["cli", "broker-consumer", "in-process"],
    owner: "capture-intake",
    authorization: "consumer-credential-and-user-review",
    idempotency: "delivery-id-and-payload-fingerprint",
    privacy: "capture-content-and-provenance",
    availability: "available",
  },
};

/** Fail closed on unknown versions, fields and mismatched capability semantics. */
export const capabilityDescriptorSchema = descriptorShape.superRefine((value, ctx) => {
  const expected = capabilities[value.id];
  for (const key of Object.keys(expected) as (keyof CapabilityMetadata)[]) {
    if (JSON.stringify(value[key]) !== JSON.stringify(expected[key])) {
      ctx.addIssue({ code: "custom", path: [key], message: "Unsupported capability descriptor value" });
    }
  }
});

export type CapabilityDescriptor = z.infer<typeof capabilityDescriptorSchema>;

export const capabilityManifestSchema = z.object({
  schema: z.literal(CAPABILITY_MANIFEST_SCHEMA),
  application: z.object({
    id: z.literal("prompt-vault"),
    version: z.string().max(32).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
  }).strict(),
  capabilities: z.array(capabilityDescriptorSchema).length(capabilityIds.length)
    .refine((values) => values.every((value, index) =>
      index === 0 || values[index - 1].id < value.id,
    ), "Capabilities must have unique IDs in ascending order"),
}).strict();

export type CapabilityManifest = z.infer<typeof capabilityManifestSchema>;

/** Discovery describes built source; it grants no authority to invoke a capability. */
export function getCapabilityManifest(): CapabilityManifest {
  return capabilityManifestSchema.parse({
    schema: CAPABILITY_MANIFEST_SCHEMA,
    application: { id: "prompt-vault", version: APPLICATION_VERSION },
    capabilities: capabilityIds.slice().sort().map((id) => ({
      schema: CAPABILITY_DESCRIPTOR_SCHEMA,
      id,
      ...capabilities[id],
    })),
  });
}
