import { z } from "zod";
import { stableJson } from "./handoff.js";
import { sha256 } from "./recovery.js";

export const CAPTURE_PROTOCOL_VERSION = 1 as const;
export const CAPTURE_MAX_TEXT_BYTES = 128 * 1024;
export const CAPTURE_MAX_NOTE_BYTES = 8 * 1024;
export const CAPTURE_MAX_TITLE_BYTES = 1024;
export const CAPTURE_MAX_URL_BYTES = 8 * 1024;

export const PROMPT_VAULT_CAPTURE_ACTIONS = [
  "prompt-vault.capture.review",
  "prompt-vault.compiler.review",
] as const;

const idSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/);

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function boundedText(maxBytes: number): z.ZodString {
  return z.string().refine(
    (value) => utf8Bytes(value) <= maxBytes,
    `Text exceeds ${maxBytes} UTF-8 bytes`,
  );
}

const safeUrlSchema = boundedText(CAPTURE_MAX_URL_BYTES).refine((value) => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}, "URL must be HTTP(S) without embedded credentials");

export const captureSourceSchema = z
  .object({
    adapter: z.enum(["edge", "manual", "cli"]),
    pageUrl: safeUrlSchema.optional(),
    frameUrl: safeUrlSchema.optional(),
    linkUrl: safeUrlSchema.optional(),
    title: boundedText(CAPTURE_MAX_TITLE_BYTES).optional(),
  })
  .strict();

export const captureEnvelopeSchema = z
  .object({
    protocolVersion: z.literal(CAPTURE_PROTOCOL_VERSION),
    requestId: idSchema,
    captureId: idSchema,
    kind: z.enum(["text", "link"]),
    content: boundedText(CAPTURE_MAX_TEXT_BYTES).refine(
      (value) => value.trim().length > 0,
      "Capture content cannot be blank",
    ),
    capturedAt: z.number().int().safe().nonnegative(),
    source: captureSourceSchema,
    destinationId: idSchema,
    destinationRevision: z.number().int().safe().positive(),
    note: boundedText(CAPTURE_MAX_NOTE_BYTES),
  })
  .strict()
  .superRefine((capture, ctx) => {
    if (capture.kind !== "link") return;
    const parsed = safeUrlSchema.safeParse(capture.content);
    if (!parsed.success) {
      ctx.addIssue({
        code: "custom",
        path: ["content"],
        message: "Link captures must contain a safe HTTP(S) URL",
      });
    }
  });

// The broker returns a stored capture row. Its management fields are validated
// at the wire boundary and excluded from the original delivery fingerprint.
const storedBrokerCapture = captureEnvelopeSchema.safeExtend({
  producer: idSchema,
  acceptedAt: z.number().int().safe().nonnegative(),
  archived: z.boolean(),
  starred: z.boolean(),
}).transform(({ producer: _producer, acceptedAt: _acceptedAt, archived: _archived, starred: _starred, ...envelope }) => envelope);

export const captureBrokerClaimSchema = z
  .object({
    deliveryId: idSchema,
    claimToken: idSchema,
    claimUntil: z.number().int().safe().nonnegative(),
    action: idSchema,
    target: boundedText(512),
    capture: z.union([captureEnvelopeSchema, storedBrokerCapture]),
  })
  .strict();

export const captureClaimItemSchema = captureBrokerClaimSchema.extend({
  action: z.enum(PROMPT_VAULT_CAPTURE_ACTIONS),
});

export type CaptureBrokerClaimItem = z.infer<typeof captureBrokerClaimSchema>;
export type CaptureClaimItem = z.infer<typeof captureClaimItemSchema>;
export type CaptureEnvelope = z.infer<typeof captureEnvelopeSchema>;

export interface CaptureIntakeRecord {
  readonly id: string;
  readonly deliveryId: string;
  readonly captureId: string;
  readonly requestId: string;
  readonly kind: "text" | "link";
  readonly content: string;
  readonly capturedAt: number;
  readonly source: CaptureEnvelope["source"];
  readonly note: string;
  readonly action: (typeof PROMPT_VAULT_CAPTURE_ACTIONS)[number];
  readonly target: string;
  readonly status:
    | "pending-review"
    | "compiler-appended"
    | "prompt-created"
    | "component-created"
    | "dismissed";
  readonly resultRef: string;
  readonly compilerEntryId?: string;
  readonly createdPromptId?: string;
  readonly createdComponentRef?: string;
  readonly importedAt: string;
  readonly updatedAt: string;
}

export function captureDeliveryFingerprint(
  item: CaptureClaimItem,
): string {
  const parsed = captureClaimItemSchema.parse(item);
  return sha256(
    stableJson({
      deliveryId: parsed.deliveryId,
      action: parsed.action,
      target: parsed.target,
      capture: parsed.capture,
    }),
  );
}
