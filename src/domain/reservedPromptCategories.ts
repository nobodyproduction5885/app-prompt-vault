import {
  PROMPT_COMPONENT_CATEGORY,
  PROMPT_COMPOSITION_CATEGORY,
} from "./composerCatalog.js";
import { HANDOFF_RECIPE_CATEGORY } from "./handoffCatalog.js";

export const RESERVED_PROMPT_CATEGORIES = new Set<string>([
  HANDOFF_RECIPE_CATEGORY,
  PROMPT_COMPONENT_CATEGORY,
  PROMPT_COMPOSITION_CATEGORY,
]);

export function isReservedPromptCategory(
  category: string | null | undefined,
): boolean {
  return Boolean(category && RESERVED_PROMPT_CATEGORIES.has(category));
}
