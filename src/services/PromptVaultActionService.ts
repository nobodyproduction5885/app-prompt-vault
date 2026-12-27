import { randomUUID } from "node:crypto";
import {
  appendCompilerEntry,
  clearCompilerSession,
  compileCompilerSession,
  createCompilerSession,
  undoLatestCompilerCapture,
  type CompilerSession,
} from "../domain/clipboardCompiler.js";
import {
  PROMPT_VAULT_ACTION_PROTOCOL,
  promptVaultActionRequestSchema,
  slotNumberFromActionId,
  type PromptVaultActionId,
  type PromptVaultActionRequest,
} from "../domain/actions.js";
import { isReservedPromptCategory } from "../domain/reservedPromptCategories.js";
import { sha256 } from "../domain/recovery.js";
import type { PromptVaultService } from "./PromptVaultService.js";
import { ActionSlotStore } from "./ActionSlotStore.js";
import { CompilerSessionFileStore } from "./CompilerSessionFileStore.js";

export interface PromptVaultActionResult {
  readonly ok: true;
  readonly protocol: typeof PROMPT_VAULT_ACTION_PROTOCOL;
  readonly actionId: PromptVaultActionId;
  readonly session?: {
    readonly id: string;
    readonly revision: number;
    readonly entryCount: number;
  };
  readonly output?: {
    readonly text: string;
    readonly digest: string;
    readonly source:
      | "compiler"
      | "slot";
    readonly promptId?: string;
    readonly promptVersion?: string;
    readonly promptTitle?: string;
  };
}

function sessionSummary(session: CompilerSession): NonNullable<
  PromptVaultActionResult["session"]
> {
  return {
    id: session.id,
    revision: session.revision,
    entryCount: session.entries.length,
  };
}

export class PromptVaultActionService {
  public constructor(
    private readonly vault: PromptVaultService,
    private readonly compilerStore = new CompilerSessionFileStore(),
    private readonly slotStore = new ActionSlotStore(),
  ) {}

  public async execute(
    candidate: unknown,
  ): Promise<PromptVaultActionResult> {
    const request = promptVaultActionRequestSchema.parse(candidate);

    switch (request.actionId) {
      case "prompt-vault/v1/compiler.start":
        return this.startCompiler(request);
      case "prompt-vault/v1/compiler.append-text":
        return this.appendCompilerText(request);
      case "prompt-vault/v1/compiler.compile":
        return this.compileCompiler(request);
      case "prompt-vault/v1/compiler.undo":
        return this.undoCompiler(request);
      case "prompt-vault/v1/compiler.clear":
        return this.clearCompiler(request);
      case "prompt-vault/v1/compiler.end":
        return this.endCompiler(request);
      default:
        return this.resolveSlot(request);
    }
  }

  private result(
    actionId: PromptVaultActionId,
    extras: Omit<PromptVaultActionResult, "ok" | "protocol" | "actionId"> = {},
  ): PromptVaultActionResult {
    return {
      ok: true,
      protocol: PROMPT_VAULT_ACTION_PROTOCOL,
      actionId,
      ...extras,
    };
  }

  private async requireCompilerSession(): Promise<CompilerSession> {
    const session = await this.compilerStore.load();
    if (!session) {
      throw new Error(
        "No active compiler session. Run prompt-vault/v1/compiler.start first.",
      );
    }
    return session;
  }

  private async startCompiler(
    request: PromptVaultActionRequest,
  ): Promise<PromptVaultActionResult> {
    const existing = await this.compilerStore.load();
    if (existing) {
      return this.result(request.actionId, {
        session: sessionSummary(existing),
      });
    }

    const session = createCompilerSession(randomUUID());
    await this.compilerStore.save(session);
    return this.result(request.actionId, {
      session: sessionSummary(session),
    });
  }

  private async appendCompilerText(
    request: PromptVaultActionRequest,
  ): Promise<PromptVaultActionResult> {
    const session = await this.requireCompilerSession();
    const next = appendCompilerEntry(session, {
      id: randomUUID(),
      text: request.text!,
    });
    await this.compilerStore.save(next);
    return this.result(request.actionId, {
      session: sessionSummary(next),
    });
  }

  private async compileCompiler(
    request: PromptVaultActionRequest,
  ): Promise<PromptVaultActionResult> {
    const session = await this.requireCompilerSession();
    const compiled = compileCompilerSession(session);
    return this.result(request.actionId, {
      session: sessionSummary(session),
      output: {
        text: compiled.text,
        digest: compiled.digest,
        source: "compiler",
      },
    });
  }

  private async undoCompiler(
    request: PromptVaultActionRequest,
  ): Promise<PromptVaultActionResult> {
    const session = await this.requireCompilerSession();
    const next = undoLatestCompilerCapture(session);
    await this.compilerStore.save(next);
    return this.result(request.actionId, {
      session: sessionSummary(next),
    });
  }

  private async clearCompiler(
    request: PromptVaultActionRequest,
  ): Promise<PromptVaultActionResult> {
    const session = await this.requireCompilerSession();
    const next = clearCompilerSession(session);
    await this.compilerStore.save(next);
    return this.result(request.actionId, {
      session: sessionSummary(next),
    });
  }

  private async endCompiler(
    request: PromptVaultActionRequest,
  ): Promise<PromptVaultActionResult> {
    await this.compilerStore.clear();
    return this.result(request.actionId);
  }

  private async resolveSlot(
    request: PromptVaultActionRequest,
  ): Promise<PromptVaultActionResult> {
    const slot = slotNumberFromActionId(request.actionId);
    if (slot === undefined) {
      throw new Error("Unsupported Prompt Vault action.");
    }

    const document = await this.slotStore.load();
    const binding = document.bindings.find((item) => item.slot === slot);
    if (!binding) {
      throw new Error(`Action slot ${slot} is not bound.`);
    }

    const prompt = await this.vault.getPrompt(binding.promptId);
    if (isReservedPromptCategory(prompt.category)) {
      throw new Error(
        "Action slots cannot resolve internal recipe/component/composition records.",
      );
    }

    const version = binding.version
      ? this.vault
          .listPromptVersions(binding.promptId)
          .find((candidate) => candidate.semanticVersion === binding.version)
      : prompt.latestVersion;

    if (!version) {
      throw new Error(
        binding.version
          ? `Bound prompt version ${binding.version} is unavailable.`
          : "Bound prompt has no available version.",
      );
    }

    return this.result(request.actionId, {
      output: {
        text: version.body,
        digest: sha256(version.body),
        source: "slot",
        promptId: prompt.id,
        promptVersion: version.semanticVersion,
        promptTitle: prompt.title,
      },
    });
  }
}
