import {
  createCompilerSession,
  parseCompilerSession,
  serializeCompilerSession,
  type CompilerSession,
} from "../../../src/domain/clipboardCompiler";
import { invokeOrThrow, isTauriAvailable } from "../lib/tauri";

export const ACTIVE_COMPILER_SESSION_KEY =
  "prompt-vault:active-clipboard-compiler:v1";

function newSessionId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `compiler-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
}

export async function loadActiveCompilerSession(): Promise<CompilerSession | null> {
  if (isTauriAvailable()) {
    const serialized = await invokeOrThrow<string | null>(
      "load_compiler_session",
    );
    return serialized ? parseCompilerSession(serialized) : null;
  }

  const serialized = localStorage.getItem(ACTIVE_COMPILER_SESSION_KEY);
  return serialized ? parseCompilerSession(serialized) : null;
}

export async function startCompilerSession(): Promise<CompilerSession> {
  const session = createCompilerSession(newSessionId());
  await saveActiveCompilerSession(session);
  return session;
}

export async function saveActiveCompilerSession(
  session: CompilerSession,
): Promise<void> {
  const content = serializeCompilerSession(session);
  if (isTauriAvailable()) {
    await invokeOrThrow<void>("save_compiler_session", { content });
    return;
  }
  localStorage.setItem(ACTIVE_COMPILER_SESSION_KEY, content);
}

export async function endCompilerSession(): Promise<void> {
  if (isTauriAvailable()) {
    await invokeOrThrow<void>("clear_compiler_session");
    return;
  }
  localStorage.removeItem(ACTIVE_COMPILER_SESSION_KEY);
}
