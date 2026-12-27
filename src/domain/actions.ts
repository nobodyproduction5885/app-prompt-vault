import { z } from "zod";

export const PROMPT_VAULT_ACTION_PROTOCOL = "prompt-vault-action/1";

export const COMPILER_ACTION_IDS = [
  "prompt-vault/v1/compiler.start",
  "prompt-vault/v1/compiler.append-text",
  "prompt-vault/v1/compiler.compile",
  "prompt-vault/v1/compiler.undo",
  "prompt-vault/v1/compiler.clear",
  "prompt-vault/v1/compiler.end",
] as const;

export const SLOT_ACTION_IDS = [
  "prompt-vault/v1/slot/1",
  "prompt-vault/v1/slot/2",
  "prompt-vault/v1/slot/3",
  "prompt-vault/v1/slot/4",
  "prompt-vault/v1/slot/5",
  "prompt-vault/v1/slot/6",
  "prompt-vault/v1/slot/7",
  "prompt-vault/v1/slot/8",
  "prompt-vault/v1/slot/9",
] as const;

export const PROMPT_VAULT_ACTION_IDS = [
  ...COMPILER_ACTION_IDS,
  ...SLOT_ACTION_IDS,
] as const;

export const promptVaultActionIdSchema = z.enum(PROMPT_VAULT_ACTION_IDS);
export type PromptVaultActionId = z.infer<typeof promptVaultActionIdSchema>;

const slotNumberSchema = z.number().int().min(1).max(9);
const semanticVersionSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);

export const actionSlotBindingSchema = z
  .object({
    slot: slotNumberSchema,
    promptId: z.string().uuid(),
    version: semanticVersionSchema.optional(),
  })
  .strict();

export type ActionSlotBinding = z.infer<typeof actionSlotBindingSchema>;

export const actionSlotDocumentSchema = z
  .object({
    schema: z.literal("prompt-vault-action-slots/1"),
    bindings: z.array(actionSlotBindingSchema).max(9),
  })
  .strict()
  .superRefine((document, ctx) => {
    const slots = new Set<number>();
    for (const [index, binding] of document.bindings.entries()) {
      if (slots.has(binding.slot)) {
        ctx.addIssue({
          code: "custom",
          path: ["bindings", index, "slot"],
          message: "Each action slot may be bound only once",
        });
      }
      slots.add(binding.slot);
    }
  });

export type ActionSlotDocument = z.infer<typeof actionSlotDocumentSchema>;

export const promptVaultActionRequestSchema = z
  .object({
    protocol: z.literal(PROMPT_VAULT_ACTION_PROTOCOL),
    actionId: promptVaultActionIdSchema,
    text: z.string().min(1).max(100 * 1024).optional(),
  })
  .strict()
  .superRefine((request, ctx) => {
    const requiresText =
      request.actionId === "prompt-vault/v1/compiler.append-text";
    if (requiresText && request.text === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["text"],
        message: "This action requires text",
      });
    }
    if (!requiresText && request.text !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["text"],
        message: "This action does not accept text",
      });
    }
  });

export type PromptVaultActionRequest = z.infer<
  typeof promptVaultActionRequestSchema
>;

export interface PromptVaultActionDescriptor {
  readonly id: PromptVaultActionId;
  readonly effect:
    | "session-mutation"
    | "returns-compiled-text"
    | "returns-slot-text";
  readonly requiresText: boolean;
  readonly description: string;
}

export const PROMPT_VAULT_ACTION_CATALOG: readonly PromptVaultActionDescriptor[] =
  [
    {
      id: "prompt-vault/v1/compiler.start",
      effect: "session-mutation",
      requiresText: false,
      description: "Start a compiler session when none is active.",
    },
    {
      id: "prompt-vault/v1/compiler.append-text",
      effect: "session-mutation",
      requiresText: true,
      description: "Append supplied text to the active compiler session.",
    },
    {
      id: "prompt-vault/v1/compiler.compile",
      effect: "returns-compiled-text",
      requiresText: false,
      description:
        "Compile the active session and return deterministic text; does not write the OS clipboard.",
    },
    {
      id: "prompt-vault/v1/compiler.undo",
      effect: "session-mutation",
      requiresText: false,
      description: "Undo the most recent surviving compiler capture.",
    },
    {
      id: "prompt-vault/v1/compiler.clear",
      effect: "session-mutation",
      requiresText: false,
      description: "Clear entries from the active compiler session.",
    },
    {
      id: "prompt-vault/v1/compiler.end",
      effect: "session-mutation",
      requiresText: false,
      description: "End and remove the active compiler session.",
    },
    ...SLOT_ACTION_IDS.map((id) => ({
      id,
      effect: "returns-slot-text" as const,
      requiresText: false,
      description:
        "Resolve the prompt text bound to this local action slot; the input layer decides how to bind keys or mouse buttons.",
    })),
  ];

/** Static discovery only; execution still validates through PromptVaultActionService. */
export function getPromptVaultActionCatalog(): {
  readonly protocol: typeof PROMPT_VAULT_ACTION_PROTOCOL;
  readonly actions: readonly PromptVaultActionDescriptor[];
} {
  return {
    protocol: PROMPT_VAULT_ACTION_PROTOCOL,
    actions: PROMPT_VAULT_ACTION_CATALOG.map((action) => ({ ...action })),
  };
}

export function slotNumberFromActionId(
  actionId: PromptVaultActionId,
): number | undefined {
  const match = /^prompt-vault\/v1\/slot\/([1-9])$/.exec(actionId);
  return match ? Number.parseInt(match[1], 10) : undefined;
}
