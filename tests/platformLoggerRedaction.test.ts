import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLogger,
  getEventBus,
  getRecentLogs,
  type LogEntry,
  type LogLevel,
} from "../src/lib/platform-core.js";

afterEach(() => vi.restoreAllMocks());

describe("platform logger redaction at every output boundary", () => {
  it.each<LogLevel>(["debug", "info", "warn", "error"])(
    "redacts the console prefix and entry, event, buffer, and custom sink at %s level",
    (level) => {
      const sink = vi.fn<(entry: LogEntry) => void>();
      const event = vi.fn<(entry: LogEntry) => void>();
      const output = vi.spyOn(console, level === "error" ? "error" : level === "warn" ? "warn" : "log")
        .mockImplementation(() => {});
      const unsubscribe = getEventBus().on("logging:log_entry", event);
      const privatePath = ["Z:", "synthetic-user", "private-file"].join("\\");
      const bearer = "Bearer " + "synthetic-credential".repeat(2);
      const message = ["operation", bearer, privatePath].join(" ");
      const contextSecret = "synthetic-context-secret";
      const body = "synthetic-private-prompt-content";
      try {
        createLogger({
          level: "debug",
          context: { token: contextSecret },
          sinks: [sink],
        })[level](message, { body, detail: privatePath });

        expect(output).toHaveBeenCalledOnce();
        expect(event).toHaveBeenCalledOnce();
        expect(sink).toHaveBeenCalledOnce();
        const entry = sink.mock.calls[0][0];
        expect(entry.message).toBe("operation [REDACTED] [REDACTED]");
        expect(output.mock.calls[0]).toEqual([
          "[" + level.toUpperCase() + "] " + entry.message,
          entry,
        ]);
        expect(event.mock.calls[0][0]).toBe(entry);
        expect(getRecentLogs(1)[0]).toBe(entry);
        const emitted = JSON.stringify([
          output.mock.calls,
          event.mock.calls,
          sink.mock.calls,
          getRecentLogs(1),
        ]);
        for (const raw of [message, privatePath, bearer, contextSecret, body]) {
          expect(emitted).not.toContain(raw);
        }
      } finally {
        unsubscribe();
      }
    },
  );
});
