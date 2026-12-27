// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AddPromptVersionInput,
  CreatePromptInput,
  PromptSummary,
  PromptVersionSummary,
} from "../../types/prompt";

const state = vi.hoisted(() => ({
  prompts: [] as PromptSummary[],
  versions: new Map<string, PromptVersionSummary[]>(),
}));

const promptApi = vi.hoisted(() => ({
  listPrompts: vi.fn(async () => state.prompts),
  listPromptVersions: vi.fn(async (promptId: string) => [
    ...(state.versions.get(promptId) ?? []),
  ]),
  createPrompt: vi.fn(async (input: CreatePromptInput): Promise<PromptSummary> => {
    const id = `prompt-${state.prompts.length + 1}`;
    const version: PromptVersionSummary = {
      id: `version-${id}-1`,
      semanticVersion: input.semanticVersion,
      body: input.body,
      changelog: input.changelog ?? null,
      updatedAt: "2026-09-26T00:00:00.000Z",
    };
    const prompt: PromptSummary = {
      id,
      slug: input.slug,
      title: input.title,
      description: input.description,
      category: input.category,
      isFavorite: false,
      rating: null,
      tags: input.tags,
      createdAt: "2026-09-26T00:00:00.000Z",
      updatedAt: "2026-09-26T00:00:00.000Z",
      latestVersion: version,
    };
    state.prompts.push(prompt);
    state.versions.set(id, [version]);
    return prompt;
  }),
  addPromptVersion: vi.fn(
    async (input: AddPromptVersionInput): Promise<PromptVersionSummary> => {
      const versions = state.versions.get(input.promptId) ?? [];
      const version: PromptVersionSummary = {
        id: `version-${input.promptId}-${versions.length + 1}`,
        semanticVersion: input.semanticVersion,
        body: input.body,
        changelog: input.changelog ?? null,
        updatedAt: "2026-09-27T00:00:00.000Z",
      };
      state.versions.set(input.promptId, [version, ...versions]);
      return version;
    },
  ),
}));

vi.mock("../promptApi", () => promptApi);

import {
  DesktopHandoffRecipeVersionConflictError,
  exportDesktopHandoffCatalog,
  listHandoffRecipeRecords,
  resolveHandoff,
  saveHandoffRecipe,
} from "../handoffApi";

const v1 = {
  id: "repo-change",
  version: "1.0.0",
  description: "Synthetic repository change",
  projectIdentity: "app-prompt-vault",
  template: "Apply {{param:mode}}. PRIVATE-BODY-MARKER",
  parameters: {
    mode: {
      type: "string",
      required: true,
      choices: ["focused", "broad"],
    },
    hidden: {
      type: "string",
      default: "PRIVATE-DEFAULT-MARKER",
    },
  },
  allowedScope: {
    commit: true,
    push: false,
    maxPublication: "none",
    transports: ["clipboard"],
  },
} as const;

describe("desktop handoff recipe adapter", () => {
  beforeEach(() => {
    state.prompts.length = 0;
    state.versions.clear();
    promptApi.listPrompts.mockClear();
    promptApi.listPromptVersions.mockClear();
    promptApi.createPrompt.mockClear();
    promptApi.addPromptVersion.mockClear();
  });

  it("stores one recipe identity as immutable prompt versions", async () => {
    const first = await saveHandoffRecipe(v1);
    const unchanged = await saveHandoffRecipe(v1);
    const second = await saveHandoffRecipe({
      ...v1,
      version: "1.1.0",
      template: "Revised {{param:mode}} instructions.",
    });

    expect(first.created).toBe(true);
    expect(unchanged.created).toBe(false);
    expect(second.promptId).toBe(first.promptId);
    expect(promptApi.createPrompt).toHaveBeenCalledTimes(1);
    expect(promptApi.addPromptVersion).toHaveBeenCalledTimes(1);

    const records = await listHandoffRecipeRecords();
    expect(records.map(({ recipe }) => recipe.version)).toEqual([
      "1.0.0",
      "1.1.0",
    ]);
  });

  it("rejects changed content under the same exact version", async () => {
    await saveHandoffRecipe(v1);
    await expect(
      saveHandoffRecipe({
        ...v1,
        template: "Changed without a version bump.",
      }),
    ).rejects.toBeInstanceOf(DesktopHandoffRecipeVersionConflictError);
  });

  it("exports metadata without recipe bodies/defaults and resolves through the stored registry", async () => {
    await saveHandoffRecipe(v1);

    const exported = await exportDesktopHandoffCatalog([
      { id: "repo-change", version: "1.0.0" },
    ]);
    expect(exported.machineReadable).not.toContain("PRIVATE-BODY-MARKER");
    expect(exported.machineReadable).not.toContain("PRIVATE-DEFAULT-MARKER");
    expect(exported.chatFriendly).not.toContain("PRIVATE-BODY-MARKER");
    expect(exported.chatFriendly).not.toContain("PRIVATE-DEFAULT-MARKER");

    const resolved = await resolveHandoff({
      protocol: "pv-handoff/1",
      recipe: "repo-change",
      recipeVersion: "1.0.0",
      project: "app-prompt-vault",
      task: "Synthetic task",
      parameters: { mode: "focused" },
      scope: {
        commit: true,
        push: false,
        publication: "none",
        transport: "clipboard",
      },
    });

    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.expandedText).toContain("Apply focused");
      expect(resolved.expandedDigest).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
