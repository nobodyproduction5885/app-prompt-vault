import { z } from "zod";

/**
 * Template variables schema shared across CLI/API/tools.
 * Values are coerced to strings during rendering.
 */
export const templateVariablesSchema = z
  .record(
    z.string().min(1),
    z.union([z.string(), z.number(), z.boolean()]).optional(),
  )
  .default({});

export type TemplateVariables = z.infer<typeof templateVariablesSchema>;

const PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

export function extractTemplateVariables(template: string): string[] {
  if (!template) return [];
  const found = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = PLACEHOLDER_REGEX.exec(template)) !== null) {
    const name = match[1]?.trim();
    if (name) found.add(name);
  }
  return [...found];
}

/**
 * Browser-safe builtins. Use a cryptographically secure UUID only when a
 * template actually requests it; never substitute Math.random or a global
 * Node import in the desktop browser bundle.
 */
function buildBuiltins(required: readonly string[]): Record<string, string> {
  const builtins = Object.create(null) as Record<string, string>;
  if (required.some((name) => ["now", "today", "date", "time"].includes(name))) {
    const now = new Date();
    builtins.now = now.toISOString();
    builtins.today = now.toISOString().slice(0, 10);
    builtins.date = now.toLocaleDateString();
    builtins.time = now.toLocaleTimeString();
  }
  if (required.includes("uuid")) {
    const randomUUID = globalThis.crypto?.randomUUID;
    if (typeof randomUUID !== "function") {
      throw new Error("Secure UUID generation is unavailable on this host.");
    }
    builtins.uuid = randomUUID.call(globalThis.crypto);
  }
  return builtins;
}

export interface RenderTemplateResult {
  rendered: string;
  requiredVariables: string[];
  missingVariables: string[];
}

export function renderTemplate(
  template: string,
  variables: TemplateVariables = {},
): RenderTemplateResult {
  const requiredVariables = extractTemplateVariables(template);
  // Never read inherited Object.prototype properties as filled template slots.
  const normalized = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(variables ?? {})) {
    if (value === undefined || value === null) continue;
    normalized[key] = String(value);
  }

  const builtins = buildBuiltins(
    requiredVariables.filter((name) => normalized[name] === undefined),
  );
  const missingVariables = requiredVariables.filter(
    (name) => normalized[name] === undefined && builtins[name] === undefined,
  );

  const rendered = template.replace(
    PLACEHOLDER_REGEX,
    (_full, rawName: string) => {
      const name = String(rawName).trim();
      if (normalized[name] !== undefined) return normalized[name];
      if (builtins[name] !== undefined) return builtins[name];
      return `{{${name}}}`;
    },
  );

  return { rendered, requiredVariables, missingVariables };
}
