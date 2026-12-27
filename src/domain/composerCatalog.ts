import {
  promptComponentSchema,
  promptCompositionSchema,
  type PromptComponent,
  type PromptComposition,
} from "./composer.js";
import { sha256 } from "./recovery.js";

export const PROMPT_COMPONENT_CATEGORY = "prompt-component";
export const PROMPT_COMPOSITION_CATEGORY = "prompt-composition";

export function componentStorageSlug(id: string): string {
  return `prompt-component-${sha256(id).slice(0, 24)}`;
}

export function compositionStorageSlug(id: string): string {
  return `prompt-composition-${sha256(id).slice(0, 24)}`;
}

export function componentKey(
  component: Pick<PromptComponent, "id" | "version">,
): string {
  return `${component.id}@${component.version}`;
}

export function compositionKey(
  composition: Pick<PromptComposition, "id" | "version">,
): string {
  return `${composition.id}@${composition.version}`;
}

export function parseStoredComponent(body: string): PromptComponent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error("Stored prompt component is not valid JSON");
  }
  const result = promptComponentSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error("Stored prompt component failed schema validation");
  }
  return result.data;
}

export function parseStoredComposition(body: string): PromptComposition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error("Stored prompt composition is not valid JSON");
  }
  const result = promptCompositionSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error("Stored prompt composition failed schema validation");
  }
  return result.data;
}

export function compareComponents(
  left: PromptComponent,
  right: PromptComponent,
): number {
  const id = left.id.localeCompare(right.id);
  if (id !== 0) return id;
  return left.version.localeCompare(right.version, undefined, { numeric: true });
}

export function compareCompositions(
  left: PromptComposition,
  right: PromptComposition,
): number {
  const id = left.id.localeCompare(right.id);
  if (id !== 0) return id;
  return left.version.localeCompare(right.version, undefined, { numeric: true });
}
