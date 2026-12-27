import { z } from "zod";
import { sha256 } from "./recovery.js";

export const COMPILER_SESSION_SCHEMA = "prompt-vault-compiler-session/1";
export const MAX_COMPILER_ENTRIES = 200;
export const MAX_COMPILER_ENTRY_CHARS = 100 * 1024;
export const MAX_COMPILER_OUTPUT_CHARS = 512 * 1024;

export const compilerEntrySchema = z
  .object({
    id: z.string().min(1).max(128),
    text: z.string().min(1).max(MAX_COMPILER_ENTRY_CHARS),
    enabled: z.boolean().default(true),
  })
  .strict();

export type CompilerEntry = z.infer<typeof compilerEntrySchema>;

export const compilerSessionSchema = z
  .object({
    schema: z.literal(COMPILER_SESSION_SCHEMA),
    id: z.string().min(1).max(128),
    entries: z.array(compilerEntrySchema).max(MAX_COMPILER_ENTRIES),
    captureHistory: z.array(z.string().min(1).max(128)).max(MAX_COMPILER_ENTRIES),
    mode: z.enum(["blocks", "lines"]).default("blocks"),
    separator: z.string().max(4000).default("\n\n"),
    deduplicateExact: z.boolean().default(false),
    revision: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((session, ctx) => {
    const ids = new Set<string>();
    for (const [index, entry] of session.entries.entries()) {
      if (ids.has(entry.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["entries", index, "id"],
          message: "Compiler entry IDs must be unique",
        });
      }
      ids.add(entry.id);
    }
  });

export type CompilerSession = z.infer<typeof compilerSessionSchema>;

export interface CompiledSessionOutput {
  readonly text: string;
  readonly digest: string;
  readonly includedEntryIds: readonly string[];
  readonly duplicateEntryIds: readonly string[];
}

export class CompilerSessionError extends Error {
  public constructor(
    public readonly code:
      | "invalid_session"
      | "entry_too_large"
      | "session_full"
      | "session_too_large"
      | "entry_not_found"
      | "invalid_reorder"
      | "output_too_large",
    message: string,
  ) {
    super(message);
    this.name = "CompilerSessionError";
  }
}

function validateSession(candidate: unknown): CompilerSession {
  const parsed = compilerSessionSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new CompilerSessionError(
      "invalid_session",
      "Clipboard compiler session failed validation",
    );
  }
  return parsed.data;
}

function nextRevision(session: CompilerSession): number {
  return session.revision + 1;
}

function currentEntryCharacters(session: CompilerSession): number {
  return session.entries.reduce((total, entry) => total + entry.text.length, 0);
}

export function createCompilerSession(id: string): CompilerSession {
  return compilerSessionSchema.parse({
    schema: COMPILER_SESSION_SCHEMA,
    id,
    entries: [],
    captureHistory: [],
    mode: "blocks",
    separator: "\n\n",
    deduplicateExact: false,
    revision: 0,
  });
}

export function parseCompilerSession(serialized: string): CompilerSession {
  let candidate: unknown;
  try {
    candidate = JSON.parse(serialized);
  } catch {
    throw new CompilerSessionError(
      "invalid_session",
      "Stored clipboard compiler session is not valid JSON",
    );
  }
  return validateSession(candidate);
}

export function serializeCompilerSession(session: CompilerSession): string {
  return JSON.stringify(validateSession(session));
}

export function appendCompilerEntry(
  candidate: CompilerSession,
  input: { readonly id: string; readonly text: string },
): CompilerSession {
  const session = validateSession(candidate);
  if (input.text.length === 0) {
    throw new CompilerSessionError(
      "invalid_session",
      "Clipboard compiler captures cannot be empty",
    );
  }
  if (input.text.length > MAX_COMPILER_ENTRY_CHARS) {
    throw new CompilerSessionError(
      "entry_too_large",
      "Clipboard compiler capture exceeds the per-entry size limit",
    );
  }
  if (session.entries.length >= MAX_COMPILER_ENTRIES) {
    throw new CompilerSessionError(
      "session_full",
      "Clipboard compiler session has reached its entry limit",
    );
  }
  if (session.entries.some((entry) => entry.id === input.id)) {
    throw new CompilerSessionError(
      "invalid_session",
      "Clipboard compiler entry ID already exists",
    );
  }
  if (
    currentEntryCharacters(session) + input.text.length >
    MAX_COMPILER_OUTPUT_CHARS
  ) {
    throw new CompilerSessionError(
      "session_too_large",
      "Clipboard compiler session exceeds its total capture size limit",
    );
  }

  return validateSession({
    ...session,
    entries: [
      ...session.entries,
      { id: input.id, text: input.text, enabled: true },
    ],
    captureHistory: [...session.captureHistory, input.id],
    revision: nextRevision(session),
  });
}

export function updateCompilerEntry(
  candidate: CompilerSession,
  entryId: string,
  patch: { readonly text?: string; readonly enabled?: boolean },
): CompilerSession {
  const session = validateSession(candidate);
  const index = session.entries.findIndex((entry) => entry.id === entryId);
  if (index < 0) {
    throw new CompilerSessionError(
      "entry_not_found",
      "Clipboard compiler entry does not exist",
    );
  }

  const current = session.entries[index];
  const text = patch.text ?? current.text;
  if (text.length === 0) {
    throw new CompilerSessionError(
      "invalid_session",
      "Clipboard compiler entries cannot be empty",
    );
  }
  if (text.length > MAX_COMPILER_ENTRY_CHARS) {
    throw new CompilerSessionError(
      "entry_too_large",
      "Clipboard compiler entry exceeds the size limit",
    );
  }

  const total =
    currentEntryCharacters(session) - current.text.length + text.length;
  if (total > MAX_COMPILER_OUTPUT_CHARS) {
    throw new CompilerSessionError(
      "session_too_large",
      "Clipboard compiler session exceeds its total capture size limit",
    );
  }

  const entries = [...session.entries];
  entries[index] = {
    ...current,
    text,
    enabled: patch.enabled ?? current.enabled,
  };

  return validateSession({
    ...session,
    entries,
    revision: nextRevision(session),
  });
}

export function reorderCompilerEntry(
  candidate: CompilerSession,
  entryId: string,
  newIndex: number,
): CompilerSession {
  const session = validateSession(candidate);
  const currentIndex = session.entries.findIndex((entry) => entry.id === entryId);
  if (currentIndex < 0) {
    throw new CompilerSessionError(
      "entry_not_found",
      "Clipboard compiler entry does not exist",
    );
  }
  if (
    !Number.isInteger(newIndex) ||
    newIndex < 0 ||
    newIndex >= session.entries.length
  ) {
    throw new CompilerSessionError(
      "invalid_reorder",
      "Clipboard compiler reorder target is invalid",
    );
  }
  if (currentIndex === newIndex) return session;

  const entries = [...session.entries];
  const [entry] = entries.splice(currentIndex, 1);
  entries.splice(newIndex, 0, entry);

  return validateSession({
    ...session,
    entries,
    revision: nextRevision(session),
  });
}

export function removeCompilerEntry(
  candidate: CompilerSession,
  entryId: string,
): CompilerSession {
  const session = validateSession(candidate);
  if (!session.entries.some((entry) => entry.id === entryId)) {
    throw new CompilerSessionError(
      "entry_not_found",
      "Clipboard compiler entry does not exist",
    );
  }
  return validateSession({
    ...session,
    entries: session.entries.filter((entry) => entry.id !== entryId),
    revision: nextRevision(session),
  });
}

export function undoLatestCompilerCapture(
  candidate: CompilerSession,
): CompilerSession {
  const session = validateSession(candidate);
  const existingIds = new Set(session.entries.map((entry) => entry.id));
  let undoId: string | undefined;
  let historyIndex = -1;

  for (let index = session.captureHistory.length - 1; index >= 0; index -= 1) {
    const id = session.captureHistory[index];
    if (existingIds.has(id)) {
      undoId = id;
      historyIndex = index;
      break;
    }
  }

  if (!undoId) return session;

  return validateSession({
    ...session,
    entries: session.entries.filter((entry) => entry.id !== undoId),
    captureHistory: session.captureHistory.slice(0, historyIndex),
    revision: nextRevision(session),
  });
}

export function clearCompilerSession(
  candidate: CompilerSession,
): CompilerSession {
  const session = validateSession(candidate);
  return validateSession({
    ...session,
    entries: [],
    captureHistory: [],
    revision: nextRevision(session),
  });
}

export function configureCompilerSession(
  candidate: CompilerSession,
  patch: {
    readonly mode?: CompilerSession["mode"];
    readonly separator?: string;
    readonly deduplicateExact?: boolean;
  },
): CompilerSession {
  const session = validateSession(candidate);
  return validateSession({
    ...session,
    mode: patch.mode ?? session.mode,
    separator: patch.separator ?? session.separator,
    deduplicateExact:
      patch.deduplicateExact ?? session.deduplicateExact,
    revision: nextRevision(session),
  });
}

export function compileCompilerSession(
  candidate: CompilerSession,
): CompiledSessionOutput {
  const session = validateSession(candidate);
  const enabled = session.entries.filter((entry) => entry.enabled);
  const seen = new Set<string>();
  const included: CompilerEntry[] = [];
  const duplicateEntryIds: string[] = [];

  for (const entry of enabled) {
    if (session.deduplicateExact && seen.has(entry.text)) {
      duplicateEntryIds.push(entry.id);
      continue;
    }
    seen.add(entry.text);
    included.push(entry);
  }

  const normalized = included.map((entry) =>
    session.mode === "lines"
      ? entry.text.replace(/\r\n?/g, "\n")
      : entry.text,
  );
  const text = normalized.join(session.separator);

  if (text.length > MAX_COMPILER_OUTPUT_CHARS) {
    throw new CompilerSessionError(
      "output_too_large",
      "Compiled clipboard output exceeds the size limit",
    );
  }

  return {
    text,
    digest: sha256(text),
    includedEntryIds: included.map((entry) => entry.id),
    duplicateEntryIds,
  };
}
