import type { CaptureIntakeRecord } from "../../../src/domain/captureIntake";
import { invokeOrThrow, isTauriAvailable } from "../lib/tauri";

export async function listCaptureIntake(): Promise<
  readonly CaptureIntakeRecord[]
> {
  if (!isTauriAvailable()) {
    throw new Error(
      "Capture intake review is available in the native desktop runtime.",
    );
  }
  return invokeOrThrow<readonly CaptureIntakeRecord[]>(
    "list_capture_intake",
  );
}

export async function markCaptureCompilerAppended(
  id: string,
): Promise<void> {
  await invokeOrThrow<void>("mark_capture_compiler_appended", {
    payload: { id },
  });
}

export async function dismissCaptureIntake(id: string): Promise<void> {
  await invokeOrThrow<void>("dismiss_capture_intake", {
    payload: { id },
  });
}
