import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  actionSlotBindingSchema,
  actionSlotDocumentSchema,
  type ActionSlotBinding,
  type ActionSlotDocument,
} from "../domain/actions.js";
import { resolveCompilerStateDirectory } from "./CompilerSessionFileStore.js";

export const ACTION_SLOT_FILE_NAME = "action-slots.json";

function emptyDocument(): ActionSlotDocument {
  return { schema: "prompt-vault-action-slots/1", bindings: [] };
}

export class ActionSlotStore {
  readonly #directory: string;
  readonly #filePath: string;

  public constructor(directory = resolveCompilerStateDirectory()) {
    this.#directory = directory;
    this.#filePath = path.join(directory, ACTION_SLOT_FILE_NAME);
  }

  public async load(): Promise<ActionSlotDocument> {
    let content: string;
    try {
      content = await readFile(this.#filePath, "utf8");
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return emptyDocument();
      }
      throw new Error("Action slot configuration could not be read.");
    }

    let candidate: unknown;
    try {
      candidate = JSON.parse(content);
    } catch {
      throw new Error("Action slot configuration is not valid JSON.");
    }
    return actionSlotDocumentSchema.parse(candidate);
  }

  public async save(document: ActionSlotDocument): Promise<void> {
    const parsed = actionSlotDocumentSchema.parse(document);
    await mkdir(this.#directory, { recursive: true });

    const temporaryPath = path.join(
      this.#directory,
      `.${ACTION_SLOT_FILE_NAME}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      await writeFile(
        temporaryPath,
        `${JSON.stringify(parsed, null, 2)}\n`,
        { encoding: "utf8", flag: "wx" },
      );
      await rename(temporaryPath, this.#filePath);
    } catch {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw new Error("Action slot configuration could not be saved.");
    }
  }

  public async bind(binding: ActionSlotBinding): Promise<ActionSlotDocument> {
    const parsed = actionSlotBindingSchema.parse(binding);
    const current = await this.load();
    const next: ActionSlotDocument = {
      ...current,
      bindings: [
        ...current.bindings.filter((item) => item.slot !== parsed.slot),
        parsed,
      ].sort((left, right) => left.slot - right.slot),
    };
    await this.save(next);
    return next;
  }

  public async unbind(slot: number): Promise<ActionSlotDocument> {
    if (!Number.isInteger(slot) || slot < 1 || slot > 9) {
      throw new Error("Action slot must be an integer from 1 through 9.");
    }
    const current = await this.load();
    const next: ActionSlotDocument = {
      ...current,
      bindings: current.bindings.filter((item) => item.slot !== slot),
    };
    await this.save(next);
    return next;
  }
}
