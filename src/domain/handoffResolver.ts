import { z } from "zod";
import { MAX_COMPACT_HANDOFF_CHARS, compactHandoffSchema } from "./handoff.js";

export const HANDOFF_RESOLVER_MCP_PROFILE = "prompt-vault-handoff-resolver/1";

// App-owned input contracts, shared by in-process resolution and MCP schemas.
const recipeRefSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/),
    version: z
      .string()
      .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
  })
  .strict();

export const handoffCatalogInputSchema = z
  .object({
    recipes: z.array(recipeRefSchema).max(100).optional(),
  })
  .strict();

export const handoffResolveInputSchema = z
  .object({
    handoff: z.union([
      z.string().max(MAX_COMPACT_HANDOFF_CHARS),
      compactHandoffSchema,
    ]),
  })
  .strict();
