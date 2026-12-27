import { invoke, isTauri } from "@tauri-apps/api/core";

/** Public Tauri host detection is a routing hint, never authorization. */
export function isTauriAvailable(): boolean {
  return typeof window !== "undefined" && isTauri();
}

/** Native errors propagate; never silently fall back to browser storage. */
export async function invokeOrThrow<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauriAvailable()) {
    throw new Error(
      "Tauri runtime is not available. Launch the desktop app to use this feature.",
    );
  }

  return invoke<T>(command, args);
}
