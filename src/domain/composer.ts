import { z } from "zod";
import { sha256 } from "./recovery.js";

export const MAX_COMPONENT_BODY_CHARS = 100 * 1024;
export const MAX_COMPILED_PROMPT_CHARS = 512 * 1024;

const identitySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/);

const versionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[0-9]+\.[0-9]+\.[0-9]+$/);

export const promptComponentSchema = z
  .object({
    id: identitySchema,
    version: versionSchema,
    title: z.string().min(1).max(500),
    description: z.string().max(2000).optional(),
    category: z.string().max(100).optional(),
    body: z.string().min(1).max(MAX_COMPONENT_BODY_CHARS),
  })
  .strict();

export type PromptComponent = z.infer<typeof promptComponentSchema>;

export const compositionItemSchema = z
  .object({
    componentId: identitySchema,
    componentVersion: versionSchema,
    enabled: z.boolean().optional().default(true),
    priority: z.number().int().min(-1_000_000).max(1_000_000),
    order: z.number().int().min(0).max(1_000_000),
  })
  .strict();

export type CompositionItem = z.infer<typeof compositionItemSchema>;

export const promptCompositionSchema = z
  .object({
    id: identitySchema,
    version: versionSchema,
    title: z.string().min(1).max(500),
    description: z.string().max(2000).optional(),
    separator: z.string().max(4000).optional().default("\n\n"),
    components: z.array(compositionItemSchema).min(1).max(200),
  })
  .strict()
  .superRefine((composition, ctx) => {
    const references = new Set<string>();
    const orderValues = new Set<number>();

    for (const [index, item] of composition.components.entries()) {
      const reference = `${item.componentId}@${item.componentVersion}`;
      if (references.has(reference)) {
        ctx.addIssue({
          code: "custom",
          path: ["components", index],
          message: "A component version may appear only once in a composition",
        });
      }
      references.add(reference);

      if (orderValues.has(item.order)) {
        ctx.addIssue({
          code: "custom",
          path: ["components", index, "order"],
          message:
            "Composition order values must be unique; no hidden tie-breaker is used",
        });
      }
      orderValues.add(item.order);
    }
  });

export type PromptComposition = z.infer<typeof promptCompositionSchema>;

export interface PromptComponentLookup {
  getExact(id: string, version: string): PromptComponent | undefined;
}

export interface CompiledComponentRef {
  readonly id: string;
  readonly version: string;
  readonly priority: number;
  readonly order: number;
  readonly digest: string;
}

export interface CompiledPrompt {
  readonly text: string;
  readonly digest: string;
  readonly components: readonly CompiledComponentRef[];
}

export type CompileCompositionFailureCode =
  | "invalid_composition"
  | "missing_component"
  | "invalid_component"
  | "output_too_large";

export interface CompileCompositionFailure {
  readonly ok: false;
  readonly code: CompileCompositionFailureCode;
  readonly message: string;
  readonly component?: {
    readonly id: string;
    readonly version: string;
  };
}

export interface CompileCompositionSuccess {
  readonly ok: true;
  readonly composition: PromptComposition;
  readonly compiled: CompiledPrompt;
}

export type CompileCompositionResult =
  | CompileCompositionSuccess
  | CompileCompositionFailure;

function componentKey(id: string, version: string): string {
  return `${id}@${version}`;
}

export class InMemoryPromptComponentRegistry implements PromptComponentLookup {
  readonly #components = new Map<string, PromptComponent>();

  public constructor(components: readonly unknown[]) {
    for (const candidate of components) {
      const component = promptComponentSchema.parse(candidate);
      const key = componentKey(component.id, component.version);
      if (this.#components.has(key)) {
        throw new Error(`Duplicate prompt component identity: ${key}`);
      }
      this.#components.set(key, component);
    }
  }

  public getExact(id: string, version: string): PromptComponent | undefined {
    return this.#components.get(componentKey(id, version));
  }
}

export function compilePromptComposition(
  candidate: unknown,
  lookup: PromptComponentLookup,
): CompileCompositionResult {
  const parsed = promptCompositionSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      code: "invalid_composition",
      message: "Composition failed validation",
    };
  }

  const composition = parsed.data;
  const enabled = composition.components
    .filter((item) => item.enabled)
    .sort(
      (left, right) =>
        left.priority - right.priority || left.order - right.order,
    );

  const resolved: Array<{
    item: CompositionItem;
    component: PromptComponent;
  }> = [];

  for (const item of enabled) {
    const component = lookup.getExact(
      item.componentId,
      item.componentVersion,
    );
    if (!component) {
      return {
        ok: false,
        code: "missing_component",
        message: "Exact component identity/version is unavailable",
        component: {
          id: item.componentId,
          version: item.componentVersion,
        },
      };
    }

    const valid = promptComponentSchema.safeParse(component);
    if (!valid.success) {
      return {
        ok: false,
        code: "invalid_component",
        message: "Stored component failed validation",
        component: {
          id: item.componentId,
          version: item.componentVersion,
        },
      };
    }
    resolved.push({ item, component: valid.data });
  }

  const text = resolved
    .map(({ component }) => component.body)
    .join(composition.separator);

  if (text.length > MAX_COMPILED_PROMPT_CHARS) {
    return {
      ok: false,
      code: "output_too_large",
      message: "Compiled prompt exceeds the maximum supported size",
    };
  }

  return {
    ok: true,
    composition,
    compiled: {
      text,
      digest: sha256(text),
      components: resolved.map(({ item, component }) => ({
        id: component.id,
        version: component.version,
        priority: item.priority,
        order: item.order,
        digest: sha256(component.body),
      })),
    },
  };
}
