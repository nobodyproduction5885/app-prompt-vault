import {
  InMemoryPromptComponentRegistry,
  compilePromptComposition,
  promptComponentSchema,
  promptCompositionSchema,
  type CompileCompositionResult,
  type PromptComponent,
  type PromptComposition,
} from "../../../src/domain/composer";
import {
  PROMPT_COMPONENT_CATEGORY,
  PROMPT_COMPOSITION_CATEGORY,
  compareComponents,
  compareCompositions,
  componentKey,
  componentStorageSlug,
  compositionKey,
  compositionStorageSlug,
  parseStoredComponent,
  parseStoredComposition,
} from "../../../src/domain/composerCatalog";
import { stableJson } from "../../../src/domain/handoff";
import {
  addPromptVersion,
  createPrompt,
  listPromptVersions,
  listPrompts,
} from "./promptApi";

export interface ComponentRecord {
  readonly promptId: string;
  readonly component: PromptComponent;
}

export interface CompositionRecord {
  readonly promptId: string;
  readonly composition: PromptComposition;
}

export class ComposerVersionConflictError extends Error {
  public constructor(
    public readonly kind: "component" | "composition",
    public readonly id: string,
    public readonly version: string,
  ) {
    super(
      `${kind} ${id}@${version} already exists with different content`,
    );
    this.name = "ComposerVersionConflictError";
  }
}

export class ComposerStorageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ComposerStorageError";
  }
}

async function listRecords<T>(
  category: string,
  parse: (body: string) => T,
  key: (value: T) => string,
): Promise<Array<{ promptId: string; value: T }>> {
  const prompts = (await listPrompts()).filter(
    (prompt) => prompt.category === category,
  );
  const records: Array<{ promptId: string; value: T }> = [];
  const seen = new Set<string>();

  for (const prompt of prompts) {
    const versions = await listPromptVersions(prompt.id);
    for (const version of versions) {
      let value: T;
      try {
        value = parse(version.body);
      } catch (error) {
        throw new ComposerStorageError(
          error instanceof Error ? error.message : "Stored composer record is invalid",
        );
      }
      const recordKey = key(value);
      const valueVersion = (value as { version?: unknown }).version;
      if (valueVersion !== version.semanticVersion) {
        throw new ComposerStorageError(
          "Stored composer record version does not match its prompt version",
        );
      }
      if (seen.has(recordKey)) {
        throw new ComposerStorageError(
          "Duplicate composer identity/version is stored",
        );
      }
      seen.add(recordKey);
      records.push({ promptId: prompt.id, value });
    }
  }
  return records;
}

export async function listComponentRecords(): Promise<
  readonly ComponentRecord[]
> {
  const records = await listRecords(
    PROMPT_COMPONENT_CATEGORY,
    parseStoredComponent,
    componentKey,
  );
  return records
    .map(({ promptId, value }) => ({ promptId, component: value }))
    .sort((left, right) =>
      compareComponents(left.component, right.component),
    );
}

export async function listCompositionRecords(): Promise<
  readonly CompositionRecord[]
> {
  const records = await listRecords(
    PROMPT_COMPOSITION_CATEGORY,
    parseStoredComposition,
    compositionKey,
  );
  return records
    .map(({ promptId, value }) => ({ promptId, composition: value }))
    .sort((left, right) =>
      compareCompositions(left.composition, right.composition),
    );
}

async function saveVersionedRecord<T extends { id: string; version: string }>(
  input: {
    readonly candidate: unknown;
    readonly parseCandidate: (candidate: unknown) => T;
    readonly records: readonly { promptId: string; value: T }[];
    readonly key: (value: T) => string;
    readonly kind: "component" | "composition";
    readonly category: string;
    readonly slug: (id: string) => string;
    readonly title: (value: T) => string;
    readonly description: string;
  },
): Promise<{ created: boolean; promptId: string; value: T }> {
  const value = input.parseCandidate(input.candidate);
  const canonical = stableJson(value);
  const exact = input.records.find(
    (record) =>
      record.value.id === value.id &&
      record.value.version === value.version,
  );

  if (exact) {
    if (stableJson(exact.value) !== canonical) {
      throw new ComposerVersionConflictError(
        input.kind,
        value.id,
        value.version,
      );
    }
    return { created: false, promptId: exact.promptId, value: exact.value };
  }

  const sameIdentity = input.records.filter(
    (record) => record.value.id === value.id,
  );
  const promptIds = new Set(sameIdentity.map((record) => record.promptId));
  if (promptIds.size > 1) {
    throw new ComposerStorageError(
      `${input.kind} identity is split across multiple prompt records`,
    );
  }

  const existingPromptId = sameIdentity[0]?.promptId;
  if (existingPromptId) {
    await addPromptVersion({
      promptId: existingPromptId,
      body: canonical,
      semanticVersion: value.version,
      changelog: `${input.kind} ${input.key(value)}`,
    });
    return { created: true, promptId: existingPromptId, value };
  }

  const prompt = await createPrompt({
    slug: input.slug(value.id),
    title: input.title(value),
    description: input.description,
    category: input.category,
    body: canonical,
    semanticVersion: value.version,
    tags: [],
    changelog: `${input.kind} ${input.key(value)}`,
  });
  return { created: true, promptId: prompt.id, value };
}

export async function saveComponent(
  candidate: unknown,
): Promise<{ created: boolean; promptId: string; component: PromptComponent }> {
  const result = await saveVersionedRecord({
    candidate,
    parseCandidate: (value) => promptComponentSchema.parse(value),
    records: (await listComponentRecords()).map((record) => ({
      promptId: record.promptId,
      value: record.component,
    })),
    key: componentKey,
    kind: "component",
    category: PROMPT_COMPONENT_CATEGORY,
    slug: componentStorageSlug,
    title: (component) => `Prompt Component: ${component.title}`,
    description:
      "Versioned reusable prompt component. Edit through the Composer workspace.",
  });
  return {
    created: result.created,
    promptId: result.promptId,
    component: result.value,
  };
}

export async function saveComposition(
  candidate: unknown,
): Promise<{
  created: boolean;
  promptId: string;
  composition: PromptComposition;
}> {
  const result = await saveVersionedRecord({
    candidate,
    parseCandidate: (value) => promptCompositionSchema.parse(value),
    records: (await listCompositionRecords()).map((record) => ({
      promptId: record.promptId,
      value: record.composition,
    })),
    key: compositionKey,
    kind: "composition",
    category: PROMPT_COMPOSITION_CATEGORY,
    slug: compositionStorageSlug,
    title: (composition) => `Prompt Composition: ${composition.title}`,
    description:
      "Versioned prompt composition referencing exact reusable component versions.",
  });
  return {
    created: result.created,
    promptId: result.promptId,
    composition: result.value,
  };
}

export async function compileComposition(
  candidate: unknown,
): Promise<CompileCompositionResult> {
  const registry = new InMemoryPromptComponentRegistry(
    (await listComponentRecords()).map((record) => record.component),
  );
  return compilePromptComposition(candidate, registry);
}
