import { vi } from "vitest";

/** Browser lock semantics for component tests; real contention is covered in Chromium. */
export function installFragmentLockFixture(): void {
  let held = false;
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request: vi.fn((_name: string, _options: unknown, callback: (lock: object | null) => Promise<void>) => {
      if (held) return callback(null);
      held = true;
      return callback({ name: "prompt-vault:fragment-editor" }).finally(() => { held = false; });
    }),
  } });
}
