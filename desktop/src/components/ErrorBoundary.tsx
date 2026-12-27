import React from "react";
import { ErrorBoundary as ReactErrorBoundary } from "react-error-boundary";
import { isTauriAvailable, invokeOrThrow } from "../lib/tauri";

type Props = {
  children: React.ReactNode;
};

function Fallback({ error }: { error: unknown }): React.ReactElement {
  return (
    <div className="error-boundary-fallback">
      <h2>Something went wrong.</h2>
      <details>{error instanceof Error ? error.name : "Error"}</details>
    </div>
  );
}

export function ErrorBoundary({ children }: Props): React.ReactElement {
  async function handleError(
    error: unknown,
  ): Promise<void> {
    try {
      const traceId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : String(Date.now());

      // Error messages/stacks/component stacks can contain prompt text, local
      // paths, component props, or other private context. Do not persist them.
      const payload = {
        name: "error_boundary",
        errorName: error instanceof Error ? error.name || "Error" : "Error",
        traceId,
        tags: { area: "desktop-renderer" },
      };

      if (isTauriAvailable()) {
        await invokeOrThrow("record_telemetry_event", payload).catch(() => {
          console.debug("ErrorBoundary telemetry unavailable");
        });
      } else {
        console.error("ErrorBoundary captured error", {
          name: payload.errorName,
          traceId,
        });
      }
    } catch {
      console.error("ErrorBoundary telemetry unavailable");
    }
  }

  return (
    <ReactErrorBoundary FallbackComponent={Fallback} onError={handleError}>
      {children}
    </ReactErrorBoundary>
  );
}

export default ErrorBoundary;
