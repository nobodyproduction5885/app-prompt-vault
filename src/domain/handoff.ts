import { z } from "zod";
import { sha256 } from "./recovery.js";

export const HANDOFF_PROTOCOL = "pv-handoff/1";
export const MAX_COMPACT_HANDOFF_CHARS = 64 * 1024;
export const MAX_EXPANDED_HANDOFF_CHARS = 256 * 1024;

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
const scalarSchema = z.union([
  z.string().max(16_384),
  z.number().finite(),
  z.boolean(),
]);

export type HandoffScalar = z.infer<typeof scalarSchema>;

const parameterDefinitionSchema = z
  .object({
    type: z.enum(["string", "number", "boolean"]),
    required: z.boolean().optional().default(false),
    default: scalarSchema.optional(),
    choices: z.array(z.string().max(256)).max(100).optional(),
    description: z.string().max(1000).optional(),
  })
  .strict();

export type RecipeParameterDefinition = z.infer<
  typeof parameterDefinitionSchema
>;

const allowedScopeSchema = z
  .object({
    commit: z.boolean().optional().default(false),
    push: z.boolean().optional().default(false),
    maxPublication: z
      .enum(["none", "private", "public"])
      .optional()
      .default("none"),
    transports: z
      .array(z.enum(["clipboard", "codex"]))
      .max(2)
      .optional()
      .default([]),
  })
  .strict();

export const handoffRecipeSchema = z
  .object({
    id: identitySchema,
    version: versionSchema,
    description: z.string().min(1).max(2000),
    projectIdentity: identitySchema.optional(),
    template: z.string().min(1).max(128 * 1024),
    parameters: z
      .record(identitySchema, parameterDefinitionSchema)
      .optional()
      .default({}),
    allowedScope: allowedScopeSchema.optional().default({
      commit: false,
      push: false,
      maxPublication: "none",
      transports: [],
    }),
  })
  .strict()
  .superRefine((recipe, ctx) => {
    for (const [name, definition] of Object.entries(recipe.parameters)) {
      if (definition.default !== undefined) {
        if (typeof definition.default !== definition.type) {
          ctx.addIssue({
            code: "custom",
            path: ["parameters", name, "default"],
            message: "Default value type must match the parameter type",
          });
        }
        if (
          definition.choices &&
          (typeof definition.default !== "string" ||
            !definition.choices.includes(definition.default))
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["parameters", name, "default"],
            message: "Default value must be one of the declared choices",
          });
        }
      }
      if (definition.choices && definition.type !== "string") {
        ctx.addIssue({
          code: "custom",
          path: ["parameters", name, "choices"],
          message: "Choices are supported only for string parameters",
        });
      }
    }

    if (recipe.allowedScope.push && !recipe.allowedScope.commit) {
      ctx.addIssue({
        code: "custom",
        path: ["allowedScope", "push"],
        message: "A recipe cannot allow push while disallowing commit",
      });
    }
  });

export type HandoffRecipe = z.infer<typeof handoffRecipeSchema>;

const requestedScopeSchema = z
  .object({
    commit: z.boolean().optional().default(false),
    push: z.boolean().optional().default(false),
    publication: z
      .enum(["none", "private", "public"])
      .optional()
      .default("none"),
    transport: z
      .enum(["none", "clipboard", "codex"])
      .optional()
      .default("none"),
  })
  .strict()
  .superRefine((scope, ctx) => {
    if (scope.push && !scope.commit) {
      ctx.addIssue({
        code: "custom",
        path: ["push"],
        message: "Push requires commit permission",
      });
    }
  });

export const compactHandoffSchema = z
  .object({
    protocol: z.literal(HANDOFF_PROTOCOL),
    recipe: identitySchema,
    recipeVersion: versionSchema,
    project: identitySchema,
    task: z
      .string()
      .max(64 * 1024)
      .refine((value) => value.trim().length > 0, "Task is required"),
    context: z.string().max(64 * 1024).optional(),
    exclusions: z.array(z.string().max(4000)).max(50).optional().default([]),
    parameters: z
      .record(identitySchema, scalarSchema)
      .optional()
      .default({}),
    scope: requestedScopeSchema.optional().default({
      commit: false,
      push: false,
      publication: "none",
      transport: "none",
    }),
    expectedCommit: z
      .string()
      .regex(/^[0-9a-fA-F]{7,40}$/)
      .optional(),
    evidence: z.array(z.string().min(1).max(4000)).max(50).optional().default([]),
  })
  .strict();

export type CompactHandoff = z.infer<typeof compactHandoffSchema>;

export type HandoffDiagnosticCode =
  | "input_too_large"
  | "unknown_protocol"
  | "duplicate_field"
  | "unknown_field"
  | "invalid_syntax"
  | "invalid_field"
  | "unknown_recipe"
  | "invalid_recipe"
  | "project_mismatch"
  | "scope_conflict"
  | "missing_parameter"
  | "unknown_parameter"
  | "invalid_parameter"
  | "unresolved_placeholder"
  | "output_too_large";

export interface HandoffDiagnostic {
  readonly code: HandoffDiagnosticCode;
  readonly field?: string;
  readonly message: string;
}

export interface HandoffRecipeLookup {
  getExact(id: string, version: string): HandoffRecipe | undefined;
}

export interface ResolvedHandoffDependency {
  readonly kind: "recipe";
  readonly id: string;
  readonly version: string;
  readonly digest: string;
}

export interface ResolvedHandoffScope {
  readonly commit: boolean;
  readonly push: boolean;
  readonly publication: "none" | "private" | "public";
  readonly transport: "none" | "clipboard" | "codex";
}

export interface ResolvedHandoffSuccess {
  readonly ok: true;
  readonly handoff: CompactHandoff;
  readonly expandedText: string;
  readonly expandedDigest: string;
  readonly dependencies: readonly ResolvedHandoffDependency[];
  readonly scope: ResolvedHandoffScope;
}

export interface ResolvedHandoffFailure {
  readonly ok: false;
  readonly diagnostics: readonly HandoffDiagnostic[];
}

export type ResolvedHandoff =
  | ResolvedHandoffSuccess
  | ResolvedHandoffFailure;

function digest(value: string): string {
  return sha256(value);
}

export function handoffRecipeDigest(recipe: HandoffRecipe): string {
  const parsed = handoffRecipeSchema.parse(recipe);
  return digest(stableJson(parsed));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonicalize(child)]),
    );
  }
  return value;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export class InMemoryHandoffRecipeRegistry implements HandoffRecipeLookup {
  readonly #recipes = new Map<string, HandoffRecipe>();

  public constructor(recipes: readonly unknown[]) {
    for (const candidate of recipes) {
      const parsed = handoffRecipeSchema.parse(candidate);
      const key = this.key(parsed.id, parsed.version);
      if (this.#recipes.has(key)) {
        throw new Error(`Duplicate handoff recipe identity: ${key}`);
      }
      this.#recipes.set(key, parsed);
    }
  }

  public getExact(id: string, version: string): HandoffRecipe | undefined {
    return this.#recipes.get(this.key(id, version));
  }

  private key(id: string, version: string): string {
    return `${id}@${version}`;
  }
}

const fixedTextFields = new Set([
  "recipe",
  "recipeVersion",
  "project",
  "task",
  "context",
  "exclusions",
  "expectedCommit",
  "evidence",
  "scope.commit",
  "scope.push",
  "scope.publication",
  "scope.transport",
]);

function safeFailure(
  code: HandoffDiagnosticCode,
  message: string,
  field?: string,
): ResolvedHandoffFailure {
  return {
    ok: false,
    diagnostics: [{ code, field, message }],
  };
}

function mapSchemaFailure(error: z.ZodError): ResolvedHandoffFailure {
  return {
    ok: false,
    diagnostics: error.issues.map((issue) => ({
      code: "invalid_field" as const,
      field: issue.path.join(".") || undefined,
      message: "Field failed validation",
    })),
  };
}

/**
 * Parse the deliberately small line-oriented compact handoff grammar.
 *
 * The first line is the protocol identifier. Each following non-empty line is
 * `key=<JSON value>`. Values therefore preserve Unicode, multiline escapes,
 * delimiter-like strings, booleans, numbers, and arrays without inventing a
 * second escaping language.
 */
export function parseCompactHandoff(text: string): CompactHandoff | ResolvedHandoffFailure {
  if (text.length > MAX_COMPACT_HANDOFF_CHARS) {
    return safeFailure(
      "input_too_large",
      "Compact handoff exceeds the maximum supported size",
    );
  }

  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const protocol = lines.shift()?.trim() ?? "";
  if (protocol !== HANDOFF_PROTOCOL) {
    return safeFailure(
      "unknown_protocol",
      "Unsupported compact handoff protocol",
      "protocol",
    );
  }

  const seen = new Set<string>();
  const raw: Record<string, unknown> = {
    protocol: HANDOFF_PROTOCOL,
    parameters: {},
    scope: {},
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line || line.trim() === "") continue;
    const separator = line.indexOf("=");
    if (separator <= 0) {
      return safeFailure(
        "invalid_syntax",
        "Every compact handoff field must use key=<JSON value>",
        `line:${index + 2}`,
      );
    }

    const key = line.slice(0, separator).trim();
    const encodedValue = line.slice(separator + 1).trim();
    if (!key || !encodedValue) {
      return safeFailure(
        "invalid_syntax",
        "Compact handoff field is incomplete",
        `line:${index + 2}`,
      );
    }
    if (seen.has(key)) {
      return safeFailure(
        "duplicate_field",
        "Compact handoff contains a duplicate field",
        key,
      );
    }
    seen.add(key);

    if (!fixedTextFields.has(key) && !key.startsWith("param.")) {
      return safeFailure(
        "unknown_field",
        "Compact handoff contains an unsupported field",
        key,
      );
    }

    let value: unknown;
    try {
      value = JSON.parse(encodedValue);
    } catch {
      return safeFailure(
        "invalid_syntax",
        "Compact handoff field is not valid JSON",
        key,
      );
    }

    if (key.startsWith("param.")) {
      const parameterName = key.slice("param.".length);
      if (!identitySchema.safeParse(parameterName).success) {
        return safeFailure(
          "invalid_field",
          "Parameter name is invalid",
          key,
        );
      }
      (raw.parameters as Record<string, unknown>)[parameterName] = value;
      continue;
    }

    if (key.startsWith("scope.")) {
      const scopeName = key.slice("scope.".length);
      (raw.scope as Record<string, unknown>)[scopeName] = value;
      continue;
    }

    raw[key] = value;
  }

  const parsed = compactHandoffSchema.safeParse(raw);
  return parsed.success ? parsed.data : mapSchemaFailure(parsed.error);
}

function validateParameter(
  name: string,
  definition: RecipeParameterDefinition,
  value: HandoffScalar,
): HandoffDiagnostic | undefined {
  if (typeof value !== definition.type) {
    return {
      code: "invalid_parameter",
      field: `parameters.${name}`,
      message: "Parameter type does not match the recipe definition",
    };
  }
  if (
    definition.choices &&
    (typeof value !== "string" || !definition.choices.includes(value))
  ) {
    return {
      code: "invalid_parameter",
      field: `parameters.${name}`,
      message: "Parameter value is not one of the recipe's declared choices",
    };
  }
  return undefined;
}

const PLACEHOLDER = /\{\{param:([a-zA-Z0-9._/-]+)\}\}/g;
const ANY_PLACEHOLDER = /\{\{[^{}]+\}\}/;

function resolveRecipeTemplate(
  recipe: HandoffRecipe,
  supplied: Readonly<Record<string, HandoffScalar>>,
):
  | { ok: true; rendered: string; parameters: Readonly<Record<string, HandoffScalar>> }
  | ResolvedHandoffFailure {
  const unknown = Object.keys(supplied).find(
    (name) => recipe.parameters[name] === undefined,
  );
  if (unknown) {
    return safeFailure(
      "unknown_parameter",
      "Parameter is not declared by the selected recipe",
      `parameters.${unknown}`,
    );
  }

  const resolved: Record<string, HandoffScalar> = {};
  for (const [name, definition] of Object.entries(recipe.parameters)) {
    const value = supplied[name] ?? definition.default;
    if (value === undefined) {
      if (definition.required) {
        return safeFailure(
          "missing_parameter",
          "Required recipe parameter is missing",
          `parameters.${name}`,
        );
      }
      continue;
    }
    const diagnostic = validateParameter(name, definition, value);
    if (diagnostic) return { ok: false, diagnostics: [diagnostic] };
    resolved[name] = value;
  }

  const declaredPlaceholders = [...recipe.template.matchAll(PLACEHOLDER)].map(
    (match) => match[1],
  );
  const badPlaceholder = declaredPlaceholders.find(
    (name) => recipe.parameters[name] === undefined,
  );
  if (badPlaceholder) {
    return safeFailure(
      "invalid_recipe",
      "Recipe template references an undeclared parameter",
      `parameters.${badPlaceholder}`,
    );
  }

  const stripped = recipe.template.replace(PLACEHOLDER, "");
  if (ANY_PLACEHOLDER.test(stripped)) {
    return safeFailure(
      "unresolved_placeholder",
      "Recipe template contains an unsupported placeholder",
      "recipe.template",
    );
  }

  const rendered = recipe.template.replace(
    PLACEHOLDER,
    (_match, name: string) => {
      const value = resolved[name];
      return value === undefined ? "" : String(value);
    },
  );

  return { ok: true, rendered, parameters: resolved };
}

const publicationRank = {
  none: 0,
  private: 1,
  public: 2,
} as const;

function validateScope(
  handoff: CompactHandoff,
  recipe: HandoffRecipe,
): ResolvedHandoffFailure | undefined {
  if (handoff.scope.commit && !recipe.allowedScope.commit) {
    return safeFailure(
      "scope_conflict",
      "Requested commit permission exceeds the recipe scope",
      "scope.commit",
    );
  }
  if (handoff.scope.push && !recipe.allowedScope.push) {
    return safeFailure(
      "scope_conflict",
      "Requested push permission exceeds the recipe scope",
      "scope.push",
    );
  }
  if (
    publicationRank[handoff.scope.publication] >
    publicationRank[recipe.allowedScope.maxPublication]
  ) {
    return safeFailure(
      "scope_conflict",
      "Requested publication scope exceeds the recipe scope",
      "scope.publication",
    );
  }
  if (
    handoff.scope.transport !== "none" &&
    !recipe.allowedScope.transports.includes(handoff.scope.transport)
  ) {
    return safeFailure(
      "scope_conflict",
      "Requested transport is not allowed by the recipe",
      "scope.transport",
    );
  }
  return undefined;
}

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function appendOptionalSection(
  sections: string[],
  heading: string,
  value: string | undefined,
): void {
  if (value === undefined || value === "") return;
  sections.push(`## ${heading}\n${normalizeText(value)}`);
}

function renderExpandedHandoff(
  handoff: CompactHandoff,
  recipe: HandoffRecipe,
  renderedRecipe: string,
): string {
  const sections = [
    "# Resolved Prompt Vault Handoff",
    [
      `Protocol: ${HANDOFF_PROTOCOL}`,
      `Recipe: ${recipe.id}@${recipe.version}`,
      `Project: ${handoff.project}`,
      handoff.expectedCommit
        ? `Expected commit (unverified): ${handoff.expectedCommit}`
        : undefined,
    ]
      .filter(Boolean)
      .join("\n"),
    `## Recipe instructions\n${normalizeText(renderedRecipe)}`,
    `## Task\n${normalizeText(handoff.task)}`,
  ];

  appendOptionalSection(sections, "Context", handoff.context);

  if (handoff.exclusions.length > 0) {
    sections.push(
      `## Exclusions\n${handoff.exclusions
        .map((item) => `- ${normalizeText(item)}`)
        .join("\n")}`,
    );
  }

  sections.push(
    [
      "## Authorized scope",
      `- commit: ${handoff.scope.commit ? "allowed" : "disabled"}`,
      `- push: ${handoff.scope.push ? "allowed" : "disabled"}`,
      `- publication: ${handoff.scope.publication}`,
      `- transport: ${handoff.scope.transport}`,
      "- delivery/copy is not execution authority",
      "- expected commit values are expectations and must be verified by the executor",
    ].join("\n"),
  );

  if (handoff.evidence.length > 0) {
    sections.push(
      `## Evidence references\n${handoff.evidence
        .map((item) => `- ${normalizeText(item)}`)
        .join("\n")}`,
    );
  }

  return `${sections.join("\n\n").replace(/\n+$/g, "")}\n`;
}

export function resolveCompactHandoff(
  input: CompactHandoff | string | unknown,
  registry: HandoffRecipeLookup,
): ResolvedHandoff {
  let handoff: CompactHandoff;
  if (typeof input === "string") {
    const parsed = parseCompactHandoff(input);
    if ("ok" in parsed && parsed.ok === false) return parsed;
    handoff = parsed as CompactHandoff;
  } else {
    const parsed = compactHandoffSchema.safeParse(input);
    if (!parsed.success) return mapSchemaFailure(parsed.error);
    handoff = parsed.data;
  }

  const candidate = registry.getExact(handoff.recipe, handoff.recipeVersion);
  if (!candidate) {
    return safeFailure(
      "unknown_recipe",
      "Exact recipe identity/version is unavailable",
      "recipe",
    );
  }

  const parsedRecipe = handoffRecipeSchema.safeParse(candidate);
  if (!parsedRecipe.success) {
    return safeFailure(
      "invalid_recipe",
      "Selected recipe definition is invalid",
      "recipe",
    );
  }
  const recipe = parsedRecipe.data;

  if (recipe.projectIdentity && recipe.projectIdentity !== handoff.project) {
    return safeFailure(
      "project_mismatch",
      "Recipe is bound to a different exact project identity",
      "project",
    );
  }

  const scopeFailure = validateScope(handoff, recipe);
  if (scopeFailure) return scopeFailure;

  const templateResult = resolveRecipeTemplate(recipe, handoff.parameters);
  if (!templateResult.ok) return templateResult;

  const expandedText = renderExpandedHandoff(
    handoff,
    recipe,
    templateResult.rendered,
  );
  if (expandedText.length > MAX_EXPANDED_HANDOFF_CHARS) {
    return safeFailure(
      "output_too_large",
      "Expanded handoff exceeds the maximum supported size",
    );
  }

  return {
    ok: true,
    handoff,
    expandedText,
    expandedDigest: digest(expandedText),
    dependencies: [
      {
        kind: "recipe",
        id: recipe.id,
        version: recipe.version,
        digest: handoffRecipeDigest(recipe),
      },
    ],
    scope: handoff.scope,
  };
}
