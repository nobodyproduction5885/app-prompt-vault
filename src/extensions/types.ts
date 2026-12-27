import type { Prompt, PromptId, PromptVersion, Tag } from "../domain/models.js";
import type { StructuredLogger } from "../observability/logger.js";
import type { Telemetry } from "../observability/telemetry.js";

/** Logger and telemetry context for trusted internal observers. */
export interface PromptVaultPluginContext {
  readonly logger: StructuredLogger;
  readonly telemetry: Telemetry;
}

export interface PromptVaultActorContext {
  /** Typically the Core DB user id or an API-key/JWT subject string. */
  userId?: string;
  /** Correlates logs across HTTP middleware / service operations. */
  requestId?: string;
}

/**
 * Trusted app-owned lifecycle observer. The legacy name is internal and does not
 * define a public plugin contract or grant filesystem/process authority.
 */
export interface PromptVaultPlugin {
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
  setup?(context: PromptVaultPluginContext): void;
  onPromptCreated?(payload: {
    prompt: Prompt;
    version: PromptVersion;
    actor?: PromptVaultActorContext;
  }): void;
  onPromptUpdated?(payload: {
    prompt: Prompt;
    updatedFields: readonly string[];
    actor?: PromptVaultActorContext;
  }): void;
  onPromptDeleted?(payload: {
    promptId: PromptId;
    mode: "soft" | "permanent";
    actor?: PromptVaultActorContext;
  }): void;
  onVersionAdded?(payload: {
    promptId: PromptId;
    version: PromptVersion;
  }): void;
  onPromptTagged?(payload: { promptId: PromptId; tags: readonly Tag[] }): void;
  onPromptUntagged?(payload: {
    promptId: PromptId;
    labels: readonly string[];
  }): void;
}
